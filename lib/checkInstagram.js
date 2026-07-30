import * as cheerio from "cheerio";
import { timedFetch, DESKTOP_UA } from "./httpClient.js";
import { getBrowser } from "./browser.js";
import { config } from "../config.js";

const NOT_AVAILABLE_TEXT = "sorry, this page isn't available";
const GENERIC_OG_TITLES = new Set(["instagram", "instagram.com"]);
const PROFILE_UNAVAILABLE_PATTERN = /profile isn.t available|link may be broken, or the profile may have been removed/i;

// Discovered live 2026-07-30: Instagram's "Profile isn't available" /
// "Post isn't available" message is rendered by CLIENT-SIDE JavaScript after
// the page loads — it is never present in the raw HTML a plain `fetch` sees,
// which is why checkPostViaHttp below can't detect it no matter what. A real
// headless browser (lib/browser.js) that actually runs that JS sees the true
// state instead. Verified this differs meaningfully by content type:
//   - PROFILES: reliable. A fake username renders "Profile isn't available";
//     a real one renders real content (follower count, bio, posts). Used as
//     the primary signal below.
//   - POSTS/REELS: NOT reliable, even with a real headless browser. A post
//     already confirmed to exist and be public rendered "Post isn't
//     available" anyway — Meta's GraphQL call for post content succeeds
//     (200) but apparently still requires a logged-in session to return
//     real data for an unauthenticated caller, so headless rendering just
//     reproduces the same false-negative a real logged-out visitor would
//     see. Posts/reels therefore stay on the old plain-HTTP honest no-op.
async function checkProfileViaBrowser(normalizedUrl) {
  const browser = await getBrowser();
  const page = await browser.newPage({ userAgent: DESKTOP_UA });

  try {
    // "networkidle" is unusable here: real profile pages keep background
    // analytics/tracking requests going indefinitely and never go idle, so
    // it reliably timed out on real profiles while only "working" (by
    // accident) on the fast-to-load unavailable-page case. Using
    // "domcontentloaded" plus polling for either outcome text to actually
    // appear is both much faster (~1-1.5s) and correct for both cases.
    await page.goto(normalizedUrl, { waitUntil: "domcontentloaded", timeout: config.requestTimeoutMs });
    await page
      .waitForFunction(
        () => /followers?/i.test(document.body.innerText) || /isn.t available/i.test(document.body.innerText),
        { timeout: config.requestTimeoutMs }
      )
      .catch(() => {}); // fall through to the "unknown" case below if neither ever appears

    const bodyText = await page.locator("body").innerText();

    if (PROFILE_UNAVAILABLE_PATTERN.test(bodyText)) {
      return {
        status: "dead",
        httpStatus: 200,
        detail: "Instagram's rendered page says \"Profile isn't available\" — confirmed removed",
      };
    }

    if (/followers?/i.test(bodyText)) {
      return {
        status: "alive",
        httpStatus: 200,
        detail: "Profile page rendered with real content (follower count present)",
      };
    }

    return {
      status: "unknown",
      httpStatus: 200,
      detail: "Rendered profile page didn't clearly show followers or an unavailable message",
    };
  } finally {
    await page.close();
  }
}

// Instagram aggressively blocks unauthenticated/datacenter requests, and live
// testing confirmed a real profile, a fake profile, and a post URL can all
// return indistinguishable generic login-wall content over plain HTTP — no
// login, private API, or anti-bot evasion here by design. Per explicit
// request, the result is forced binary: only a confirmed-dead signal (404,
// or Instagram's own "page isn't available" text) counts as Removed.
// Everything else defaults to Active. This is still used for posts/reels
// (see the comment above checkProfileViaBrowser for why a headless browser
// doesn't help there) and as a fallback if the headless check itself fails.
async function checkPostViaHttp(normalizedUrl) {
  const result = await timedFetch(normalizedUrl, { redirect: "follow" });

  if (!result.ok) {
    return {
      status: "alive",
      httpStatus: null,
      detail: `Assumed active — request failed (${result.error.message})`,
    };
  }

  const { response } = result;

  if (response.status === 429) {
    return {
      status: "alive",
      httpStatus: 429,
      detail: "Assumed active — rate-limited by Instagram, could not confirm",
    };
  }

  const finalUrl = response.url || "";
  if (finalUrl.includes("/accounts/login") || finalUrl.includes("/challenge")) {
    return {
      status: "alive",
      httpStatus: response.status,
      detail: "Assumed active — Instagram returned a login/challenge wall, could not confirm",
    };
  }

  if (response.status === 404) {
    return {
      status: "dead",
      httpStatus: 404,
      detail: "Instagram returned 404",
    };
  }

  if (response.status !== 200) {
    return {
      status: "alive",
      httpStatus: response.status,
      detail: `Assumed active — unexpected HTTP status ${response.status}`,
    };
  }

  const html = await response.text();
  const $ = cheerio.load(html);
  const bodyText = $("body").text().toLowerCase();

  if (bodyText.includes(NOT_AVAILABLE_TEXT)) {
    return {
      status: "dead",
      httpStatus: 200,
      detail: "Page content says this page isn't available",
    };
  }

  const ogTitle = $('meta[property="og:title"]').attr("content")?.trim();
  const ogDescription = $('meta[property="og:description"]').attr("content")?.trim();
  const hasSpecificContent =
    ogTitle && !GENERIC_OG_TITLES.has(ogTitle.toLowerCase()) && ogDescription;

  if (hasSpecificContent) {
    return {
      status: "alive",
      httpStatus: 200,
      detail: `og:title found: "${ogTitle}"`,
    };
  }

  return {
    status: "alive",
    httpStatus: 200,
    detail: "Could not verify — Instagram no longer exposes any distinguishing content without login, so this is not a real confirmation",
  };
}

export async function checkInstagramLink({ normalizedUrl, linkType }) {
  if (linkType === "profile") {
    try {
      return await checkProfileViaBrowser(normalizedUrl);
    } catch (error) {
      const fallback = await checkPostViaHttp(normalizedUrl);
      return { ...fallback, detail: `${fallback.detail} (headless check failed: ${error.message})` };
    }
  }

  return checkPostViaHttp(normalizedUrl);
}
