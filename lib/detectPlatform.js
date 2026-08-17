const INSTAGRAM_HOSTS = new Set(["instagram.com", "instagr.am"]);
const TELEGRAM_HOSTS = new Set(["t.me", "telegram.me", "telegram.dog"]);
const YOUTUBE_HOSTS = new Set(["youtube.com", "m.youtube.com", "youtu.be", "youtube-nocookie.com"]);

const INSTAGRAM_POST_PREFIXES = new Set(["p", "reel", "reels", "tv"]);
const INSTAGRAM_RESERVED = new Set([
  "explore",
  "accounts",
  "direct",
  "stories",
  "about",
  "developer",
  "legal",
  "emails",
  "web",
]);
const TELEGRAM_RESERVED = new Set([
  "share",
  "proxy",
  "iv",
  "socks",
  "addstickers",
  "addtheme",
  "confirmphone",
  "login",
  "addemoji",
]);

function stripWww(hostname) {
  return hostname.replace(/^www\./i, "").toLowerCase();
}

function tryParseUrl(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed);
  } catch {
    try {
      return new URL(`https://${trimmed}`);
    } catch {
      return null;
    }
  }
}

function detectInstagram(url, originalLink) {
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    return invalidResult(originalLink, "instagram", "No profile or post path in Instagram link");
  }

  const first = segments[0].toLowerCase();

  if (INSTAGRAM_POST_PREFIXES.has(first) && segments[1]) {
    return {
      platform: "instagram",
      linkType: "post",
      normalizedUrl: `https://www.instagram.com/${first}/${segments[1]}/`,
      originalLink,
      valid: true,
    };
  }

  // Instagram's own UI generates username-prefixed post/reel URLs too, e.g.
  // /nasa/reel/<code>/ instead of the bare /reel/<code>/ — same content,
  // just with the poster's username in the path. Normalize to the bare form
  // either way, since that's the canonical/shareable shape.
  if (INSTAGRAM_POST_PREFIXES.has((segments[1] || "").toLowerCase()) && segments[2]) {
    return {
      platform: "instagram",
      linkType: "post",
      normalizedUrl: `https://www.instagram.com/${segments[1].toLowerCase()}/${segments[2]}/`,
      originalLink,
      valid: true,
    };
  }

  if (first === "stories") {
    return {
      platform: "instagram",
      linkType: "unsupported",
      normalizedUrl: null,
      originalLink,
      valid: false,
      reason: "Stories expire within 24h and can't be meaningfully checked",
    };
  }

  if (segments.length === 1 && !INSTAGRAM_RESERVED.has(first)) {
    return {
      platform: "instagram",
      linkType: "profile",
      normalizedUrl: `https://www.instagram.com/${first}/`,
      originalLink,
      valid: true,
    };
  }

  return {
    platform: "instagram",
    linkType: "unsupported",
    normalizedUrl: null,
    originalLink,
    valid: false,
    reason: "Unrecognized Instagram link shape",
  };
}

function detectTelegram(url, originalLink) {
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    return invalidResult(originalLink, "telegram", "No channel/user path in Telegram link");
  }

  const first = segments[0];

  if (first.toLowerCase() === "joinchat" && segments[1]) {
    return {
      platform: "telegram",
      linkType: "invite",
      normalizedUrl: `https://t.me/joinchat/${segments[1]}`,
      originalLink,
      valid: true,
    };
  }

  if (first.startsWith("+") && first.length > 1) {
    return {
      platform: "telegram",
      linkType: "invite",
      normalizedUrl: `https://t.me/${first}`,
      originalLink,
      valid: true,
    };
  }

  if (first.toLowerCase() === "s" && segments[1]) {
    return {
      platform: "telegram",
      linkType: "channel_or_user",
      normalizedUrl: `https://t.me/${segments[1]}`,
      originalLink,
      valid: true,
    };
  }

  if (segments.length === 1 && !TELEGRAM_RESERVED.has(first.toLowerCase())) {
    return {
      platform: "telegram",
      linkType: "channel_or_user",
      normalizedUrl: `https://t.me/${first}`,
      originalLink,
      valid: true,
    };
  }

  return {
    platform: "telegram",
    linkType: "unsupported",
    normalizedUrl: null,
    originalLink,
    valid: false,
    reason: "Unrecognized Telegram link shape",
  };
}

// Only video links are supported (per explicit scope decision) — channel,
// playlist, and handle URLs are reported as unsupported rather than guessed.
function detectYouTube(url, originalLink) {
  const host = stripWww(url.hostname);
  const segments = url.pathname.split("/").filter(Boolean);
  let videoId = null;

  if (host === "youtu.be") {
    videoId = segments[0] || null;
  } else if (segments[0] === "watch") {
    videoId = url.searchParams.get("v");
  } else if ((segments[0] === "shorts" || segments[0] === "embed") && segments[1]) {
    videoId = segments[1];
  }

  if (videoId) {
    return {
      platform: "youtube",
      linkType: "video",
      normalizedUrl: `https://www.youtube.com/watch?v=${videoId}`,
      originalLink,
      valid: true,
    };
  }

  return {
    platform: "youtube",
    linkType: "unsupported",
    normalizedUrl: null,
    originalLink,
    valid: false,
    reason: "Only YouTube video links are supported (not channels/playlists)",
  };
}

// Anything that isn't an Instagram/Telegram/YouTube link but is still a
// real fetchable http(s) URL — a news article, blog post, file host, etc.
// Checked with a plain HTTP status check (see checkWeblink.js) rather than
// a platform-specific signal.
function detectWeblink(url, originalLink) {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return invalidResult(
      originalLink,
      "unknown",
      `Unsupported URL scheme "${url.protocol}" — only http(s) links can be checked`
    );
  }

  return {
    platform: "weblink",
    linkType: "page",
    normalizedUrl: url.toString(),
    originalLink,
    valid: true,
  };
}

function invalidResult(originalLink, platform, reason) {
  return {
    platform: platform || "unknown",
    linkType: "unsupported",
    normalizedUrl: null,
    originalLink,
    valid: false,
    reason,
  };
}

// Classify a raw string from the sheet into a platform + normalized URL to
// actually request. Returns valid:false with a reason for anything that
// isn't a checkable Instagram/Telegram link.
export function detectPlatform(rawLink) {
  const url = tryParseUrl(rawLink);
  if (!url) {
    return invalidResult(rawLink, "unknown", "Could not parse as a URL");
  }

  const host = stripWww(url.hostname);

  if (INSTAGRAM_HOSTS.has(host)) {
    return detectInstagram(url, rawLink);
  }

  if (TELEGRAM_HOSTS.has(host)) {
    return detectTelegram(url, rawLink);
  }

  if (YOUTUBE_HOSTS.has(host)) {
    return detectYouTube(url, rawLink);
  }

  return detectWeblink(url, rawLink);
}

export { TELEGRAM_HOSTS, INSTAGRAM_HOSTS, YOUTUBE_HOSTS };
