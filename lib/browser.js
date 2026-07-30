import { chromium } from "playwright-core";

// A headless browser is only needed for Instagram profile checks (see
// checkInstagram.js) — plain HTTP can't see Instagram's client-rendered
// "Profile isn't available" state. One browser instance is launched lazily
// and reused for the lifetime of the process: on a local dev server that's
// the whole session; on Vercel, launches are ~1-2s, so reusing it across
// requests on the same warm serverless instance matters a lot for latency.
//
// Two different Chromium builds are needed because @sparticuz/chromium only
// ships a Linux x64 binary (matching Vercel's runtime) — it can't run
// locally on Windows/Mac dev machines, so local dev falls back to a full
// `playwright` install's own bundled browser instead.
//
// IMPORTANT: playwright-core and @sparticuz/chromium (package.json
// `dependencies`) are pinned to EXACT versions on purpose, not `^` ranges.
// Playwright talks to Chromium over CDP and is strict about matching the
// exact build it expects (unlike Puppeteer, which @sparticuz/chromium is
// primarily built/tested for) — playwright-core@1.62.x expects Chromium
// 151.x, but @sparticuz/chromium's latest available build is only 149.x as
// of this writing. A version bump on either side without checking the other
// silently breaks Vercel: the browser fails or misbehaves, every Instagram
// check's headless attempt throws, and it silently degrades to the
// no-signal HTTP fallback — which looks exactly like "Instagram checks
// aren't accurate" with no obvious error. Verified the matching pair by
// extracting each playwright-core version's bundled `browsers.json` and
// comparing its `browserVersion` against @sparticuz/chromium's version
// number (which tracks Chromium's own major version). Before bumping either
// dependency, re-verify they still match using that method.
let browserPromise = null;

async function launchBrowser() {
  const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

  if (isServerless) {
    const { default: chromiumServerless } = await import("@sparticuz/chromium");
    return chromium.launch({
      args: chromiumServerless.args,
      executablePath: await chromiumServerless.executablePath(),
      headless: true,
    });
  }

  // Local dev only — `playwright` (with bundled browsers) is a devDependency,
  // not shipped to production, so this import must never run on Vercel.
  const { chromium: localChromium } = await import("playwright");
  return localChromium.launch({ headless: true });
}

export function getBrowser() {
  if (!browserPromise) {
    browserPromise = launchBrowser()
      .then((browser) => {
        // If the browser process crashes or is closed for any reason after
        // a successful launch, every future getBrowser() call would
        // otherwise keep handing back this same dead reference forever
        // (every newPage() on it fails with "Target page, context or
        // browser has been closed") until the whole server restarts. This
        // was a real bug hit in production: once the browser died mid-batch,
        // every remaining Instagram check in that run silently fell back to
        // the no-signal HTTP guess. Resetting the cache here means the next
        // getBrowser() call relaunches a fresh browser instead.
        browser.on("disconnected", () => {
          browserPromise = null;
        });
        return browser;
      })
      .catch((error) => {
        browserPromise = null; // allow retrying on the next call instead of caching a failure forever
        throw error;
      });
  }
  return browserPromise;
}
