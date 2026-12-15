// Web2Book admin commands. Runs SQL through wrangler against the D1 database.
//
//   npm run admin -- users                     list accounts
//   npm run admin -- requests [all]            list pending (or all) credit requests
//   npm run admin -- grant <email> <credits>   add credits, resolve their pending request
//   npm run admin -- set <email> <credits>     set a balance exactly (0 allowed)
//   npm run admin -- reject <requestId>        close a request without granting
//   npm run admin -- usage <email>             recent usage for one account
//
// Add --remote to act on the deployed database (default is the local dev database).
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const remote = args.includes("--remote");
const [cmd, ...rest] = args.filter((a) => !a.startsWith("--"));

const sqlString = (s) => `'${String(s).replace(/'/g, "''")}'`;
function email(v) {
  if (!/^[^@\s'";]+@[^@\s'";]+$/.test(v || "")) die(`Not an email address: ${v}`);
  return sqlString(v.toLowerCase());
}
function int(v, name) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 1_000_000) die(`${name} must be a positive integer`);
  return n;
}
function die(msg) { console.error(msg); process.exit(1); }

function sql(command) {
  const where = remote ? ["--remote"] : ["--local", ...(process.env.W2B_PERSIST ? ["--persist-to", process.env.W2B_PERSIST] : [])];
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "web2book", ...where, "--json", "--command", command], {
    cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
  });
  return JSON.parse(out).flatMap((r) => r.results || []);
}

switch (cmd) {
  case "users":
    console.table(sql("SELECT id, email, name, credits, used, created_at, last_seen FROM users ORDER BY id"));
    break;
  case "requests":
    console.table(sql(`SELECT r.id, u.email, u.credits AS balance, r.status, r.granted, r.message, r.created_at
      FROM credit_requests r JOIN users u ON u.id = r.user_id
      ${rest[0] === "all" ? "" : "WHERE r.status = 'pending'"} ORDER BY r.id`));
    break;
  case "grant": {
    const e = email(rest[0]);
    const n = int(rest[1], "credits");
    const rows = sql(`UPDATE users SET credits = credits + ${n} WHERE lower(email) = ${e} RETURNING email, credits`);
    if (!rows.length) die(`No account with email ${rest[0]} (they need to sign in once first)`);
    sql(`UPDATE credit_requests SET status = 'granted', granted = ${n}, resolved_at = datetime('now')
      WHERE status = 'pending' AND user_id IN (SELECT id FROM users WHERE lower(email) = ${e})`);
    console.log(`Granted ${n} credits to ${rows[0].email}; balance is now ${rows[0].credits}.`);
    break;
  }
  case "set": {
    const e = email(rest[0]);
    const n = rest[1] === "0" ? 0 : int(rest[1], "credits");
    const rows = sql(`UPDATE users SET credits = ${n} WHERE lower(email) = ${e} RETURNING email, credits`);
    if (!rows.length) die(`No account with email ${rest[0]}`);
    console.log(`${rows[0].email} now has ${rows[0].credits} credits.`);
    break;
  }
  case "reject": {
    const id = int(rest[0], "requestId");
    const rows = sql(`UPDATE credit_requests SET status = 'rejected', resolved_at = datetime('now') WHERE id = ${id} AND status = 'pending' RETURNING id`);
    console.log(rows.length ? `Rejected request #${id}.` : `No pending request #${id}.`);
    break;
  }
  case "usage":
    console.table(sql(`SELECT l.created_at, l.kind, l.credits, l.url FROM usage_log l JOIN users u ON u.id = l.user_id
      WHERE lower(u.email) = ${email(rest[0])} ORDER BY l.id DESC LIMIT 50`));
    break;
  default:
    console.log("Usage: npm run admin -- users | requests [all] | grant <email> <credits> | set <email> <credits> | reject <id> | usage <email>   [--remote]");
    process.exit(cmd ? 1 : 0);
}
