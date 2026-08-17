import { detectPlatform } from "./detectPlatform.js";
import { checkTelegramLink } from "./checkTelegram.js";
import { checkInstagramLink } from "./checkInstagram.js";
import { checkYouTubeLink } from "./checkYouTube.js";
import { checkWeblinkLink } from "./checkWeblink.js";

// The report shows one simple active/inactive answer per link. "unknown" is
// kept as its own honest state where a platform can't be reliably checked
// without logging in (Instagram is forced binary instead, by explicit
// request — see checkInstagram.js) — see plan doc for why.
export const STATUS_LABELS = {
  alive: "Active",
  dead: "Inactive",
  unknown: "Unverified",
  invalid: "Not a recognized link",
};

export function buildResult(originalLink, detection, status, httpStatus, detail, rowIndex = null) {
  return {
    rowIndex,
    originalLink,
    normalizedUrl: detection.normalizedUrl,
    platform: detection.platform,
    linkType: detection.linkType,
    status,
    statusLabel: STATUS_LABELS[status] || status,
    httpStatus: httpStatus ?? null,
    detail,
    checkedAt: new Date().toISOString(),
  };
}

// Dispatches a valid detection to the right platform-specific checker.
export async function runPlatformCheck(detection) {
  try {
    if (detection.platform === "telegram") return await checkTelegramLink(detection);
    if (detection.platform === "youtube") return await checkYouTubeLink(detection);
    if (detection.platform === "instagram") return await checkInstagramLink(detection);
    if (detection.platform === "weblink") return await checkWeblinkLink(detection);
    return { status: "unknown", httpStatus: null, detail: "No checker available for this platform" };
  } catch (error) {
    return { status: "unknown", httpStatus: null, detail: `Unexpected error: ${error.message}` };
  }
}

// Checks exactly one link outside of the sheet/batch flow — used for the
// manual "paste a link and check it" panel.
export async function checkSingleLink(rawLink) {
  const detection = detectPlatform(rawLink);

  if (!detection.valid) {
    return buildResult(
      rawLink,
      detection,
      "invalid",
      null,
      detection.reason || "Not a checkable link"
    );
  }

  const outcome = await runPlatformCheck(detection);
  return buildResult(rawLink, detection, outcome.status, outcome.httpStatus, outcome.detail);
}
