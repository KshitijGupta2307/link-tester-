import { timedFetch, DESKTOP_UA } from "./httpClient.js";
import { getBrowser, resetBrowser } from "./browser.js";
import { config, isServerless } from "../config.js";

const UNAVAILABLE_PATTERN = /isn.t available|link may be broken, or the profile may have been removed/i;
// Matches both "browser already gone" (closed/disconnected/crashed) and
// "browser technically alive but starved" (ERR_INSUFFICIENT_RESOURCES) —
// both cases where retrying against the SAME cached browser instance is
// pointless and a full resetBrowser() is needed first (see below).
const BROWSER_DEAD_PATTERN = /closed|disconnected|crashed|insufficient_resources/i;

// Instagram pages are photo/video-heavy, and none of that media is needed to
// read the "isn't available" / follower-count / Follow-button text this
// check relies on. On serverless, downloading and caching it was filling
// Vercel's limited /tmp (used for Chromium's shared-memory + disk cache
// since --disable-dev-shm-usage redirects there) within just one or two
// links, which showed up as GPU shared-memory allocation failures and
// ERR_INSUFFICIENT_RESOURCES. Blocking these request types keeps each check
// to just the page's HTML/JS/XHR — the only sources of the text we check.
const BLOCKED_RESOURCE_TYPES = new Set(["image", "media", "font", "stylesheet", "websocket"]);

// Separate, shorter timeout for "did the render finish" than for page
// navigation itself: every confirmed real/dead case in local testing resolved
// in under 3s, so waiting the full request timeout (10s default) on a stuck
// page just makes bad cases slow instead of failing over quickly. Longer on
// serverless: confirmed live on Vercel (2026-08-01) that its headless
// Chromium is slower/more CPU-throttled than a local dev machine — a
// genuinely dead profile that rendered "isn't available" reliably within ~2s
// locally was still mid-render at the old flat 6s cutoff on Vercel, landing
// on "unknown" instead of waiting the extra couple seconds it needed.
const RENDER_WAIT_MS = isServerless ? 12000 : 6000;

const CONTENT_CHECKS = {
  profile: {
    // A real profile page always shows its follower count.
    alivePattern: /followers?/i,
    aliveDetail: "Profile page rendered with real content (follower count present)",
    deadDetail: "Instagram's rendered page says \"Profile isn't available\" — confirmed removed",
    unknownDetail: "Rendered profile page didn't clearly show followers or an unavailable message",
  },
  post: {
    // A real post/reel page always shows a Follow button and a relative
    // timestamp (e.g. "15h", "2d") next to the poster's name.
    alivePattern: /\bFollow\b|\b\d+[hdwm]\b/,
    aliveDetail: "Post page rendered with real content (Follow button/timestamp present)",
    deadDetail: "Instagram's rendered page says \"Post isn't available\" — confirmed removed",
    unknownDetail: "Rendered post page didn't clearly show real content or an unavailable message",
  },
};

// Discovered live 2026-07-30: Instagram's "Profile/Post isn't available"
// message is rendered by CLIENT-SIDE JavaScript after the page loads — it is
// never present in the raw HTML a plain `fetch` sees, which is why
// checkViaHttp below can never detect it no matter what. A real headless
// browser (lib/browser.js) that actually runs that JS sees the true state
// instead, for BOTH profiles and posts/reels — an earlier version of this
// file concluded posts couldn't be checked this way, but that conclusion was
// based on a test post shortcode that was never actually confirmed to be
// live. Re-verified properly this time: pulled real, currently-live post/reel
// URLs straight off an active account's own profile grid and confirmed they
// render distinguishable real content (Follow button, timestamp), while a
// user-confirmed-removed reel consistently renders "Post isn't available".
async function checkContentViaBrowser(normalizedUrl, contentType) {
  const checks = CONTENT_CHECKS[contentType];
  const browser = await getBrowser();
  const page = await browser.newPage({ userAgent: DESKTOP_UA });

  try {
    await page.route("**/*", (route) => {
      const resourceType = route.request().resourceType();
      if (BLOCKED_RESOURCE_TYPES.has(resourceType)) {
        return route.abort();
      }
      return route.continue();
    });

    // "networkidle" is unusable here: real pages keep background
    // analytics/tracking requests going indefinitely and never go idle, so
    // it reliably timed out on real content while only "working" (by
    // accident) on the fast-to-load unavailable-page case. Using
    // "domcontentloaded" plus polling for either outcome to actually appear
    // is both much faster (~1-2s) and correct for both cases.
    await page.goto(normalizedUrl, { waitUntil: "domcontentloaded", timeout: config.requestTimeoutMs });
    await page
      .waitForFunction(
        (aliveSource) =>
          new RegExp(aliveSource, "i").test(document.body.innerText) || /isn.t available/i.test(document.body.innerText),
        checks.alivePattern.source,
        { timeout: RENDER_WAIT_MS }
      )
      .catch(() => {}); // fall through to the "unknown" case below if neither ever appears

    const bodyText = await page.locator("body").innerText();

    if (UNAVAILABLE_PATTERN.test(bodyText)) {
      return { status: "dead", httpStatus: 200, detail: checks.deadDetail };
    }

    if (checks.alivePattern.test(bodyText)) {
      return { status: "alive", httpStatus: 200, detail: checks.aliveDetail };
    }

    return { status: "unknown", httpStatus: 200, detail: checks.unknownDetail };
  } finally {
    await page.close();
  }
}

// Plain-HTTP fallback, used only if the headless browser check itself fails
// outright (browser launch error, crash, etc.) — kept as a safety net so a
// browser hiccup degrades to a best-effort guess instead of an error.
async function checkViaHttp(normalizedUrl) {
  const result = await timedFetch(normalizedUrl, { redirect: "follow" });

  if (!result.ok) {
    return { status: "alive", httpStatus: null, detail: `Assumed active — request failed (${result.error.message})` };
  }

  const { response } = result;

  if (response.status === 404) {
    return { status: "dead", httpStatus: 404, detail: "Instagram returned 404" };
  }

  if (response.status !== 200) {
    return { status: "alive", httpStatus: response.status, detail: `Assumed active — unexpected HTTP status ${response.status}` };
  }

  return {
    status: "alive",
    httpStatus: 200,
    detail: "Could not verify via plain HTTP — Instagram's availability signal is client-rendered",
  };
}

export async function checkInstagramLink({ normalizedUrl, linkType }) {
  const contentType = linkType === "profile" ? "profile" : "post";

  try {
    return await checkContentViaBrowser(normalizedUrl, contentType);
  } catch (error) {
    // The shared browser can die or become resource-starved mid-batch (crash,
    // OOM, ERR_INSUFFICIENT_RESOURCES, etc.). A plain crash/disconnect
    // self-heals on the next getBrowser() call (see browser.js), but a
    // starved-yet-still-connected browser doesn't fire that event — so
    // resetBrowser() is called explicitly here before retrying, to guarantee
    // the retry gets a fresh instance instead of hitting the same starved one.
    if (BROWSER_DEAD_PATTERN.test(error.message)) {
      try {
        await resetBrowser();
        return await checkContentViaBrowser(normalizedUrl, contentType);
      } catch (retryError) {
        error = retryError;
      }
    }

    const fallback = await checkViaHttp(normalizedUrl);
    return { ...fallback, detail: `${fallback.detail} (headless check failed: ${error.message})` };
  }
}
