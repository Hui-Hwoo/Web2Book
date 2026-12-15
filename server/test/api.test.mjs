// Integration tests for the Web2Book API. Starts a fake Google JWKS + fake
// Context.dev, runs the Worker locally with wrangler, and exercises it over HTTP.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { generateKeyPairSync, createSign, randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const serverDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLIENT_ID = "test-client.apps.googleusercontent.com";
const INITIAL = 5;
const RATE = 10;
const persist = mkdtempSync(join(tmpdir(), "w2b-d1-"));
const upstreamBodies = [];
let mock, worker, API, MOCK;

// ---- fake Google signing key ----
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "test-kid";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" };
const b64u = (b) => Buffer.from(b).toString("base64url");
function googleToken(claims = {}, { kid = KID, key = privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const payload = b64u(JSON.stringify({
    iss: "https://accounts.google.com", aud: CLIENT_ID, sub: "g-1", email: "alice@example.com", email_verified: true,
    name: "Alice", iat: now, exp: now + 3600, nonce: "n-1", ...claims,
  }));
  const sig = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(key);
  return `${header}.${payload}.${b64u(sig)}`;
}

// ---- helpers ----
async function call(method, path, { token, body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const devLogin = async (email) => (await call("POST", "/v1/auth/dev", { body: { email } })).body.token;
const balance = async (token) => (await call("GET", "/v1/me", { token })).body.credits;
function admin(...args) {
  return execFileSync("node", ["scripts/admin.mjs", ...args], { cwd: serverDir, encoding: "utf8", env: { ...process.env, W2B_PERSIST: persist } });
}

before(async () => {
  mock = createServer(async (req, res) => {
    if (req.url === "/certs") { res.setHeader("Content-Type", "application/json"); return res.end(JSON.stringify({ keys: [jwk] })); }
    let raw = ""; for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    upstreamBodies.push({ auth: req.headers.authorization, body });
    await new Promise((r) => setTimeout(r, 30));
    res.setHeader("Content-Type", "application/json");
    if (body.url.includes("fail")) { res.statusCode = 500; return res.end(JSON.stringify({ error_code: "TARGET_ERROR", message: "boom" })); }
    if (body.formats.parse) return res.end(JSON.stringify({ parsed: { success: true, data: { links: [{ url: "https://e.com/a", text: "A" }] } }, metadata: { title: "Index" }, key_metadata: { credits_consumed: 2 } }));
    return res.end(JSON.stringify({ url: body.url, html: { success: true, data: "<article>hi</article>" }, metadata: { title: "Post" }, key_metadata: { credits_consumed: 1 } }));
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  MOCK = `http://127.0.0.1:${mock.address().port}`;

  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "web2book", "--local", "--persist-to", persist], { cwd: serverDir, stdio: "ignore" });
  const port = 18787 + Math.floor(Math.random() * 1000);
  const vars = {
    GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_JWKS_URL: `${MOCK}/certs`, CONTEXT_DEV_BASE: `${MOCK}/v1`, CONTEXT_DEV_API_KEY: "server-secret-key",
    SESSION_SECRET: "x".repeat(40), INITIAL_CREDITS: String(INITIAL), RATE_LIMIT_PER_MINUTE: String(RATE), DEV_LOGIN: "1",
  };
  worker = spawn("npx", ["wrangler", "dev", "--local", "--port", String(port), "--persist-to", persist, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd: serverDir, stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; worker.stdout.on("data", (d) => (log += d)); worker.stderr.on("data", (d) => (log += d));
  API = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${API}/v1/health`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("worker did not start:\n" + log);
});

after(() => {
  worker?.kill();
  mock?.close();
  rmSync(persist, { recursive: true, force: true });
});

// ---- tests ----

test("Google sign-in creates an account with the starting credits, once", async () => {
  const first = await call("POST", "/v1/auth/google", { body: { idToken: googleToken(), nonce: "n-1" } });
  assert.equal(first.status, 200);
  assert.equal(first.body.user.credits, INITIAL);
  assert.equal(first.body.user.email, "alice@example.com");
  const spend = await call("POST", "/v1/article", { token: first.body.token, body: { url: "https://e.com/p" } });
  assert.equal(spend.status, 200);
  const again = await call("POST", "/v1/auth/google", { body: { idToken: googleToken({ nonce: "n-2" }), nonce: "n-2" } });
  assert.equal(again.body.user.credits, INITIAL - 1, "signing in again must not grant credits again");
});

test("invalid Google tokens are rejected", async () => {
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const cases = {
    "bad signature": [googleToken({}, { key: other }), "n-1"],
    "wrong audience": [googleToken({ aud: "someone-else" }), "n-1"],
    "expired": [googleToken({ exp: Math.floor(Date.now() / 1000) - 3600 }), "n-1"],
    "nonce mismatch": [googleToken(), "different"],
    "unverified email": [googleToken({ email_verified: false }), "n-1"],
    "wrong issuer": [googleToken({ iss: "https://evil.example" }), "n-1"],
    "garbage": ["not.a.jwt", "n-1"],
  };
  for (const [name, [idToken, nonce]] of Object.entries(cases)) {
    const r = await call("POST", "/v1/auth/google", { body: { idToken, nonce } });
    assert.equal(r.status, 401, name);
  }
});

test("requests without a valid session get 401", async () => {
  assert.equal((await call("GET", "/v1/me")).status, 401);
  const token = await devLogin("bob@example.com");
  const tampered = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
  assert.equal((await call("GET", "/v1/me", { token: tampered })).status, 401);
  const [payload, sig] = token.split(".");
  const forged = b64u(JSON.stringify({ uid: 1, exp: 9999999999 })) + "." + sig;
  assert.equal((await call("POST", "/v1/article", { token: forged, body: { url: "https://e.com/x" } })).status, 401);
  assert.ok(payload);
});

test("credits follow what Context.dev actually charged; the key stays on the server", async () => {
  const token = await devLogin("carol@example.com");
  const n = upstreamBodies.length;
  const links = await call("POST", "/v1/links", { token, body: { url: "https://e.com/series", expand: true } });
  assert.equal(links.status, 200);
  assert.equal(links.body.charged, 2);
  assert.equal(links.body.credits, INITIAL - 2);
  assert.deepEqual(links.body.links, [{ url: "https://e.com/a", text: "A" }]);
  const art = await call("POST", "/v1/article", { token, body: { url: "https://e.com/post" } });
  assert.equal(art.body.html, "<article>hi</article>");
  assert.equal(await balance(token), INITIAL - 3);
  assert.equal(upstreamBodies[n].auth, "Bearer server-secret-key");
  assert.ok(!JSON.stringify([links.body, art.body]).includes("server-secret-key"));
});

test("failed upstream calls are refunded", async () => {
  const token = await devLogin("dave@example.com");
  const r = await call("POST", "/v1/article", { token, body: { url: "https://e.com/fail" } });
  assert.equal(r.status, 502);
  assert.equal(await balance(token), INITIAL);
});

test("out of credits: 402 and Context.dev is not called", async () => {
  const token = await devLogin("erin@example.com");
  for (let i = 0; i < INITIAL; i++) assert.equal((await call("POST", "/v1/article", { token, body: { url: `https://e.com/${i}` } })).status, 200);
  const n = upstreamBodies.length;
  const r = await call("POST", "/v1/article", { token, body: { url: "https://e.com/more" } });
  assert.equal(r.status, 402);
  assert.equal(r.body.error_code, "INSUFFICIENT_CREDITS");
  assert.equal(upstreamBodies.length, n);
  assert.equal(await balance(token), 0);
});

test("parallel requests can't overspend", async () => {
  const token = await devLogin("frank@example.com");
  const results = await Promise.all(Array.from({ length: 9 }, (_, i) => call("POST", "/v1/article", { token, body: { url: `https://e.com/par${i}` } })));
  const ok = results.filter((r) => r.status === 200).length;
  assert.equal(ok, INITIAL);
  assert.ok(results.every((r) => r.status === 200 || r.status === 402));
  assert.equal(await balance(token), 0);
});

test("only the supported options reach Context.dev", async () => {
  const token = await devLogin("gina@example.com");
  const bad = await call("POST", "/v1/article", { token, body: { url: "https://e.com/p", formats: { screenshot: true } } });
  assert.equal(bad.status, 403);
  assert.equal(bad.body.error_code, "FORBIDDEN_OPTION");
  assert.equal((await call("POST", "/v1/scrape", { token, body: { url: "https://e.com" } })).status, 404);
  assert.equal((await call("POST", "/v1/article", { token, body: { url: "file:///etc/passwd" } })).status, 400);
  const n = upstreamBodies.length;
  await call("POST", "/v1/article", { token, body: { url: "https://e.com/p", mainContentOnly: true } });
  assert.deepEqual(upstreamBodies[n].body, { url: "https://e.com/p", formats: { html: true }, sharedParams: { mainContentOnly: true, includeFrames: false } });
  assert.equal(await balance(token), INITIAL - 1, "the rejected request must not cost credits");
});

test("per-user rate limit", async () => {
  const token = await devLogin("hank@example.com");
  admin("grant", "hank@example.com", "100");
  const results = await Promise.all(Array.from({ length: RATE * 2 + 5 }, (_, i) => call("POST", "/v1/article", { token, body: { url: `https://e.com/r${i}` } })));
  assert.ok(results.some((r) => r.status === 429), "some requests should be rate limited");
});

test("credit requests: one pending at a time, admin can list and grant", async () => {
  const token = await devLogin("ivy@example.com");
  const r1 = await call("POST", "/v1/credit-requests", { token, body: { message: "Building a book for my class" } });
  assert.equal(r1.status, 201);
  assert.equal((await call("POST", "/v1/credit-requests", { token, body: { message: "again" } })).status, 409);
  assert.ok((await call("GET", "/v1/me", { token })).body.pendingRequest);
  assert.match(admin("requests"), /ivy@example\.com[\s\S]*Building a book for my class/);
  assert.match(admin("grant", "ivy@example.com", "300"), /balance is now 305/);
  const me = (await call("GET", "/v1/me", { token })).body;
  assert.equal(me.credits, INITIAL + 300);
  assert.equal(me.pendingRequest, null);
  assert.doesNotMatch(admin("requests"), /ivy@example\.com/);
});

test("admin input is validated", () => {
  assert.throws(() => admin("grant", "x' OR 1=1 --", "5"));
  assert.throws(() => admin("grant", "ivy@example.com", "-5"));
});
