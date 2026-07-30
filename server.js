import { app } from "./serverApp.js";
import { config } from "./config.js";

process.on("unhandledRejection", (err) => console.error("Unhandled rejection:", err));
process.on("uncaughtException", (err) => console.error("Uncaught exception:", err));

app.listen(config.port, () => {
  console.log(`Link checker running on http://localhost:${config.port}`);
  if (!config.sheetCsvUrl) {
    console.warn("SHEET_CSV_URL is not set — configure it in .env before checking links.");
  }
});
