// Turns the raw links on an index page into an ordered list of article
// candidates, and guesses whether the page itself is a single article.
import { collapse, normalizeUrl, siteKey } from "./util.js";

const NON_ARTICLE_SEGMENTS = new Set([
  "tag", "tags", "category", "categories", "topic", "topics", "author", "authors", "page", "search",
  "login", "signin", "signup", "register", "feed", "rss", "atom", "about", "contact", "privacy", "terms",
  "archive", "archives", "map", "sitemap", "subscribe", "newsletter", "cdn-cgi", "wp-admin", "wp-login.php",
  "index", "home", "faq", "cart", "account", "translations",
]);
const ASSET_EXT = /\.(xml|rss|atom|json|png|jpe?g|gif|webp|svg|ico|pdf|zip|gz|css|js|mp4|mp3|webm|txt)$/i;
const ARTICLE_TYPES = /^(Article|BlogPosting|TechArticle|NewsArticle|ScholarlyArticle|Report|HowTo)$/i;

function segments(url) {
  return new URL(url).pathname.split("/").filter(Boolean);
}

function isLikelyArticleUrl(url, sourceUrl) {
  if (ASSET_EXT.test(new URL(url).pathname)) return false;
  const segs = segments(url);
  if (segs.length === 0) return false;
  if (segs.some((s) => NON_ARTICLE_SEGMENTS.has(s.toLowerCase()))) return false;
  if (/^\d+$/.test(segs[segs.length - 1]) && segs.length >= 2 && /^(page|p)$/i.test(segs[segs.length - 2])) return false;
  // Language switchers like /zh/ or /en/ alone.
  if (segs.length === 1 && /^[a-z]{2}(-[a-z]{2})?$/i.test(segs[0])) return false;
  return url !== sourceUrl;
}

/** The "folder" an article lives in, e.g. /blog or /posts/2024. */
function groupKey(url) {
  const segs = segments(url);
  return "/" + segs.slice(0, -1).join("/");
}

/**
 * @param {{url:string,text:string|null}[]} linkLists ordered lists; earlier lists win on order
 * @returns {{url,text,group,selected}[]}
 */
export function rankCandidates(linkLists, sourceUrl) {
  const source = normalizeUrl(sourceUrl);
  const site = siteKey(sourceUrl);
  const seen = new Map();
  for (const list of linkLists) {
    for (const link of list) {
      const url = normalizeUrl(link.url, sourceUrl);
      if (!url || siteKey(url) !== site) continue;
      if (!isLikelyArticleUrl(url, source)) continue;
      const text = collapse(link.text);
      const prev = seen.get(url);
      if (!prev) seen.set(url, { url, text });
      else if (!prev.text && text) prev.text = text;
    }
  }
  const items = [...seen.values()];
  const counts = new Map();
  for (const it of items) {
    it.group = groupKey(it.url);
    counts.set(it.group, (counts.get(it.group) || 0) + 1);
  }
  let best = null;
  for (const [g, n] of counts) if (!best || n > counts.get(best)) best = g;
  const bestCount = best ? counts.get(best) : 0;
  for (const it of items) {
    it.selected = bestCount >= 2 ? it.group === best : true;
    if (!it.text) it.text = decodeURIComponent(segments(it.url).pop() || it.url).replace(/[-_]+/g, " ");
    if (it.text.length > 160) it.text = it.text.slice(0, 157) + "…";
  }
  return items;
}

/** True when page metadata says the page is one article rather than an index. */
export function looksLikeArticle(metadata = {}) {
  if (/article|blogposting/i.test(metadata.openGraph?.type || "")) return true;
  const types = (metadata.jsonLd || []).flatMap((j) => {
    const nodes = Array.isArray(j?.["@graph"]) ? j["@graph"] : [j];
    return nodes.flatMap((n) => [].concat(n?.["@type"] || []));
  });
  if (types.some((t) => ARTICLE_TYPES.test(String(t)))) return true;
  return Boolean(metadata.publishedTime);
}

/**
 * Injected into the user's tab: opens <details> and returns every link in
 * document order. Runs in the page, so it must be self-contained.
 */
export function collectLinksInPage() {
  document.querySelectorAll("details:not([open])").forEach((d) => d.setAttribute("open", ""));
  return [...document.querySelectorAll("a[href]")].map((a) => ({
    url: a.href,
    text: (a.innerText || a.textContent || a.getAttribute("aria-label") || "").trim(),
  }));
}
