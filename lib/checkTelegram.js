import * as cheerio from "cheerio";
import { config } from "../config.js";
import { timedFetch } from "./httpClient.js";
import { TELEGRAM_HOSTS } from "./detectPlatform.js";

const DEAD_INVITE_PHRASES = [
  "expired",
  "no longer valid",
  "invalid",
  "revoked",
  "doesn't exist",
  "does not exist",
  "not found",
];

function isTelegramHost(hostname) {
  return TELEGRAM_HOSTS.has(hostname.replace(/^www\./i, "").toLowerCase());
}

// Telegram's t.me serves a public HTML preview even to logged-out requests.
// This is the primary source of truth for Telegram status. The official Bot
// API's getChat was tried as a "more authoritative" primary signal, but live
// testing showed it returns ok:true (chat exists) even for a group Telegram
// itself had taken down for copyright infringement: getChat only confirms
// the chat entity persists in Telegram's system, it has no visibility into
// content-moderation takedowns. Since detecting exactly that kind of
// takedown is the point of this tool, getChat must never promote a result to
// "alive" over what this scrape already determined — see checkTelegramLink
// below for the one narrow case it's still used in.
async function checkViaScrape({ normalizedUrl, linkType }) {
  const result = await timedFetch(normalizedUrl, { redirect: "follow" });

  if (!result.ok) {
    return {
      status: "unknown",
      httpStatus: null,
      detail: `Request failed: ${result.error.message}`,
    };
  }

  const { response } = result;
  const finalHost = new URL(response.url).hostname;

  if (!isTelegramHost(finalHost)) {
    return {
      status: "dead",
      httpStatus: response.status,
      detail: `Redirected off Telegram (to ${finalHost}) — username does not exist`,
    };
  }

  const html = await response.text();
  const $ = cheerio.load(html);

  const title = $(".tgme_page_title").first().text().trim();
  const extra = $(".tgme_page_extra").first().text().trim();

  // As of live testing 2026-07-28, Telegram no longer redirects nonexistent
  // usernames/invites off t.me — it serves a 200 "preview" page for anything,
  // but only reachable chats get a `.tgme_page_title` element. Everything
  // else — a nonexistent username, AND a chat Telegram has taken down (e.g.
  // for copyright infringement) — gets the same generic placeholder (og:title
  // "Telegram: Contact @username" or "Join Group Chat") with no
  // `.tgme_page_title`. Confirmed against several real accounts (BotFather,
  // durov, a real channel — all have `.tgme_page_title`) and a real
  // copyright-takedown group (no `.tgme_page_title`, same as a fabricated
  // username). Relying on og:title presence alone (the old check) was broken
  // because it's present on the generic placeholder too.
  if (!title) {
    return {
      status: "dead",
      httpStatus: response.status,
      detail: "Telegram shows no public preview for this chat — it doesn't exist, or has been taken down/restricted",
    };
  }

  if (linkType === "invite") {
    const bodyText = $("body").text().toLowerCase();
    const looksDead = DEAD_INVITE_PHRASES.some((phrase) => bodyText.includes(phrase));
    if (looksDead) {
      return {
        status: "dead",
        httpStatus: response.status,
        detail: "Invite preview page indicates the invite is expired/invalid",
      };
    }
    return {
      status: "alive",
      httpStatus: response.status,
      detail:
        "Invite preview looks valid but Telegram does not confirm join-ability without accepting — treat as best-effort",
    };
  }

  return {
    status: "alive",
    httpStatus: response.status,
    detail: [title, extra].filter(Boolean).join(" — ") || "Channel/user page found",
  };
}

// Round-robins across every configured TELEGRAM_BOT_TOKEN(_N) so fallback
// traffic spreads across bots instead of hammering Telegram's per-bot rate
// limit with just one.
let nextTokenIndex = 0;
function pickBotToken() {
  const tokens = config.telegram.botTokens;
  if (tokens.length === 0) return null;
  const token = tokens[nextTokenIndex % tokens.length];
  nextTokenIndex += 1;
  return token;
}

async function checkViaBotApi(username) {
  const token = pickBotToken();
  if (!token) return { confirmedAlive: false };

  const apiUrl = `https://api.telegram.org/bot${token}/getChat?chat_id=${encodeURIComponent(`@${username}`)}`;
  const result = await timedFetch(apiUrl);
  if (!result.ok) return { confirmedAlive: false };

  let data;
  try {
    data = await result.response.json();
  } catch {
    return { confirmedAlive: false };
  }

  if (data.ok && data.result) {
    const chat = data.result;
    const label = [chat.title, chat.username ? `@${chat.username}` : null].filter(Boolean).join(" ");
    return {
      confirmedAlive: true,
      detail: `Confirmed via Telegram Bot API (${chat.type}${label ? `: ${label}` : ""})`,
    };
  }

  return { confirmedAlive: false };
}

export async function checkTelegramLink({ normalizedUrl, linkType }) {
  const scrapeResult = await checkViaScrape({ normalizedUrl, linkType });

  // The page check is authoritative whenever it reaches a clear verdict —
  // including "dead" for takedowns, which is the case that matters most
  // here. Bot API is consulted ONLY when the page check itself couldn't
  // tell (network error / unparseable response) — never to override a
  // definitive "dead", so a banned channel can't get masked back to "alive"
  // by a bot that has no visibility into why it was banned.
  if (scrapeResult.status !== "unknown") {
    return scrapeResult;
  }

  if (config.telegram.botTokens.length > 0 && linkType === "channel_or_user") {
    const username = new URL(normalizedUrl).pathname.replace(/^\//, "");
    const botResult = await checkViaBotApi(username);
    if (botResult.confirmedAlive) {
      return {
        status: "alive",
        httpStatus: 200,
        detail: `${botResult.detail} (page check was inconclusive)`,
      };
    }
  }

  return scrapeResult;
}
