// Client for the Web2Book API, which reads pages through Context.dev and
// charges the signed-in user's credits.
import { sleep } from "../shared/util.js";
import { getSession, saveSession, signOut } from "../shared/auth.js";
import { getSettings } from "../shared/settings.js";

const RETRYABLE = new Set([408, 500, 502, 503, 504]);

export class ApiError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class Web2BookApi {
  static async create() {
    const session = await getSession();
    if (!session?.token) throw new ApiError("Sign in to use Web2Book.", { status: 401, code: "UNAUTHORIZED" });
    const { apiBase } = await getSettings();
    return new Web2BookApi(apiBase, session.token);
  }

  constructor(base, token, { retries = 3, timeoutMs = 130_000 } = {}) {
    this.base = base;
    this.token = token;
    this.retries = retries;
    this.timeoutMs = timeoutMs;
    this.onCredits = null; // called with the new balance after each charged request
  }

  async request(method, path, body, { signal } = {}) {
    let attempt = 0;
    for (;;) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error("timeout")), this.timeoutMs);
      const onAbort = () => ctrl.abort(signal.reason);
      signal?.addEventListener("abort", onAbort);
      let res, json;
      try {
        res = await fetch(this.base + path, {
          method,
          headers: { Authorization: `Bearer ${this.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: ctrl.signal,
        });
        json = await res.json().catch(() => null);
      } catch (err) {
        if (signal?.aborted) throw err;
        if (attempt++ < this.retries) { await sleep(1000 * 2 ** attempt); continue; }
        throw new ApiError(`Could not reach Web2Book: ${err.message}`, { code: "NETWORK" });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
      if (res.ok) {
        if (typeof json?.credits === "number") await this.#updateCredits(json.credits);
        return json;
      }
      const code = json?.error_code;
      if (res.status === 401) await signOut();
      if ((RETRYABLE.has(res.status) || res.status === 429) && attempt++ < this.retries) {
        await sleep((res.status === 429 ? 15_000 : 1500) * 2 ** (attempt - 1));
        continue;
      }
      throw new ApiError(json?.message || `Web2Book error ${res.status}`, { status: res.status, code });
    }
  }

  async #updateCredits(credits) {
    const session = await getSession();
    if (session?.user) await saveSession({ ...session, user: { ...session.user, credits } });
    this.onCredits?.(credits);
  }

  async me() {
    const user = await this.request("GET", "/v1/me");
    const session = await getSession();
    if (session) await saveSession({ ...session, user });
    return user;
  }

  requestCredits(message) {
    return this.request("POST", "/v1/credit-requests", { message });
  }

  /**
   * Finds every link on a page. First asks for collapsed sections ("expand
   * all", "show more") to be opened so series indexes reveal all posts, then
   * falls back to plainer reads.
   */
  async listLinks(url, { signal } = {}) {
    const attempts = [
      { url, expand: true, mainContentOnly: true },
      { url, mainContentOnly: true },
      { url },
    ];
    let lastError, best = null;
    for (const body of attempts) {
      try {
        const r = await this.request("POST", "/v1/links", body, { signal });
        if (!best || r.links.length > best.links.length) best = { links: r.links, metadata: r.metadata, expanded: !!body.expand };
        if (r.links.length >= 5) break;
      } catch (err) {
        if (signal?.aborted) throw err;
        lastError = err;
        if ([401, 402, 403].includes(err.status)) throw err;
      }
    }
    if (!best) throw lastError;
    return best;
  }

  /**
   * Rendered HTML of one article plus its page metadata. By default the whole
   * page (Context.dev's main-content filter drops inline SVG diagrams);
   * Web2Book picks the article element itself.
   */
  getArticle(url, { signal, mainContentOnly = false } = {}) {
    return this.request("POST", "/v1/article", { url, mainContentOnly }, { signal });
  }
}
