// Web2Book admin commands. Runs SQL through wrangler against the D1 database.
//
//   npm run admin -- users                     list accounts
//   npm run admin -- grant <email> <credits>   add credits (after a user emails you)
//   npm run admin -- set <email> <credits>     set a balance exactly (0 allowed)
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
  case "grant": {
    const e = email(rest[0]);
    const n = int(rest[1], "credits");
    const rows = sql(`UPDATE users SET credits = credits + ${n} WHERE lower(email) = ${e} RETURNING email, credits`);
    if (!rows.length) die(`No account with email ${rest[0]} (they need to sign in once first)`);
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
  case "usage":
    console.table(sql(`SELECT l.created_at, l.kind, l.credits, l.url FROM usage_log l JOIN users u ON u.id = l.user_id
      WHERE lower(u.email) = ${email(rest[0])} ORDER BY l.id DESC LIMIT 50`));
    break;
  default:
    console.log("Usage: npm run admin -- users | grant <email> <credits> | set <email> <credits> | usage <email>   [--remote]");
    process.exit(cmd ? 1 : 0);
}
