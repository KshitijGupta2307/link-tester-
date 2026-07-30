import { getAccessToken } from "./googleAuth.js";

const SHEETS_BASE = "https://sheets.googleapis.com/v4/spreadsheets";

async function sheetsFetch(path, options = {}) {
  const accessToken = await getAccessToken();
  const res = await fetch(`${SHEETS_BASE}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...options.headers,
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Google Sheets API ${res.status}: ${body.slice(0, 400)}`);
  }

  return res.json();
}

// Quotes a tab name for A1-notation ranges (handles spaces/special chars);
// safe to apply even to plain names.
function quoteTabName(tabName) {
  return `'${tabName.replace(/'/g, "''")}'`;
}

export async function getFirstSheetTitle(spreadsheetId) {
  const data = await sheetsFetch(`/${spreadsheetId}?fields=sheets.properties.title`);
  const title = data.sheets?.[0]?.properties?.title;
  if (!title) throw new Error("Could not determine the spreadsheet's first tab name");
  return title;
}

export async function getHeaderRow(spreadsheetId, tabName) {
  const range = encodeURIComponent(`${quoteTabName(tabName)}!1:1`);
  const data = await sheetsFetch(`/${spreadsheetId}/values/${range}`);
  return data.values?.[0] || [];
}

// Writes multiple single-cell values in one request. `updates` is
// [{ rowIndex, value }]; rowIndex is 1-based and matches what the user sees
// in Google Sheets (already how parseSheet.js numbers rows elsewhere).
export async function batchUpdateColumn(spreadsheetId, tabName, columnLetter, updates) {
  if (updates.length === 0) return { updatedCells: 0 };

  const data = {
    valueInputOption: "USER_ENTERED",
    data: updates.map(({ rowIndex, value }) => ({
      range: `${quoteTabName(tabName)}!${columnLetter}${rowIndex}`,
      values: [[value]],
    })),
  };

  const result = await sheetsFetch(`/${spreadsheetId}/values:batchUpdate`, {
    method: "POST",
    body: JSON.stringify(data),
  });

  return { updatedCells: result.totalUpdatedCells || 0 };
}

// Converts a 0-based column index to A1 column letters (0 -> A, 25 -> Z, 26 -> AA, ...).
export function columnIndexToLetter(index) {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}
