// Google sign-in for Web2Book. Gets a Google ID token with chrome.identity,
// exchanges it with the Web2Book API for a session, and keeps the session in
// chrome.storage.local.
import { CONFIG } from "./config.js";
import { getSettings } from "./settings.js";

export async function getSession() {
  const { session } = await chrome.storage.local.get("session");
  return session || null; // { token, user: { email, name, credits, used, pendingRequest } }
}

export async function saveSession(session) {
  await chrome.storage.local.set({ session });
}

export async function signOut() {
  await chrome.storage.local.remove("session");
}

export async function signIn() {
  const nonce = crypto.randomUUID();
  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  auth.search = new URLSearchParams({
    client_id: CONFIG.googleClientId,
    response_type: "id_token",
    redirect_uri: chrome.identity.getRedirectURL(),
    scope: "openid email profile",
    nonce,
    prompt: "select_account",
  });
  const redirect = await chrome.identity.launchWebAuthFlow({ url: auth.href, interactive: true });
  const params = new URLSearchParams(new URL(redirect).hash.slice(1));
  if (params.get("error")) throw new Error(`Google sign-in failed: ${params.get("error")}`);
  const idToken = params.get("id_token");
  if (!idToken) throw new Error("Google sign-in was cancelled");
  const { apiBase } = await getSettings();
  const res = await fetch(`${apiBase}/v1/auth/google`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken, nonce }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.message || `Sign-in failed (${res.status})`);
  await saveSession(body);
  return body;
}
