import { timedFetch, DESKTOP_UA } from "./httpClient.js";
import { getBrowser, resetBrowser } from "./browser.js";
import { config } from "../config.js";

const UNAVAILABLE_PATTERN = /isn.t available|link may be broken, or the profile may have been removed/i;
// Matches both "browser already gone" (closed/disconnected/crashed) and
// "browser technically alive but starved" (ERR_INSUFFICIENT_RESOURCES) —
// both cases where retrying against the SAME cached browser instance is
// pointless and a full resetBrowser() is needed first (see below).
const BROWSER_DEAD_PATTERN = /closed|disconnected|crashed|insufficient_resources/i;

// Instagram pages are photo/video-heavy, and none of that media is needed to
// read the "isn't available" / follower-count / Follow-button text this
// check relies on. Blocking these request types keeps each check to just the
// page's HTML/JS/XHR — the only sources of the text we check — and keeps
// memory/disk pressure down on a long batch (500+ links).
const BLOCKED_RESOURCE_TYPES = new Set(["image", "media", "font", "stylesheet", "websocket"]);

// Separate, shorter timeout for "did the render finish" than for page
// navigation itself: every confirmed real/dead case resolves in under 3s
// once Chromium is warm, so waiting the full request timeout (10s default)
// on a stuck page just makes bad cases slow instead of failing over quickly.
// Kept above that observed floor for headroom on a smaller/shared-CPU host
// instance rather than tuned to the exact minimum.
const RENDER_WAIT_MS = config.instagram.renderWaitMs;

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
// browser hiccup degrades to an honest "couldn't verify" instead of an
// unhandled error.
//
// By explicit user decision (2026-08-17, reversing the earlier
// "binary-forced-active" choice): this NEVER guesses "alive" here. A plain
// fetch never sees Instagram's client-rendered "isn't available" text (see
// the big comment above checkContentViaBrowser), so a non-404 response tells
// us nothing about whether the link is really still up — Instagram serves
// the same generic 200 app-shell for both real and removed content. Reporting
// "alive" in that situation is a guess dressed up as a result, and it's
// exactly what caused a whole batch to come back false-"Active" when the
// headless browser couldn't run. "unknown" (shown as "Unverified") is the
// only honest answer here; 404 is the one case a plain request can actually
// confirm dead.
async function checkViaHttp(normalizedUrl) {
  const result = await timedFetch(normalizedUrl, { redirect: "follow" });

  if (!result.ok) {
    return { status: "unknown", httpStatus: null, detail: `Could not verify — request failed (${result.error.message})` };
  }

  const { response } = result;

  if (response.status === 404) {
    return { status: "dead", httpStatus: 404, detail: "Instagram returned 404" };
  }

  return {
    status: "unknown",
    httpStatus: response.status,
    detail: `Could not verify via plain HTTP (status ${response.status}) — Instagram's availability signal is client-rendered and the headless browser check was unavailable`,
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
    } else if (/timeout/i.test(error.message)) {
      // A navigation timeout (browser itself still fine, just a slow
      // request — e.g. cold-start right after a fresh launch) is worth one
      // retry with the same warm browser before falling back to the
      // less-reliable HTTP guess. Same reasoning as checkWeblink.js, which
      // is where this gap was actually observed live.
      try {
        return await checkContentViaBrowser(normalizedUrl, contentType);
      } catch (retryError) {
        error = retryError;
      }
    }

    // Logged server-side (not just tucked into the CSV's Detail column) so a
    // browser-launch/environment problem like the Docker root-sandbox bug
    // shows up in Render's log stream immediately instead of only being
    // discoverable as "every Instagram link reports Unverified" after the
    // fact — if this line is firing for most/all links in a batch, the
    // headless browser isn't working in that environment at all and needs
    // fixing there, not by trusting the HTTP fallback's guess.
    console.error(
      `[instagram] headless check failed for ${normalizedUrl}, falling back to plain HTTP: ${error.message}`
    );
    const fallback = await checkViaHttp(normalizedUrl);
    return { ...fallback, detail: `${fallback.detail} (headless check failed: ${error.message})` };
  }
}
