import { getBrowser, resetBrowser } from "./browser.js";
import { timedFetch, DESKTOP_UA } from "./httpClient.js";
import { config } from "../config.js";

// Confirmed-dead HTTP statuses — the resource is definitively gone.
const DEAD_STATUSES = new Set([404, 410]);

// Generic dead-page phrases, checked against the final rendered text as a
// second signal alongside the HTTP status — catches a "soft" dead page that
// a site serves with the wrong status code (e.g. a custom error template
// that returns 200), the same class of gap phrase-matching already covers
// for Telegram's invite pages.
const DEAD_PHRASES = [
  "page not found",
  "410 gone",
  "404 not found",
  "content is no longer available",
  "no longer available",
  "has been removed",
  "removal notice",
  "does not exist",
  "doesn't exist",
  "we can't find that page",
  "cannot be found",
  "this page could not be found",
];

function bodyLooksDead(text) {
  const lower = text.toLowerCase();
  return DEAD_PHRASES.some((phrase) => lower.includes(phrase));
}

const BLOCKED_RESOURCE_TYPES = new Set(["image", "media", "font", "stylesheet", "websocket"]);
const RENDER_WAIT_MS = config.weblink.renderWaitMs;
// Same "browser is dead vs. just starved" pattern as checkInstagram.js.
const BROWSER_DEAD_PATTERN = /closed|disconnected|crashed|insufficient_resources/i;

// Primary check: a real headless browser, not plain HTTP. Confirmed live
// (2026-08-17) that plain `fetch` is not trustworthy for this: checking a
// genuinely removed page (a Scribd document showing "Removal Notice") flip-
// flopped between the true 410 and Fastly's "Client Challenge" bot-
// verification stub (a generic JS-gated interstitial that reads as a normal
// 200) depending on which edge node handled the request — roughly half the
// requests came back as a false "Active". A real Chromium instance reached
// the true page 4/4 times with no challenge ever triggered, since its real
// TLS/HTTP fingerprint and actual JS execution isn't distinguishable from a
// genuine visitor's browser. Reuses the same shared browser as Instagram
// checks (lib/browser.js).
async function checkViaBrowser(normalizedUrl) {
  const browser = await getBrowser();
  const page = await browser.newPage({ userAgent: DESKTOP_UA });

  try {
    await page.route("**/*", (route) => {
      const resourceType = route.request().resourceType();
      if (BLOCKED_RESOURCE_TYPES.has(resourceType)) return route.abort();
      return route.continue();
    });

    const response = await page.goto(normalizedUrl, {
      waitUntil: "domcontentloaded",
      timeout: config.requestTimeoutMs,
    });
    // Give any client-side redirect/bot-challenge/SPA render a moment to
    // settle before reading the page — cheap insurance even though the
    // navigation status alone was enough in every case tested live.
    await page.waitForTimeout(RENDER_WAIT_MS);

    const finalStatus = response?.status() ?? null;
    const bodyText = await page.locator("body").innerText().catch(() => "");

    if (finalStatus && DEAD_STATUSES.has(finalStatus)) {
      return { status: "dead", httpStatus: finalStatus, detail: `Page returned HTTP ${finalStatus} (not found/gone)` };
    }

    if (bodyLooksDead(bodyText)) {
      return { status: "dead", httpStatus: finalStatus, detail: "Rendered page shows a not-found/removed message" };
    }

    if (finalStatus && finalStatus >= 200 && finalStatus < 300) {
      return { status: "alive", httpStatus: finalStatus, detail: `Page responded with HTTP ${finalStatus}` };
    }

    return {
      status: "unknown",
      httpStatus: finalStatus,
      detail: finalStatus ? `Page returned HTTP ${finalStatus} — inconclusive, could not confirm removal` : "Could not determine page status",
    };
  } finally {
    await page.close();
  }
}

// Some servers mishandle or block HEAD even though the page is genuinely
// up — fall back to a real GET in those cases.
const NEEDS_GET_FALLBACK_STATUSES = new Set([403, 405, 406, 501]);

async function requestStatus(normalizedUrl, method) {
  return timedFetch(normalizedUrl, { method, redirect: "follow" });
}

// Plain-HTTP fallback, used only if the headless browser check itself fails
// outright (browser launch error, crash, resource exhaustion) — same
// safety-net role as checkInstagram.js's HTTP fallback. Known to be less
// reliable than the browser path (see checkViaBrowser above), so it's kept
// as a last resort rather than the primary signal.
async function checkViaHttp(normalizedUrl) {
  let result = await requestStatus(normalizedUrl, "HEAD");

  const shouldRetryWithGet = !result.ok || NEEDS_GET_FALLBACK_STATUSES.has(result.response.status);
  if (shouldRetryWithGet) {
    result = await requestStatus(normalizedUrl, "GET");
  }

  if (!result.ok) {
    return { status: "unknown", httpStatus: null, detail: `Request failed: ${result.error.message}` };
  }

  const { response } = result;
  await response.body?.cancel().catch(() => {});

  if (response.ok) {
    return { status: "alive", httpStatus: response.status, detail: `Page responded with HTTP ${response.status}` };
  }

  if (DEAD_STATUSES.has(response.status)) {
    return { status: "dead", httpStatus: response.status, detail: `Page returned HTTP ${response.status} (not found/gone)` };
  }

  return {
    status: "unknown",
    httpStatus: response.status,
    detail: `Page returned HTTP ${response.status} — inconclusive, could not confirm removal`,
  };
}

// Known limitation, same class as the rest of this app's checks: sites
// protected by a CAPTCHA that needs actual human/puzzle solving (not just a
// JS-executable challenge) can't be resolved by a headless browser either —
// those will land on "unknown" rather than a guessed answer.
export async function checkWeblinkLink({ normalizedUrl }) {
  try {
    return await checkViaBrowser(normalizedUrl);
  } catch (error) {
    if (BROWSER_DEAD_PATTERN.test(error.message)) {
      try {
        await resetBrowser();
        return await checkViaBrowser(normalizedUrl);
      } catch (retryError) {
        error = retryError;
      }
    } else if (/timeout/i.test(error.message)) {
      // A navigation timeout (as opposed to the browser itself being dead)
      // is very likely a one-off — confirmed live: it happened only on the
      // very first check right after a fresh browser launch (cold-start
      // overlapping the navigation budget), then succeeded immediately on
      // retry, every time. Worth one retry with the same warm browser
      // instance before falling back to the less-reliable plain-HTTP path.
      try {
        return await checkViaBrowser(normalizedUrl);
      } catch (retryError) {
        error = retryError;
      }
    }

    console.error(`[weblink] headless check failed for ${normalizedUrl}, falling back to plain HTTP: ${error.message}`);
    const fallback = await checkViaHttp(normalizedUrl);
    return { ...fallback, detail: `${fallback.detail} (headless check failed: ${error.message})` };
  }
}
