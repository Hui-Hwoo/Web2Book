export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs `worker` over `items` with at most `limit` in flight; keeps result order. */
export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

/** Canonical form used to compare URLs: no hash, no tracking params, no trailing slash. */
export function normalizeUrl(href, base) {
  let u;
  try { u = new URL(href, base); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$)/.test(k)) u.searchParams.delete(k);
  u.hostname = u.hostname.toLowerCase();
  let s = u.href;
  if (u.pathname !== "/" && s.endsWith("/") && !u.search) s = s.slice(0, -1);
  return s;
}

export function siteKey(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

export function slugify(text, fallback = "book") {
  const s = String(text || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  if (s.length <= 80) return s || fallback;
  const cut = s.slice(0, 81);
  return cut.slice(0, cut.lastIndexOf("-") > 40 ? cut.lastIndexOf("-") : 80);
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function collapse(s) {
  return String(s ?? "").replace(/\s+/g, " ").trim();
}

/** "Post title | Site" -> "Post title" when the suffix is the site name. */
export function cleanTitle(title, siteName) {
  let t = collapse(title);
  if (!t) return t;
  const parts = t.split(/\s+[|·–—-]\s+/);
  if (parts.length > 1) {
    const last = parts[parts.length - 1].toLowerCase();
    const site = (siteName || "").toLowerCase();
    if ((site && (last === site || last.includes(site) || site.includes(last))) || /\bblog$|\.(com|io|dev|org|net|me)$/i.test(last)) {
      t = parts.slice(0, -1).join(" - ");
    }
  }
  return t;
}

export function formatDate(value) {
  if (!value) return "";
  // Keep the date as the author wrote it; converting to UTC can shift it by a day.
  const m = String(value).match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const d = new Date(value);
  return isNaN(d) ? String(value) : d.toISOString().slice(0, 10);
}
