import "dotenv/config";

function intFromEnv(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// Collects TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_TOKEN_2, TELEGRAM_BOT_TOKEN_3, …
// into a list so lib/checkTelegram.js can round-robin across as many bot
// tokens as are configured, spreading fallback traffic to stay under
// Telegram's per-bot rate limits.
function collectTelegramBotTokens() {
  const tokens = [];
  if (process.env.TELEGRAM_BOT_TOKEN) tokens.push(process.env.TELEGRAM_BOT_TOKEN);
  for (let i = 2; process.env[`TELEGRAM_BOT_TOKEN_${i}`]; i += 1) {
    tokens.push(process.env[`TELEGRAM_BOT_TOKEN_${i}`]);
  }
  return tokens;
}

// Vercel/AWS Lambda run Chromium via @sparticuz/chromium's `--single-process`
// build, which is much less tolerant of concurrent pages/contexts than a
// normal multi-process Chromium (see lib/browser.js) — local dev uses a full
// `playwright`-managed browser and doesn't have this constraint.
export const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

export const config = {
  port: intFromEnv("PORT", 3000),
  sheetCsvUrl: process.env.SHEET_CSV_URL || "",
  telegram: {
    concurrency: intFromEnv("TELEGRAM_CONCURRENCY", 5),
    delayMs: intFromEnv("TELEGRAM_DELAY_MS", 200),
    // Optional: one or more Telegram Bot API tokens (from @BotFather), used
    // ONLY as a fallback when the page-check itself is inconclusive (see
    // checkTelegram.js for why it can't be the primary signal).
    botTokens: collectTelegramBotTokens(),
  },
  instagram: {
    // Checks now run through a real headless browser (see lib/browser.js),
    // which is inherently slower per-request (~1-3s of actual page render)
    // than the plain-HTTP scraping this pacing was originally tuned for —
    // that render time already paces requests, so a long extra delay on top
    // mostly just adds wait time rather than avoiding detection the way it
    // did for near-instant raw HTTP calls. Concurrency stays modest since
    // each check is now a real browser page (memory/CPU cost), not a socket
    // — and lower still on serverless's `--single-process` Chromium, which
    // ran out of shared-memory/GPU resources after just 1-2 concurrent pages
    // in production testing on large (500+ link) batches.
    concurrency: intFromEnv("INSTAGRAM_CONCURRENCY", isServerless ? 2 : 3),
    delayMs: intFromEnv("INSTAGRAM_DELAY_MS", 300),
  },
  youtube: {
    // Official oEmbed endpoint, no login/ban risk, so this can run faster
    // than the Instagram/Telegram pools.
    concurrency: intFromEnv("YOUTUBE_CONCURRENCY", 8),
    delayMs: intFromEnv("YOUTUBE_DELAY_MS", 50),
    // Optional: YouTube Data API v3 key. When set, this is used instead of
    // oEmbed for precise public/unlisted/private/deleted detection.
    apiKey: process.env.YOUTUBE_API_KEY || "",
  },
  requestTimeoutMs: intFromEnv("REQUEST_TIMEOUT_MS", 10000),
  google: {
    // Service account for writing the "Removed" column back into the actual
    // Google Sheet (the published CSV link used for reading has no write
    // access and uses a different ID than the real spreadsheet). Prefer
    // GOOGLE_SERVICE_ACCOUNT_KEY (paste the whole downloaded key JSON) —
    // it's the only option Vercel can use. KEY_FILE is local-dev-only.
    serviceAccountKeyJson: process.env.GOOGLE_SERVICE_ACCOUNT_KEY || "",
    serviceAccountKeyFile: process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE || "",
    spreadsheetId: process.env.SHEET_SPREADSHEET_ID || "",
    // Optional: tab/sheet name to write into. Defaults to the spreadsheet's
    // first tab when unset.
    tabName: process.env.SHEET_TAB_NAME || "",
    // Optional: explicit column letter for "Removed" (e.g. "D"). Defaults to
    // auto-detecting a header cell named "Removed" (case-insensitive).
    removedColumn: process.env.SHEET_REMOVED_COLUMN || "",
  },
};
