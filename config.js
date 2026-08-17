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
    // Checks run through a real headless browser (see lib/browser.js), which
    // is inherently slower per-request (~1-3s of actual page render) than
    // plain-HTTP scraping — that render time already paces requests, so a
    // long extra delay on top mostly just adds wait time. Concurrency stays
    // modest since each check is a real browser page (memory/CPU cost), not
    // a socket.
    concurrency: intFromEnv("INSTAGRAM_CONCURRENCY", 3),
    delayMs: intFromEnv("INSTAGRAM_DELAY_MS", 300),
    // How long to wait for Instagram's client-side JS to render either the
    // real content or the "isn't available" message before giving up and
    // reporting "Unverified" (see lib/checkInstagram.js). Kept above the
    // ~3s observed floor for headroom on a smaller/shared-CPU host instance.
    renderWaitMs: intFromEnv("INSTAGRAM_RENDER_WAIT_MS", 8000),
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
  weblink: {
    // Checks run through the same real headless browser as Instagram (see
    // lib/checkWeblink.js for why: plain HTTP requests get intermittently
    // served a bot-verification "challenge" page by many sites' anti-bot
    // layers, which reads as a normal 200 and produces false "Active"
    // results). Concurrency stays modest for the same reason as Instagram —
    // each check is a real browser page, not just a socket.
    concurrency: intFromEnv("WEBLINK_CONCURRENCY", 4),
    delayMs: intFromEnv("WEBLINK_DELAY_MS", 150),
    // How long to let a page settle (client-side redirects, SPA renders,
    // JS-gated interstitials) before reading its final status/content.
    renderWaitMs: intFromEnv("WEBLINK_RENDER_WAIT_MS", 3000),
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
