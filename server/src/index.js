// Web2Book API: Google sign-in, per-user credits, and a narrow Context.dev proxy.
import { HttpError, errorResponse, json, preflight, readJson, requireUrl } from "./http.js";
import { authenticate, createSession, verifyGoogleIdToken } from "./auth.js";
import { getUser, rateLimit, reserveCredits, settleCredits, upsertGoogleUser } from "./db.js";
import { articleBody, linksBody, scrape, upstreamError } from "./contextdev.js";

const publicUser = (u) => ({ email: u.email, name: u.name, credits: u.credits, used: u.used });

async function signIn(env, claims) {
  const user = await upsertGoogleUser(env, { sub: claims.sub, email: claims.email, name: claims.name });
  return json({ token: await createSession(env, user), user: publicUser(user) });
}

/** Rejects any field the endpoint doesn't support, so the proxy can't be used for other Context.dev features. */
function only(body, allowed) {
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length) throw new HttpError(403, "FORBIDDEN_OPTION", `Unsupported option(s): ${extra.join(", ")}`);
  return body;
}

/** Runs one Context.dev call against the user's credits. */
async function proxied(env, userId, kind, url, body) {
  await rateLimit(env, userId);
  const reserved = 1;
  await reserveCredits(env, userId, reserved);
  let result;
  try {
    result = await scrape(env, body);
  } catch (err) {
    await settleCredits(env, userId, { reserved, charged: 0, kind, url });
    throw err;
  }
  const credits = await settleCredits(env, userId, { reserved, charged: result.charged, kind, url });
  if (result.status < 200 || result.status >= 300) throw upstreamError(result.status, result.body);
  return { data: result.body, credits, charged: result.charged };
}

const routes = {
  "POST /v1/auth/google": async (request, env) => {
    const { idToken, nonce } = await readJson(request);
    return signIn(env, await verifyGoogleIdToken(idToken, { env, nonce }));
  },

  // Local development and automated tests only: sign in as any email without Google.
  "POST /v1/auth/dev": async (request, env) => {
    const host = new URL(request.url).hostname;
    if (env.DEV_LOGIN !== "1" || !["localhost", "127.0.0.1"].includes(host)) throw new HttpError(404, "NOT_FOUND", "Not found");
    const { email } = await readJson(request);
    if (typeof email !== "string" || !/^[^@\s]+@[^@\s]+$/.test(email)) throw new HttpError(400, "BAD_REQUEST", "email required");
    return signIn(env, { sub: `dev:${email}`, email, name: email.split("@")[0] });
  },

  "GET /v1/me": async (request, env) => {
    const uid = await authenticate(request, env);
    return json(publicUser(await getUser(env, uid)));
  },

  "POST /v1/links": async (request, env) => {
    const uid = await authenticate(request, env);
    const { url: raw, expand = false, mainContentOnly = false } = only(await readJson(request), ["url", "expand", "mainContentOnly"]);
    const url = requireUrl(raw);
    const { data, credits, charged } = await proxied(env, uid, "links", url, linksBody(url, { expand, mainContentOnly }));
    const parsed = data?.parsed;
    return json({ links: parsed?.success ? parsed.data?.links ?? [] : [], metadata: data?.metadata ?? {}, credits, charged });
  },

  "POST /v1/article": async (request, env) => {
    const uid = await authenticate(request, env);
    const { url: raw, mainContentOnly = false } = only(await readJson(request), ["url", "mainContentOnly"]);
    const url = requireUrl(raw);
    const { data, credits, charged } = await proxied(env, uid, "article", url, articleBody(url, { mainContentOnly }));
    if (!data?.html?.success || !data.html.data) {
      throw new HttpError(422, data?.html?.error_code || "EMPTY_PAGE", `Could not read ${url}: ${data?.html?.message || "empty page"}`);
    }
    return json({ url: data.url || url, html: data.html.data, metadata: data.metadata ?? {}, credits, charged });
  },

  "GET /v1/health": async () => json({ ok: true }),
};

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return preflight();
    const route = routes[`${request.method} ${new URL(request.url).pathname}`];
    try {
      if (!route) throw new HttpError(404, "NOT_FOUND", "Not found");
      return await route(request, env);
    } catch (err) {
      return errorResponse(err);
    }
  },
};
