import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import { config } from "../config.js";

let cachedKey = null;

// Two ways to supply the service account: paste the whole downloaded JSON
// key as one env var (GOOGLE_SERVICE_ACCOUNT_KEY — the only option that
// works on Vercel, which has no writable place to keep an uploaded file and
// must never have a secret file committed to the repo), or point at a local
// file for convenience during local dev (GOOGLE_SERVICE_ACCOUNT_KEY_FILE,
// gitignored). The JSON-string form needs no newline escaping gymnastics:
// the private_key field is already \n-escaped inside valid JSON, so pasting
// the file's raw content as the env var value works as-is.
function loadServiceAccountKey() {
  if (cachedKey) return cachedKey;

  const { serviceAccountKeyJson, serviceAccountKeyFile } = config.google;
  let raw;
  if (serviceAccountKeyJson) {
    raw = serviceAccountKeyJson;
  } else if (serviceAccountKeyFile) {
    raw = readFileSync(serviceAccountKeyFile, "utf8");
  } else {
    throw new Error(
      "No Google service account configured — set GOOGLE_SERVICE_ACCOUNT_KEY (paste the whole key JSON) or GOOGLE_SERVICE_ACCOUNT_KEY_FILE (local dev only)"
    );
  }

  let key;
  try {
    key = JSON.parse(raw);
  } catch {
    throw new Error("Google service account credentials are not valid JSON");
  }
  if (!key.client_email || !key.private_key) {
    throw new Error("Service account credentials are missing client_email/private_key");
  }
  cachedKey = key;
  return cachedKey;
}

function base64url(buffer) {
  return buffer.toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

// Signs a Google service account JWT (RS256) by hand with node:crypto rather
// than pulling in google-auth-library/googleapis — this app only needs the
// JWT-bearer token exchange, and native fetch + crypto covers that in a
// dozen lines with no extra dependency.
function signAssertion(clientEmail, privateKey, scope) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: clientEmail,
    scope,
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  };
  const signingInput = `${base64url(Buffer.from(JSON.stringify(header)))}.${base64url(Buffer.from(JSON.stringify(claims)))}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(signingInput), privateKey);
  return `${signingInput}.${base64url(signature)}`;
}

let cachedToken = null; // { accessToken, expiresAt }

// Exchanges the signed JWT for a short-lived OAuth access token. Tokens are
// cached in memory and refreshed a minute before expiry, so a batch run only
// pays the token-exchange cost once regardless of how many sheet writes it does.
export async function getAccessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) {
    return cachedToken.accessToken;
  }

  const key = loadServiceAccountKey();
  const assertion = signAssertion(key.client_email, key.private_key, "https://www.googleapis.com/auth/spreadsheets");

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Google token exchange failed (${res.status}): ${body.slice(0, 300)}`);
  }

  const data = await res.json();
  cachedToken = { accessToken: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  return cachedToken.accessToken;
}
