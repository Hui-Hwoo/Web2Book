// Thin client for the Context.dev Scrape API (https://docs.context.dev/scrape/overview).
import { sleep } from "../shared/util.js";

const BASE = "https://api.context.dev/v1";
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export class ContextDevError extends Error {
  constructor(message, { status, code, requestId } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

function describe(body) {
  const m = body?.message;
  if (Array.isArray(m)) return m.map((x) => `${(x.path || []).join(".")}: ${x.message}`).join("; ");
  return m || body?.error_code || "Unknown error";
}

export class ContextDev {
  constructor(apiKey, { retries = 3, timeoutMs = 120_000 } = {}) {
    if (!apiKey) throw new ContextDevError("No Context.dev API key. Add one in the Web2Book settings.", { code: "NO_API_KEY" });
    this.apiKey = apiKey;
    this.retries = retries;
    this.timeoutMs = timeoutMs;
  }

  async scrape(body, { signal } = {}) {
    let attempt = 0;
    for (;;) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error("timeout")), this.timeoutMs);
      const onAbort = () => ctrl.abort(signal.reason);
      signal?.addEventListener("abort", onAbort);
      let res, json;
      try {
        res = await fetch(`${BASE}/web/scrape`, {
          method: "POST",
          headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        json = await res.json().catch(() => null);
      } catch (err) {
        if (signal?.aborted) throw err;
        if (attempt++ < this.retries) { await sleep(1000 * 2 ** attempt); continue; }
        throw new ContextDevError(`Network error calling Context.dev: ${err.message}`, { code: "NETWORK" });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
      if (res.ok) return json;
      const code = json?.error_code;
      if ((RETRYABLE_STATUS.has(res.status) || code === "RATE_LIMITED") && attempt++ < this.retries) {
        const retryAfter = Number(res.headers.get("retry-after"));
        await sleep(retryAfter > 0 ? retryAfter * 1000 : 1500 * 2 ** attempt);
        continue;
      }
      throw new ContextDevError(`Context.dev ${res.status} ${code || ""}: ${describe(json)}`.trim(), {
        status: res.status, code, requestId: json?.request_id,
      });
    }
  }

  /** Cheap request used by the settings page to check a key. */
  async ping() {
    const r = await this.scrape({ url: "https://example.com", formats: { markdown: true } });
    return r?.key_metadata ?? {};
  }

  /**
   * Finds every link on a page. First asks Context.dev to expand collapsed
   * sections ("expand all", "show more") so series indexes reveal all posts;
   * falls back to a plain scrape when browser actions aren't available.
   */
  async listLinks(url, { signal } = {}) {
    const base = { url, formats: { parse: true }, parseParams: { type: "prebuilt", parser: "links" } };
    const expand = [
      { type: "perform", action: 'If there is an "expand all", "show all" or "show more" button, or collapsed sections listing posts, click to expand all of them; otherwise do nothing' },
      { type: "wait", milliseconds: 1500 },
    ];
    const attempts = [
      { ...base, sharedParams: { mainContentOnly: true, actions: expand } },
      { ...base, sharedParams: { mainContentOnly: true } },
      { ...base },
    ];
    let lastError, best = null;
    for (const body of attempts) {
      try {
        const r = await this.scrape(body, { signal });
        const links = r?.parsed?.success ? r.parsed.data?.links ?? [] : [];
        if (!best || links.length > best.links.length) best = { links, metadata: r.metadata ?? {}, expanded: !!body.sharedParams?.actions };
        if (links.length >= 5) break;
      } catch (err) {
        if (signal?.aborted) throw err;
        lastError = err;
        if (err.code === "NO_API_KEY" || err.status === 401 || err.status === 403) throw err;
      }
    }
    if (!best) throw lastError;
    return best;
  }

  /**
   * Rendered HTML of one article plus its page metadata. By default returns
   * the whole page (Context.dev's main-content filter drops inline SVG
   * diagrams), and Web2Book picks the article element itself. Pass
   * `mainContentOnly` for pages without a recognisable article container.
   */
  async getArticle(url, { signal, mainContentOnly = false } = {}) {
    const r = await this.scrape({
      url,
      formats: { html: true },
      sharedParams: { mainContentOnly, includeFrames: false },
    }, { signal });
    if (!r?.html?.success || !r.html.data) {
      throw new ContextDevError(`Could not read ${url}: ${r?.html?.error_code || ""} ${r?.html?.message || "empty page"}`.trim(), { code: r?.html?.error_code });
    }
    return { url: r.url || url, html: r.html.data, metadata: r.metadata ?? {} };
  }
}
