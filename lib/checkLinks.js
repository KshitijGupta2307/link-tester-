import pLimit from "p-limit";
import { config } from "../config.js";
import { detectPlatform } from "./detectPlatform.js";
import { sleep } from "./httpClient.js";
import { buildResult as buildResultForLink, runPlatformCheck } from "./checkSingleLink.js";

function buildResult(row, detection, status, httpStatus, detail) {
  return buildResultForLink(row.rawLink, detection, status, httpStatus, detail, row.rowIndex);
}

const PLATFORM_TUNING = {
  telegram: config.telegram,
  instagram: config.instagram,
  youtube: config.youtube,
  weblink: config.weblink,
};

// Runs the full batch: detects platform per row, dedupes identical links so
// each is only requested once, checks each platform's links through its own
// concurrency pool (so a slow/blocked platform can't throttle the others),
// and returns one result per original row plus a summary. Calls
// onProgress(checked, total) as results come in so callers can report status.
export async function checkLinks(rows, { onProgress } = {}) {
  const total = rows.length;
  const resultsByRow = new Map();
  let checked = 0;

  const report = () => onProgress?.(checked, total);

  const detections = rows.map((row) => ({ row, detection: detectPlatform(row.rawLink) }));

  for (const { row, detection } of detections) {
    if (!detection.valid) {
      resultsByRow.set(
        row.rowIndex,
        buildResult(
          row,
          detection,
          "invalid",
          null,
          detection.reason || "Not a checkable link"
        )
      );
      checked += 1;
    }
  }
  report();

  // Dedup by normalizedUrl: one outbound request per unique link, shared
  // across every row that references it.
  const uniqueLinks = new Map(); // normalizedUrl -> { detection, rows: [] }
  for (const { row, detection } of detections) {
    if (!detection.valid) continue;
    const key = detection.normalizedUrl;
    if (!uniqueLinks.has(key)) uniqueLinks.set(key, { detection, rows: [] });
    uniqueLinks.get(key).rows.push(row);
  }

  const limitsByPlatform = new Map(
    Object.entries(PLATFORM_TUNING).map(([platform, tuning]) => [platform, pLimit(tuning.concurrency)])
  );

  const tasks = [];
  for (const { detection, rows: sharingRows } of uniqueLinks.values()) {
    const tuning = PLATFORM_TUNING[detection.platform];
    const limit = limitsByPlatform.get(detection.platform);
    const baseDelay = tuning?.delayMs ?? 500;

    tasks.push(
      limit(async () => {
        const outcome = await runPlatformCheck(detection);

        for (const row of sharingRows) {
          resultsByRow.set(
            row.rowIndex,
            buildResult(row, detection, outcome.status, outcome.httpStatus, outcome.detail)
          );
        }
        checked += sharingRows.length;
        report();

        // Randomized pacing (esp. for Instagram) to reduce the chance of
        // getting rate-limited/blocked mid-batch.
        const jitter = baseDelay + Math.random() * baseDelay;
        await sleep(jitter);
      })
    );
  }

  await Promise.allSettled(tasks);

  const results = rows.map((row) => resultsByRow.get(row.rowIndex));
  const summary = { alive: 0, dead: 0, unknown: 0, invalid: 0 };
  for (const r of results) summary[r.status] = (summary[r.status] || 0) + 1;

  return { results, summary };
}
