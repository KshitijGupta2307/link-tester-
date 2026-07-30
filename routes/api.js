import express from "express";
import { config } from "../config.js";
import { parseSheet, SheetFetchError, SheetFormatError } from "../lib/parseSheet.js";
import { checkLinks } from "../lib/checkLinks.js";
import { checkSingleLink } from "../lib/checkSingleLink.js";
import { isWritebackConfigured, writeRemovedColumn } from "../lib/sheetsWriteback.js";

export const router = express.Router();

// Every route here is a single stateless request/response — there's no
// server-side job store or polling. That's a deliberate constraint, not a
// simplification for its own sake: on serverless hosting (Vercel), each
// request can land on a different, memory-less instance, so an in-memory
// "current job" (the old design) silently breaks — a status poll can hit an
// instance that never saw the job start. The client now owns the batch: it
// fetches the row list, splits it into chunks, and calls /check-batch once
// per chunk, accumulating results itself. Each call fully completes within
// one request, which also keeps every call comfortably under serverless
// function time limits.

router.get("/config", (req, res) => {
  res.json({
    sheetConfigured: Boolean(config.sheetCsvUrl),
    sheetCsvUrl: config.sheetCsvUrl || null,
    writebackConfigured: isWritebackConfigured(),
  });
});

router.post("/check-link", async (req, res) => {
  const link = (req.body?.link || "").trim();
  if (!link) {
    return res.status(400).json({ error: "No link provided." });
  }

  const result = await checkSingleLink(link);
  res.json({ result });
});

// Step 1 of a sheet-based check: just resolves the sheet into a row list.
// No link-checking happens here, so it's fast regardless of how many rows
// the sheet has — the client chunks this list itself before calling
// /check-batch.
router.post("/parse-sheet", async (req, res) => {
  const sheetUrl = req.body?.sheetUrl || config.sheetCsvUrl;

  let rows;
  try {
    rows = await parseSheet(sheetUrl);
  } catch (error) {
    if (error instanceof SheetFetchError) {
      return res.status(502).json({ error: error.message });
    }
    if (error instanceof SheetFormatError) {
      return res.status(400).json({ error: error.message });
    }
    return res.status(500).json({ error: `Unexpected error reading sheet: ${error.message}` });
  }

  if (rows.length === 0) {
    return res.status(400).json({ error: "No links found in that sheet." });
  }

  res.json({ rows });
});

// Step 2: checks one chunk of rows (already platform-detected, deduped, and
// concurrency-limited inside checkLinks) and returns immediately — no job id.
router.post("/check-batch", async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (rows.length === 0) {
    return res.status(400).json({ error: "No rows provided." });
  }

  try {
    const { results } = await checkLinks(rows);
    res.json({ results });
  } catch (error) {
    res.status(500).json({ error: `Unexpected error checking links: ${error.message}` });
  }
});

// Step 3 (optional): once the client has accumulated results for every row,
// it calls this once to write the "Removed" column back into the sheet.
router.post("/writeback", async (req, res) => {
  if (!isWritebackConfigured()) {
    return res.status(400).json({ error: "Sheet write-back is not configured." });
  }

  const results = Array.isArray(req.body?.results) ? req.body.results : [];
  if (results.length === 0) {
    return res.status(400).json({ error: "No results provided." });
  }

  try {
    const outcome = await writeRemovedColumn(results);
    res.json({ ok: true, ...outcome });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message });
  }
});
