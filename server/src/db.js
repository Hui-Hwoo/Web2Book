// Users, credits, credit requests, and rate limiting on D1.
import { HttpError } from "./http.js";

const USER_COLS = "id, email, name, credits, used, created_at";

export async function upsertGoogleUser(env, { sub, email, name }) {
  const initial = Math.max(0, parseInt(env.INITIAL_CREDITS, 10) || 0);
  // New accounts get the starting credits once; returning users keep their balance.
  await env.DB.prepare(
    `INSERT INTO users (google_sub, email, name, credits) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(google_sub) DO UPDATE SET email = ?2, name = ?3, last_seen = datetime('now')`,
  ).bind(sub, email, name || "", initial).run();
  return env.DB.prepare(`SELECT ${USER_COLS} FROM users WHERE google_sub = ?1`).bind(sub).first();
}

export async function getUser(env, id) {
  const user = await env.DB.prepare(`SELECT ${USER_COLS} FROM users WHERE id = ?1`).bind(id).first();
  if (!user) throw new HttpError(401, "UNAUTHORIZED", "Account not found; sign in again");
  return user;
}

export async function pendingRequest(env, userId) {
  return env.DB.prepare(`SELECT id, created_at FROM credit_requests WHERE user_id = ?1 AND status = 'pending' ORDER BY id DESC LIMIT 1`).bind(userId).first();
}

/** Atomically takes `n` credits; fails without touching the balance if there aren't enough. */
export async function reserveCredits(env, userId, n) {
  const row = await env.DB.prepare(`UPDATE users SET credits = credits - ?2 WHERE id = ?1 AND credits >= ?2 RETURNING credits`).bind(userId, n).first();
  if (!row) throw new HttpError(402, "INSUFFICIENT_CREDITS", "You're out of Web2Book credits. Request more from the Web2Book page.");
  return row.credits;
}

/** Reconciles a reservation with what Context.dev actually charged. */
export async function settleCredits(env, userId, { reserved, charged, kind, url }) {
  const delta = charged - reserved; // > 0 takes more (never below zero), < 0 refunds
  const stmts = [
    env.DB.prepare(`UPDATE users SET credits = MAX(credits - ?2, 0), used = used + ?3 WHERE id = ?1`).bind(userId, delta, charged),
  ];
  if (charged > 0) stmts.push(env.DB.prepare(`INSERT INTO usage_log (user_id, kind, url, credits) VALUES (?1, ?2, ?3, ?4)`).bind(userId, kind, url, charged));
  await env.DB.batch(stmts);
  const row = await env.DB.prepare(`SELECT credits FROM users WHERE id = ?1`).bind(userId).first();
  return row.credits;
}

export async function rateLimit(env, userId) {
  const limit = parseInt(env.RATE_LIMIT_PER_MINUTE, 10) || 120;
  const window = Math.floor(Date.now() / 60_000);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (user_id, window, count) VALUES (?1, ?2, 1)
     ON CONFLICT(user_id, window) DO UPDATE SET count = count + 1 RETURNING count`,
  ).bind(userId, window).first();
  if (row.count === 1) await env.DB.prepare(`DELETE FROM rate_limits WHERE window < ?1`).bind(window - 5).run();
  if (row.count > limit) throw new HttpError(429, "RATE_LIMITED", "Too many requests; wait a minute and try again");
}

export async function createCreditRequest(env, userId, message) {
  if (await pendingRequest(env, userId)) throw new HttpError(409, "REQUEST_PENDING", "You already have a pending request; we'll get back to you soon");
  return env.DB.prepare(`INSERT INTO credit_requests (user_id, message) VALUES (?1, ?2) RETURNING id, created_at`).bind(userId, message).first();
}
