// Google sign-in verification and Web2Book session tokens.
import { HttpError } from "./http.js";

const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
const SESSION_TTL_S = 30 * 24 * 3600;
const enc = new TextEncoder();

const b64url = {
  encode(bytes) {
    let s = "";
    for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  decode(str) {
    const s = atob(str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  },
};
const decodeJson = (part) => JSON.parse(new TextDecoder().decode(b64url.decode(part)));

let jwksCache = { url: "", keys: [], expires: 0 };

async function googleKeys(env, force = false) {
  const url = env.GOOGLE_JWKS_URL || "https://www.googleapis.com/oauth2/v3/certs";
  if (!force && jwksCache.url === url && jwksCache.expires > Date.now()) return jwksCache.keys;
  const res = await fetch(url);
  if (!res.ok) throw new HttpError(503, "AUTH_UNAVAILABLE", "Could not reach Google to verify sign-in");
  const { keys } = await res.json();
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") || "")?.[1] || 3600);
  jwksCache = { url, keys, expires: Date.now() + maxAge * 1000 };
  return keys;
}

/** Verifies a Google ID token and returns its claims. */
export async function verifyGoogleIdToken(idToken, { env, nonce }) {
  const bad = (why) => new HttpError(401, "INVALID_GOOGLE_TOKEN", `Google sign-in could not be verified: ${why}`);
  if (typeof idToken !== "string") throw bad("missing token");
  const parts = idToken.split(".");
  if (parts.length !== 3) throw bad("malformed token");
  let header, claims;
  try { header = decodeJson(parts[0]); claims = decodeJson(parts[1]); } catch { throw bad("malformed token"); }
  if (header.alg !== "RS256") throw bad("unexpected algorithm");
  let jwk = (await googleKeys(env)).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await googleKeys(env, true)).find((k) => k.kid === header.kid);
  if (!jwk) throw bad("unknown signing key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url.decode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw bad("bad signature");
  const now = Math.floor(Date.now() / 1000);
  if (!GOOGLE_ISSUERS.has(claims.iss)) throw bad("wrong issuer");
  if (claims.aud !== env.GOOGLE_CLIENT_ID) throw bad("token was issued for another app");
  if (typeof claims.exp !== "number" || claims.exp < now - 60) throw bad("token expired");
  if (!nonce || claims.nonce !== nonce) throw bad("nonce mismatch");
  if (!claims.sub || !claims.email || claims.email_verified !== true) throw bad("email not verified");
  return claims;
}

async function hmacKey(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET must be set (32+ characters)");
  return crypto.subtle.importKey("raw", enc.encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function createSession(env, user) {
  const payload = b64url.encode(enc.encode(JSON.stringify({ uid: user.id, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_S })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env), enc.encode(payload));
  return `${payload}.${b64url.encode(sig)}`;
}

/** Returns the user id for a valid "Authorization: Bearer <session>" header. */
export async function authenticate(request, env) {
  const m = /^Bearer\s+([\w-]+)\.([\w-]+)$/.exec(request.headers.get("Authorization") || "");
  if (!m) throw new HttpError(401, "UNAUTHORIZED", "Sign in to Web2Book first");
  let valid = false;
  try { valid = await crypto.subtle.verify("HMAC", await hmacKey(env), b64url.decode(m[2]), enc.encode(m[1])); } catch { valid = false; }
  if (!valid) throw new HttpError(401, "UNAUTHORIZED", "Session is invalid; sign in again");
  const { uid, exp } = decodeJson(m[1]);
  if (!Number.isInteger(uid) || exp < Date.now() / 1000) throw new HttpError(401, "UNAUTHORIZED", "Session expired; sign in again");
  return uid;
}
