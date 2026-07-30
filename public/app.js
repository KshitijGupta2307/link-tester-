const sheetInfoEl = document.getElementById("sheet-info");
const sheetUrlInputEl = document.getElementById("sheet-url-input");
const checkBtn = document.getElementById("check-btn");
const statusTextEl = document.getElementById("status-text");
const errorBannerEl = document.getElementById("error-banner");
const reportEl = document.getElementById("report");
const summaryEl = document.getElementById("summary");
const tableBodyEl = document.querySelector("#results-table tbody");
const downloadBtn = document.getElementById("download-btn");
const writebackNoteEl = document.getElementById("writeback-note");
const manualInputEl = document.getElementById("manual-link-input");
const manualCheckBtn = document.getElementById("manual-check-btn");
const manualResultEl = document.getElementById("manual-result");
const pulseDotEl = document.getElementById("pulse-dot") || document.querySelector(".pulse-dot");
const systemStatusTextEl = document.getElementById("system-status-text");

const CHUNK_SIZE = 15; // keeps each /check-batch call comfortably under serverless function time limits

const PLATFORM_LABELS = { youtube: "YT", instagram: "IG", telegram: "TG" };
const STATUS_CLASSES = { alive: "status-active", dead: "status-inactive", unknown: "status-unverified" };

let lastResults = [];
let writebackConfigured = false;

// Real 3D: each panel tilts toward the pointer (perspective + rotateX/Y set
// as CSS custom properties, see styles.css), with a light sheen that tracks
// the same position — the panel behaves like a physical console face
// catching light as you move across it. Skipped entirely under
// prefers-reduced-motion, and on touch (pointerType) since there's no hover.
function initPanelTilt() {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const maxTiltDeg = 3.5;
  document.querySelectorAll(".panel").forEach((panel) => {
    panel.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      const rect = panel.getBoundingClientRect();
      const px = (e.clientX - rect.left) / rect.width;
      const py = (e.clientY - rect.top) / rect.height;
      panel.style.setProperty("--tilt-x", `${((0.5 - py) * maxTiltDeg * 2).toFixed(2)}deg`);
      panel.style.setProperty("--tilt-y", `${((px - 0.5) * maxTiltDeg * 2).toFixed(2)}deg`);
      panel.style.setProperty("--sheen-x", `${(px * 100).toFixed(1)}%`);
      panel.style.setProperty("--sheen-y", `${(py * 100).toFixed(1)}%`);
      panel.style.setProperty("--sheen-o", "1");
    });
    panel.addEventListener("pointerleave", () => {
      panel.style.setProperty("--tilt-x", "0deg");
      panel.style.setProperty("--tilt-y", "0deg");
      panel.style.setProperty("--sheen-o", "0");
    });
  });
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function setBusy(busy, label) {
  if (pulseDotEl) pulseDotEl.classList.toggle("busy", busy);
  if (systemStatusTextEl) systemStatusTextEl.textContent = label || (busy ? "checking…" : "system ready");
}

function showError(message) {
  errorBannerEl.textContent = message;
  errorBannerEl.hidden = false;
}

function clearError() {
  errorBannerEl.hidden = true;
  errorBannerEl.textContent = "";
}

async function loadConfig() {
  try {
    const res = await fetch("/api/config");
    const data = await res.json();
    writebackConfigured = Boolean(data.writebackConfigured);
    if (data.sheetConfigured) {
      sheetUrlInputEl.value = data.sheetCsvUrl;
      sheetInfoEl.textContent = "Loaded the server's default sheet below — replace it to check a different one.";
    } else {
      sheetInfoEl.textContent = "Paste a published Google Sheet CSV URL above (File > Share > Publish to web > CSV).";
    }
  } catch (err) {
    sheetInfoEl.textContent = "Could not load configuration — you can still paste a sheet URL above.";
  }
}

function statusBadgeHtml(status, label) {
  const cls = STATUS_CLASSES[status] || "status-invalid";
  return `<span class="status-badge ${cls}"><span class="orb"></span>${escapeHtml(label)}</span>`;
}

function platformChipHtml(platform) {
  const label = PLATFORM_LABELS[platform];
  if (!label) return `<span class="platform-chip platform-unknown">—</span>`;
  return `<span class="platform-chip platform-${platform}">${label}</span>`;
}

function summarize(results) {
  const summary = { alive: 0, dead: 0, unknown: 0, invalid: 0 };
  for (const r of results) summary[r.status] = (summary[r.status] || 0) + 1;
  return summary;
}

function renderReport(results) {
  lastResults = results;
  const summary = summarize(results);

  summaryEl.innerHTML = `
    <span class="summary-item">${statusBadgeHtml("alive", "Active")}<strong>${summary.alive}</strong></span>
    <span class="summary-item">${statusBadgeHtml("dead", "Inactive")}<strong>${summary.dead}</strong></span>
    <span class="summary-item">${statusBadgeHtml("unknown", "Unverified")}<strong>${summary.unknown}</strong></span>
    <span class="summary-item">Not recognized <strong>${summary.invalid}</strong></span>
  `;

  tableBodyEl.innerHTML = results
    .map(
      (r) => `
        <tr>
          <td class="link-cell"><a href="${escapeHtml(r.normalizedUrl || r.originalLink)}" target="_blank" rel="noopener">${escapeHtml(r.originalLink)}</a></td>
          <td>${platformChipHtml(r.platform)}</td>
          <td>${escapeHtml(r.linkType)}</td>
          <td>${statusBadgeHtml(r.status, r.statusLabel)}</td>
          <td class="detail-cell">${escapeHtml(r.detail || "")}</td>
        </tr>
      `
    )
    .join("");

  reportEl.hidden = false;
}

function renderWriteback(writeback) {
  if (!writeback) {
    writebackNoteEl.hidden = true;
    return;
  }

  if (writeback.ok) {
    writebackNoteEl.textContent = `✓ wrote back to the sheet's "Removed" column — ${writeback.updatedCells} cell(s) updated on tab "${writeback.tabName}"${writeback.skipped ? `, ${writeback.skipped} skipped (unverified/not recognized)` : ""}.`;
    writebackNoteEl.classList.remove("writeback-error");
  } else {
    writebackNoteEl.textContent = `✗ could not write back to the sheet: ${writeback.error}`;
    writebackNoteEl.classList.add("writeback-error");
  }
  writebackNoteEl.hidden = false;
}

function toCsv(results) {
  const headers = ["Row", "Link", "Platform", "Type", "Status", "HTTP Status", "Detail", "Checked At"];
  const escape = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [headers.map(escape).join(",")];
  for (const r of results) {
    lines.push(
      [r.rowIndex, r.originalLink, r.platform, r.linkType, r.statusLabel, r.httpStatus, r.detail, r.checkedAt]
        .map(escape)
        .join(",")
    );
  }
  return lines.join("\n");
}

downloadBtn.addEventListener("click", () => {
  const blob = new Blob([toCsv(lastResults)], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `link-check-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

async function runManualCheck() {
  const link = manualInputEl.value.trim();
  if (!link) return;

  manualCheckBtn.disabled = true;
  manualResultEl.innerHTML = `<p class="checking-text">Checking…</p>`;
  setBusy(true, "quick check…");

  try {
    const res = await fetch("/api/check-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ link }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Check failed");

    const r = data.result;
    manualResultEl.innerHTML = `
      <p>
        ${statusBadgeHtml(r.status, r.statusLabel)}
        ${r.platform !== "unknown" ? platformChipHtml(r.platform) : ""}
        <span class="detail-cell">${escapeHtml(r.detail || "")}</span>
      </p>
    `;
  } catch (err) {
    manualResultEl.innerHTML = `<p class="checking-text">Error: ${escapeHtml(err.message)}</p>`;
  } finally {
    manualCheckBtn.disabled = false;
    setBusy(false);
  }
}

manualCheckBtn.addEventListener("click", runManualCheck);
manualInputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") runManualCheck();
});

function chunk(array, size) {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) chunks.push(array.slice(i, i + size));
  return chunks;
}

// The server has no memory of a "job" between requests (needed for
// serverless hosting) — so the client fetches the row list once, then drives
// the batch itself: one /check-batch call per chunk, accumulating results
// and updating progress as each chunk comes back.
async function runSheetCheck(sheetUrl) {
  const parseRes = await fetch("/api/parse-sheet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sheetUrl }),
  });
  const parseData = await parseRes.json();
  if (!parseRes.ok) throw new Error(parseData.error || "Could not read the sheet");

  const rows = parseData.rows;
  const chunks = chunk(rows, CHUNK_SIZE);
  const results = [];

  for (const [i, rowsChunk] of chunks.entries()) {
    statusTextEl.textContent = `Checking… ${results.length} / ${rows.length}`;

    const res = await fetch("/api/check-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rows: rowsChunk }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Check failed on batch ${i + 1}/${chunks.length}`);

    results.push(...data.results);
    renderReport(results);
    statusTextEl.textContent = `Checking… ${results.length} / ${rows.length}`;
  }

  statusTextEl.textContent = `Done — checked ${results.length} link(s).`;

  if (writebackConfigured) {
    statusTextEl.textContent = `Done — checked ${results.length} link(s). Writing back to sheet…`;
    try {
      const wbRes = await fetch("/api/writeback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ results }),
      });
      const wbData = await wbRes.json();
      renderWriteback(wbRes.ok ? wbData : { ok: false, error: wbData.error || "Write-back failed" });
    } catch (err) {
      renderWriteback({ ok: false, error: err.message });
    }
    statusTextEl.textContent = `Done — checked ${results.length} link(s).`;
  }
}

checkBtn.addEventListener("click", async () => {
  clearError();
  reportEl.hidden = true;
  writebackNoteEl.hidden = true;

  const sheetUrl = sheetUrlInputEl.value.trim();
  if (!sheetUrl) {
    showError("Paste a Google Sheet CSV URL first.");
    return;
  }

  checkBtn.disabled = true;
  statusTextEl.textContent = "Starting…";
  setBusy(true, "batch running…");

  try {
    await runSheetCheck(sheetUrl);
  } catch (err) {
    statusTextEl.textContent = "";
    showError(err.message);
  } finally {
    checkBtn.disabled = false;
    setBusy(false);
  }
});

initPanelTilt();

loadConfig();
