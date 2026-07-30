import { parse } from "csv-parse/sync";

const LINK_COLUMN_CANDIDATES = [
  "link",
  "links",
  "url",
  "urls",
  "profile link",
  "social link",
  "instagram/telegram",
];

export class SheetFetchError extends Error {}
export class SheetFormatError extends Error {
  constructor(message, detectedColumns) {
    super(message);
    this.detectedColumns = detectedColumns;
  }
}

async function fetchCsvText(sheetCsvUrl) {
  let response;
  try {
    response = await fetch(sheetCsvUrl, { signal: AbortSignal.timeout(15000) });
  } catch (error) {
    throw new SheetFetchError(
      `Could not reach the Google Sheet URL: ${error.message}`
    );
  }

  if (!response.ok) {
    throw new SheetFetchError(
      `Google Sheet URL returned HTTP ${response.status}. Verify the sheet is published to the web (File > Share > Publish to web) as CSV.`
    );
  }

  const text = await response.text();
  if (text.trim().startsWith("<")) {
    throw new SheetFetchError(
      "The URL returned an HTML page instead of CSV. Verify File > Share > Publish to web is enabled and set to CSV format, and that you copied the CSV export link."
    );
  }

  return text;
}

function findLinkColumn(headers) {
  const normalized = headers.map((h) => h.trim().toLowerCase());

  for (const candidate of LINK_COLUMN_CANDIDATES) {
    const idx = normalized.indexOf(candidate);
    if (idx !== -1) return headers[idx];
  }

  // Fallback: any header containing "link" or "url" as a substring.
  const substringIdx = normalized.findIndex(
    (h) => h.includes("link") || h.includes("url")
  );
  if (substringIdx !== -1) return headers[substringIdx];

  // Last resort: a single-column sheet with no clear header.
  if (headers.length === 1) return headers[0];

  return null;
}

// Fetches the published sheet's CSV export and returns an array of
// { rowIndex, rawLink } for every non-empty cell in the detected link column.
// rowIndex is 1-based and counts the header row, matching what the user sees
// in Google Sheets.
export async function parseSheet(sheetCsvUrl) {
  if (!sheetCsvUrl) {
    throw new SheetFetchError(
      "No sheet URL configured. Set SHEET_CSV_URL or pass sheetUrl in the request."
    );
  }

  const csvText = await fetchCsvText(sheetCsvUrl);

  let records;
  try {
    records = parse(csvText, {
      columns: true,
      skip_empty_lines: true,
      relax_column_count: true,
      trim: true,
    });
  } catch (error) {
    throw new SheetFormatError(`Could not parse the sheet as CSV: ${error.message}`, []);
  }

  if (records.length === 0) {
    return [];
  }

  const headers = Object.keys(records[0]);
  const linkColumn = findLinkColumn(headers);

  if (!linkColumn) {
    throw new SheetFormatError(
      `No link/URL column found. Detected columns: ${headers.join(", ")}. Rename the link column to "Link" or "URL".`,
      headers
    );
  }

  const rows = [];
  records.forEach((record, i) => {
    const rawLink = (record[linkColumn] || "").trim();
    if (rawLink) {
      rows.push({ rowIndex: i + 2, rawLink }); // +2: header row + 1-based
    }
  });

  return rows;
}
