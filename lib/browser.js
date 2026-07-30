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
    browserPromise = launchBrowser().catch((error) => {
      browserPromise = null; // allow retrying on the next call instead of caching a failure forever
      throw error;
    });
  }
  return browserPromise;
}
