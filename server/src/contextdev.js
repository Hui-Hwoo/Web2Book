// The only Context.dev calls the proxy makes. Request bodies are built here,
// so clients can't use the server's key for other (more expensive) features.
import { HttpError } from "./http.js";

const EXPAND_ACTIONS = [
  { type: "perform", action: 'If there is an "expand all", "show all" or "show more" button, or collapsed sections listing posts, click to expand all of them; otherwise do nothing' },
  { type: "wait", milliseconds: 1500 },
];

export function linksBody(url, { expand, mainContentOnly }) {
  const body = { url, formats: { parse: true }, parseParams: { type: "prebuilt", parser: "links" } };
  if (expand || mainContentOnly) body.sharedParams = { mainContentOnly: !!mainContentOnly, ...(expand ? { actions: EXPAND_ACTIONS } : {}) };
  return body;
}

export function articleBody(url, { mainContentOnly }) {
  return { url, formats: { html: true }, sharedParams: { mainContentOnly: !!mainContentOnly, includeFrames: false } };
}

/** Calls Context.dev; returns { status, body, charged }. Never throws for upstream HTTP errors. */
export async function scrape(env, body) {
  if (!env.CONTEXT_DEV_API_KEY) throw new Error("CONTEXT_DEV_API_KEY is not configured");
  const base = env.CONTEXT_DEV_BASE || "https://api.context.dev/v1";
  let res;
  try {
    res = await fetch(`${base}/web/scrape`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.CONTEXT_DEV_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(110_000),
    });
  } catch (err) {
    throw new HttpError(504, "UPSTREAM_TIMEOUT", `Context.dev did not respond: ${err.message}`);
  }
  const json = await res.json().catch(() => null);
  const reported = json?.key_metadata?.credits_consumed;
  // Context.dev reports what it billed; if it doesn't, assume 1 for a success and 0 for a failure.
  const charged = Number.isFinite(reported) ? Math.max(0, Math.round(reported)) : res.ok ? 1 : 0;
  return { status: res.status, body: json, charged };
}

/** Maps a failed upstream call to a client error without leaking upstream details like request ids. */
export function upstreamError(status, body) {
  const code = body?.error_code || "UPSTREAM_ERROR";
  const msg = Array.isArray(body?.message) ? body.message.map((m) => m.message).join("; ") : body?.message || `Context.dev returned ${status}`;
  if (status === 429 || code === "RATE_LIMITED") return new HttpError(503, "UPSTREAM_BUSY", "The reading service is busy; try again shortly");
  if (code === "USAGE_EXCEEDED" || status === 401 || status === 403) return new HttpError(503, "SERVICE_UNAVAILABLE", "Web2Book is temporarily unavailable; please contact us");
  return new HttpError(502, code, `Could not read the page: ${msg}`);
}
