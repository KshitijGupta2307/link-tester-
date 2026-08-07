import { chromium } from "playwright";

// One headless browser instance, launched lazily and reused for the life of
// the process — Instagram checks (see checkInstagram.js) need a real browser
// because Instagram's "isn't available" state is rendered by client-side JS
// that a plain HTTP fetch never sees.
//
// Runs via Playwright's official Docker image on Render (see ../Dockerfile),
// which ships Chromium pre-installed and exactly matched to this npm
// version — no separate browser-download step, so there's no build-vs-runtime
// path mismatch and no cross-package version pinning to maintain. (This
// project used to run a split @sparticuz/chromium + playwright-core setup
// for Vercel's serverless functions; that added a real, recurring class of
// bug — version/path mismatches that silently broke every Instagram check —
// and was dropped when the app moved to a normal always-on host.)
let browserPromise = null;
let pagesServed = 0;

// Recycle the whole browser well before a long batch (500+ links) can build
// up enough shared-memory/cache pressure to degrade or crash it — a relaunch
// is cheap (~1-2s) next to the cost of silently falling back to the
// no-signal HTTP guess for the rest of a batch once it does crash.
const MAX_PAGES_PER_BROWSER = 25;

function launchBrowser() {
  return chromium.launch({ headless: true });
}

export async function getBrowser() {
  if (browserPromise && pagesServed >= MAX_PAGES_PER_BROWSER) {
    await resetBrowser();
  }

  if (!browserPromise) {
    pagesServed = 0;
    browserPromise = launchBrowser()
      .then((browser) => {
        // If the browser process crashes or is closed after a successful
        // launch, every future getBrowser() call would otherwise keep
        // handing back this same dead reference forever. Resetting the
        // cache here means the next call relaunches a fresh browser.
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

  pagesServed += 1;
  return browserPromise;
}

// Explicit reset for when the cached browser is still technically connected
// but starved of resources (e.g. ERR_INSUFFICIENT_RESOURCES) — that doesn't
// fire the "disconnected" event above, so without this the cache would keep
// handing back the same degraded instance for the rest of the batch.
export async function resetBrowser() {
  const current = browserPromise;
  browserPromise = null;
  pagesServed = 0;
  if (!current) return;
  try {
    const browser = await current;
    await browser.close();
  } catch {
    // already dead/never launched — nothing to close
  }
}
