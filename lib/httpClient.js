import { config } from "../config.js";

export const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

// Shared fetch wrapper: consistent headers, timeout, and error normalization
// so checkTelegram.js and checkInstagram.js don't each reinvent this.
export async function timedFetch(url, options = {}) {
  const { timeoutMs = config.requestTimeoutMs, headers = {}, ...rest } = options;
  try {
    const response = await fetch(url, {
      ...rest,
      headers: {
        "User-Agent": DESKTOP_UA,
        "Accept-Language": "en-US,en;q=0.9",
        ...headers,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { ok: true, response };
  } catch (error) {
    return { ok: false, error };
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
