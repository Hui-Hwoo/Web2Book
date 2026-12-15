// Web2Book API: Google sign-in, per-user credits, and a narrow Context.dev proxy.
import { HttpError, errorResponse, json, preflight, readJson, requireUrl } from "./http.js";
import { authenticate, createSession, verifyGoogleIdToken } from "./auth.js";
import { createCreditRequest, getUser, pendingRequest, rateLimit, reserveCredits, settleCredits, upsertGoogleUser } from "./db.js";
import { articleBody, linksBody, scrape, upstreamError } from "./contextdev.js";
import { notifyAdmin } from "./email.js";

const publicUser = (u, pending) => ({ email: u.email, name: u.name, credits: u.credits, used: u.used, pendingRequest: pending ? { since: pending.created_at } : null });

async function signIn(env, claims) {
  const user = await upsertGoogleUser(env, { sub: claims.sub, email: claims.email, name: claims.name });
  return json({ token: await createSession(env, user), user: publicUser(user, await pendingRequest(env, user.id)) });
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
    return json(publicUser(await getUser(env, uid), await pendingRequest(env, uid)));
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

  "POST /v1/credit-requests": async (request, env, ctx) => {
    const uid = await authenticate(request, env);
    await rateLimit(env, uid);
    const { message = "" } = await readJson(request);
    const text = String(message).slice(0, 1000).trim();
    const user = await getUser(env, uid);
    const req = await createCreditRequest(env, uid, text);
    ctx.waitUntil(
      notifyAdmin(env, {
        subject: `Web2Book credit request #${req.id} from ${user.email}`,
        text: `${user.name || user.email} <${user.email}> asked for more Web2Book credits.\n\n` +
          `Balance: ${user.credits} credits (used ${user.used})\nRequest #${req.id} at ${req.created_at} UTC\n\n` +
          `Message:\n${text || "(none)"}\n\nGrant with:\n  cd server && npm run admin -- grant ${user.email} 300 --remote\n`,
      }).catch((err) => console.error("notify failed", err)),
    );
    return json({ id: req.id, createdAt: req.created_at }, 201);
  },

  "GET /v1/health": async () => json({ ok: true }),
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return preflight();
    const route = routes[`${request.method} ${new URL(request.url).pathname}`];
    try {
      if (!route) throw new HttpError(404, "NOT_FOUND", "Not found");
      return await route(request, env, ctx);
    } catch (err) {
      return errorResponse(err);
    }
  },
};
