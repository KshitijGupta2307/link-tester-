import { config } from "../config.js";
import { timedFetch } from "./httpClient.js";

function extractVideoId(normalizedUrl) {
  return new URL(normalizedUrl).searchParams.get("v");
}

// Official YouTube Data API v3: authoritative status per video (public,
// unlisted, or absent entirely for deleted/private-to-others), and immune to
// oEmbed's occasional undocumented behavior changes. A keyed request only
// ever returns items the key can see — a video owned by someone else that's
// private (or deleted) simply isn't in `items`, same as a bad ID, so those
// two cases stay indistinguishable without OAuth as the video's owner.
async function checkViaDataApi(normalizedUrl) {
  const videoId = extractVideoId(normalizedUrl);
  if (!videoId) {
    return { status: "unknown", httpStatus: null, detail: "Could not extract a video ID from the URL" };
  }

  const apiUrl = `https://www.googleapis.com/youtube/v3/videos?part=status,snippet&id=${encodeURIComponent(videoId)}&key=${config.youtube.apiKey}`;
  const result = await timedFetch(apiUrl);

  if (!result.ok) {
    return { status: "unknown", httpStatus: null, detail: `Request failed: ${result.error.message}` };
  }

  const { response } = result;

  if (response.status === 403 || response.status === 400) {
    const body = await response.text().catch(() => "");
    return {
      status: "unknown",
      httpStatus: response.status,
      detail: `YouTube Data API rejected the request — check YOUTUBE_API_KEY/quota (${body.slice(0, 200)})`,
    };
  }

  if (!response.ok) {
    return { status: "unknown", httpStatus: response.status, detail: `Unexpected YouTube API status ${response.status}` };
  }

  const data = await response.json();
  const item = data.items?.[0];

  if (!item) {
    return {
      status: "dead",
      httpStatus: 200,
      detail: "Video not found via YouTube Data API — removed, made private, or invalid ID",
    };
  }

  const privacy = item.status?.privacyStatus;
  const uploadStatus = item.status?.uploadStatus;

  if (uploadStatus && uploadStatus !== "processed") {
    return { status: "dead", httpStatus: 200, detail: `Video upload status is "${uploadStatus}"` };
  }

  if (privacy === "public" || privacy === "unlisted") {
    return {
      status: "alive",
      httpStatus: 200,
      detail: [item.snippet?.title, privacy === "unlisted" ? "(unlisted)" : null].filter(Boolean).join(" "),
    };
  }

  return { status: "dead", httpStatus: 200, detail: `Video privacy status is "${privacy}"` };
}

// Fallback when no API key is configured: oEmbed is official and sanctioned,
// just less precise (can't distinguish private from deleted, no metadata
// beyond title/author). Confirmed live: 200+JSON for available videos,
// 400 for missing/private/removed ones.
async function checkViaOembed(normalizedUrl) {
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(normalizedUrl)}&format=json`;
  const result = await timedFetch(oembedUrl);

  if (!result.ok) {
    return { status: "unknown", httpStatus: null, detail: `Request failed: ${result.error.message}` };
  }

  const { response } = result;

  if (response.status === 200) {
    let data;
    try {
      data = await response.json();
    } catch {
      return { status: "unknown", httpStatus: 200, detail: "oEmbed returned 200 but response wasn't valid JSON" };
    }
    return {
      status: "alive",
      httpStatus: 200,
      detail: [data.title, data.author_name].filter(Boolean).join(" — ") || "Video found",
    };
  }

  if ([400, 401, 403, 404].includes(response.status)) {
    return {
      status: "dead",
      httpStatus: response.status,
      detail: `Video unavailable (oEmbed returned ${response.status}) — removed, private, or invalid ID`,
    };
  }

  return { status: "unknown", httpStatus: response.status, detail: `Unexpected oEmbed status ${response.status}` };
}

export async function checkYouTubeLink({ normalizedUrl }) {
  if (config.youtube.apiKey) {
    return checkViaDataApi(normalizedUrl);
  }
  return checkViaOembed(normalizedUrl);
}
