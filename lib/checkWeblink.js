import { timedFetch } from "./httpClient.js";

// Confirmed-dead HTTP statuses for a generic web link — the resource is
// definitively gone. Everything else that responds (auth walls, rate
// limits, server errors, unusual redirect chains) is left "unknown" rather
// than guessed either way: unlike Instagram/Telegram/YouTube, a random
// third-party site returning e.g. 403 or 500 doesn't reliably mean the
// linked content itself was taken down (could be a bot-block, a transient
// outage, geo-restriction, etc.), so this stays honest instead of forcing
// a binary answer the way Instagram was explicitly asked to.
const DEAD_STATUSES = new Set([404, 410]);

// Some servers mishandle or block HEAD even though the page is genuinely
// up (403/405/406/501, or a network-level failure) — fall back to a real
// GET in those cases rather than reporting a false dead/unknown.
const NEEDS_GET_FALLBACK_STATUSES = new Set([403, 405, 406, 501]);

async function requestStatus(normalizedUrl, method) {
  return timedFetch(normalizedUrl, { method, redirect: "follow" });
}

// Known limitation, same class as the rest of this app's checks: this only
// confirms the URL itself resolves with a non-dead HTTP status. It cannot
// detect a "soft 404" — a page that returns 200 but renders a client-side
// or template "not found" message (the same limitation that originally made
// Instagram's plain-HTTP check useless before the headless-browser check was
// added). Not solved here since it isn't safe to guess generically across
// arbitrary third-party sites the way the platform-specific text checks are.
export async function checkWeblinkLink({ normalizedUrl }) {
  // HEAD first: cheap, no response body to transfer, and sufficient for a
  // pure existence check on most servers.
  let result = await requestStatus(normalizedUrl, "HEAD");

  const shouldRetryWithGet = !result.ok || NEEDS_GET_FALLBACK_STATUSES.has(result.response.status);
  if (shouldRetryWithGet) {
    result = await requestStatus(normalizedUrl, "GET");
  }

  if (!result.ok) {
    return { status: "unknown", httpStatus: null, detail: `Request failed: ${result.error.message}` };
  }

  const { response } = result;
  // Only the status matters here — release the body (which a GET fallback
  // may have started downloading) without reading it into memory.
  await response.body?.cancel().catch(() => {});

  if (response.ok) {
    return { status: "alive", httpStatus: response.status, detail: `Page responded with HTTP ${response.status}` };
  }

  if (DEAD_STATUSES.has(response.status)) {
    return {
      status: "dead",
      httpStatus: response.status,
      detail: `Page returned HTTP ${response.status} (not found/gone)`,
    };
  }

  return {
    status: "unknown",
    httpStatus: response.status,
    detail: `Page returned HTTP ${response.status} — inconclusive, could not confirm removal`,
  };
}
