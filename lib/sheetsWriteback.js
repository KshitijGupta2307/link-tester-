import { config } from "../config.js";
import { getFirstSheetTitle, getHeaderRow, batchUpdateColumn, columnIndexToLetter } from "./sheetsClient.js";

export function isWritebackConfigured() {
  const { serviceAccountKeyJson, serviceAccountKeyFile, spreadsheetId } = config.google;
  return Boolean((serviceAccountKeyJson || serviceAccountKeyFile) && spreadsheetId);
}

// Writes TRUE/FALSE into the sheet's "Removed" column for every row that got
// a definite alive/dead verdict: TRUE when the link is dead (removed), FALSE
// when it's alive. Rows with "unknown"/"invalid" status are left untouched
// rather than guessed, since overwriting a real spreadsheet with an unsure
// answer is worse than leaving the existing value in place.
export async function writeRemovedColumn(results) {
  const { spreadsheetId, tabName: configuredTab, removedColumn: removedColumnOverride } = config.google;

  const tabName = configuredTab || (await getFirstSheetTitle(spreadsheetId));

  let columnLetter = removedColumnOverride;
  if (!columnLetter) {
    const header = await getHeaderRow(spreadsheetId, tabName);
    const idx = header.findIndex((h) => String(h).trim().toLowerCase() === "removed");
    if (idx === -1) {
      throw new Error(
        `No "Removed" column found in the sheet's header row (tab "${tabName}"). Add a column titled "Removed", or set SHEET_REMOVED_COLUMN to its letter.`
      );
    }
    columnLetter = columnIndexToLetter(idx);
  }

  const updates = results
    .filter((r) => r.rowIndex != null && (r.status === "alive" || r.status === "dead"))
    .map((r) => ({ rowIndex: r.rowIndex, value: r.status === "dead" ? "TRUE" : "FALSE" }));

  const skipped = results.length - updates.length;
  const { updatedCells } = await batchUpdateColumn(spreadsheetId, tabName, columnLetter, updates);

  return { updatedCells, skipped, tabName, columnLetter };
}
