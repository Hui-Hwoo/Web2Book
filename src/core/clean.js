// Reduces a scraped page to clean, book-ready article HTML:
// picks the article root, normalises math/code/images/links, and strips
// page chrome and interactive widgets.
import { collapse, normalizeUrl } from "../shared/util.js";

const MATHML_NS = "http://www.w3.org/1998/Math/MathML";
const SVG_NS = "http://www.w3.org/2000/svg";

const REMOVE_SELECTORS = [
  "script", "style", "noscript", "template", "link", "meta", "base", "button", "input", "select", "textarea",
  "form", "label", "nav", "aside", "footer", "dialog", "object", "embed", "canvas", "audio", "map",
  "[hidden]", "[aria-hidden='true']:not(svg)", "[role='navigation']", "[role='button']", "[role='toolbar']",
  "[role='search']", "[role='dialog']",
  ".toc", "#toc", ".table-of-contents", "#TableOfContents", ".post-toc",
  ".print-hidden", ".no-print", ".noprint", ".d-print-none", ".sr-only", ".visually-hidden", ".screen-reader-text",
  "a.anchor", "a.heading-anchor", "a.header-anchor", "a.hash-link", ".anchor-link", ".headerlink",
  ".copy-code", ".copy-button", ".code-copy", ".post-nav", ".paginav", ".pagination", ".share", ".share-buttons",
  ".social-share", ".comments", "#comments", ".related", ".related-posts", ".newsletter", ".subscribe",
  ".breadcrumbs", ".breadcrumb", ".post-tags", ".tags", ".edit-post", ".edit-link", ".i18n_list",
];

const KEEP_ATTRS = new Set([
  "href", "src", "alt", "title", "id", "colspan", "rowspan", "lang", "dir", "start", "reversed", "type",
  "datetime", "scope", "headers", "cite", "width", "height",
]);
const XML_NAME = /^[A-Za-z_][A-Za-z0-9._:-]*$/;
const KEEP_EMPTY = "img,svg,math,hr,br,pre,table,iframe,video,td,th,tr,figure,picture,source";

/**
 * @param {string} html raw HTML from Context.dev
 * @param {object} opts
 * @param {string} opts.pageUrl final URL of the page
 * @param {string} opts.chapterId e.g. "ch-3"; prefixes element ids
 * @param {string} [opts.title] chapter title, used to drop the duplicated <h1>
 * @param {Map<string,string>} [opts.chapterUrls] normalised url -> chapter id, for in-book links
 */
export function cleanArticle(html, { pageUrl, chapterId, title = "", chapterUrls = new Map() }) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const abs = (u) => { try { return new URL(u, pageUrl).href; } catch { return null; } };

  convertMath(doc);
  removeComments(doc.body);

  const { root, kind: rootKind } = pickRoot(doc);
  dropTitleBlock(root, title);

  root.querySelectorAll(REMOVE_SELECTORS.join(",")).forEach((el) => el.remove());
  removeIconSvgs(root);
  replaceEmbeds(root, doc, abs);
  unfoldDetails(root, doc);
  normaliseCode(root, doc);
  normaliseFigures(root, doc);
  const images = normaliseImages(root, doc, abs);
  rewriteLinks(root, { abs, chapterId, chapterUrls });
  prefixIds(root, chapterId);
  repairMathArity(root, doc);
  root.querySelectorAll("h1").forEach((h) => renameElement(h, "h2", doc));
  sanitiseAttributes(root);
  unwrapSpans(root);
  removeEmpty(root);

  const text = collapse(root.textContent);
  return {
    html: root.innerHTML.trim(),
    images,
    hasMath: !!root.getElementsByTagNameNS(MATHML_NS, "math").length,
    hasSvg: !!root.getElementsByTagNameNS(SVG_NS, "svg").length,
    textLength: text.length,
    rootKind,
    firstHeading: collapse(doc.querySelector("h1")?.textContent || ""),
  };
}

function pickRoot(doc) {
  const score = (el) => collapse(el.textContent).length;
  const articles = [...doc.querySelectorAll("article")].filter((a) => score(a) > 300);
  if (articles.length) return { root: articles.reduce((a, b) => (score(b) > score(a) ? b : a)), kind: "article" };
  for (const sel of ["[itemprop='articleBody']", ".post-content", ".entry-content", ".article-content", ".post-body", ".markdown-body", "main", "[role='main']", "#content"]) {
    const el = doc.querySelector(sel);
    if (el && score(el) > 300) return { root: el, kind: "container" };
  }
  return { root: doc.body, kind: "body" };
}

/** Remove the page's own title block (we render our own chapter heading). */
function dropTitleBlock(root, title) {
  const h1 = root.querySelector("h1");
  if (!h1) return;
  const header = h1.closest("header");
  if (header && root.contains(header) && header !== root && collapse(header.textContent).length < 600) {
    header.remove();
    return;
  }
  const t = collapse(h1.textContent).toLowerCase();
  if (!title || t === collapse(title).toLowerCase() || collapse(title).toLowerCase().startsWith(t)) h1.remove();
}

function convertMath(doc) {
  // KaTeX: .katex contains .katex-mathml (MathML + TeX annotation) and .katex-html (visual).
  doc.querySelectorAll(".katex-display, .katex").forEach((el) => {
    if (!el.isConnected) return;
    const math = el.querySelector(".katex-mathml math, math");
    if (!math) return;
    const display = el.classList.contains("katex-display") || !!el.closest(".katex-display");
    const clone = math.cloneNode(true);
    if (display) clone.setAttribute("display", "block");
    el.replaceWith(clone);
  });
  // MathJax 3: <mjx-container> with <mjx-assistive-mml><math>.
  doc.querySelectorAll("mjx-container").forEach((el) => {
    const math = el.querySelector("mjx-assistive-mml math, math");
    if (!math) return;
    const clone = math.cloneNode(true);
    if (el.getAttribute("display") === "true" || el.getAttribute("display") === "block") clone.setAttribute("display", "block");
    el.replaceWith(clone);
  });
  // MathJax 2: keep the TeX source.
  doc.querySelectorAll(".MathJax_Preview, .MathJax, .MathJax_Display, .MathJax_SVG, .MathJax_CHTML").forEach((el) => el.remove());
  doc.querySelectorAll('script[type^="math/tex"]').forEach((s) => {
    const display = /mode=display/.test(s.type);
    const code = doc.createElement("code");
    code.className = "w2b-tex";
    code.textContent = display ? `$$${s.textContent}$$` : `$${s.textContent}$`;
    s.replaceWith(code);
  });
  // Drop presentational/semantic noise inside MathML that some renderers add.
  doc.querySelectorAll("math [data-mjx-texclass]").forEach((el) => el.removeAttribute("data-mjx-texclass"));
}

function removeComments(node) {
  const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_COMMENT);
  const list = [];
  while (walker.nextNode()) list.push(walker.currentNode);
  list.forEach((c) => c.remove());
}

function removeIconSvgs(root) {
  root.querySelectorAll("svg").forEach((svg) => {
    const w = parseFloat(svg.getAttribute("width")), h = parseFloat(svg.getAttribute("height"));
    const cls = svg.getAttribute("class") || "";
    const small = (w && w <= 32) || (h && h <= 32);
    const vb = (svg.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
    const tinyViewBox = !w && !h && vb.length === 4 && vb[2] <= 32 && vb[3] <= 32;
    if (small || tinyViewBox || /icon|lucide|feather|octicon/i.test(cls) || svg.closest("a") && !svg.closest("figure")) svg.remove();
  });
}

function replaceEmbeds(root, doc, abs) {
  root.querySelectorAll("iframe, video").forEach((el) => {
    const src = abs(el.getAttribute("data-frame-url") || el.getAttribute("src") || el.querySelector("source")?.getAttribute("src") || "");
    const label = el.getAttribute("title") || "";
    const kind = el.localName === "video" ? "Video" : "Interactive content";
    const p = doc.createElement("p");
    p.className = "w2b-embed";
    p.append(`${kind}${label ? `: ${label}` : ""} — `);
    if (src) {
      const a = doc.createElement("a");
      a.href = src;
      a.textContent = "Open in browser";
      p.append(a);
    }
    el.replaceWith(p);
  });
}

function unfoldDetails(root, doc) {
  root.querySelectorAll("details").forEach((d) => {
    const div = doc.createElement("div");
    div.className = "w2b-details";
    for (const child of [...d.childNodes]) {
      if (child.nodeType === 1 && child.localName === "summary") {
        const p = doc.createElement("p");
        const strong = doc.createElement("strong");
        strong.append(...child.childNodes);
        p.append(strong);
        div.append(p);
      } else div.append(child);
    }
    d.replaceWith(div);
  });
}

function detectLanguage(...els) {
  for (const el of els) {
    if (!el) continue;
    const lang = el.getAttribute("data-lang") || el.getAttribute("data-language");
    if (lang) return lang.toLowerCase();
    const m = (el.getAttribute("class") || "").match(/(?:^|\s)(?:language|lang|highlight-source|highlight)-([\w+#-]+)/);
    if (m && m[1] !== "plaintext" && m[1] !== "text") return m[1].toLowerCase();
  }
  return "";
}

function normaliseCode(root, doc) {
  // Hugo/Chroma and similar render line numbers in a side table: keep the code cell only.
  root.querySelectorAll("table.lntable, table.highlighttable, .highlight table").forEach((table) => {
    const pres = table.querySelectorAll("pre");
    const code = pres[pres.length - 1];
    if (code) table.replaceWith(code);
  });
  root.querySelectorAll("pre").forEach((pre) => {
    if (pre.closest("math")) return;
    const code = pre.querySelector("code");
    const container = pre.closest(".highlight, .code-block, figure, [data-rehype-pretty-code-figure]");
    const lang = detectLanguage(code, pre, pre.parentElement, container);
    // Remove line-number gutters rendered as spans.
    pre.querySelectorAll(".ln, .lnt, .line-number, .linenumber, [data-line-number]").forEach((n) => n.remove());
    let text;
    const lines = pre.querySelectorAll(":scope code > .line, :scope > .line, [data-line]");
    if (lines.length > 1 && !/\n/.test(pre.textContent.trim())) text = [...lines].map((l) => l.textContent).join("\n");
    else text = pre.textContent;
    text = text.replace(/ /g, " ").replace(/^\n+|\s+$/g, "");
    const newPre = doc.createElement("pre");
    const newCode = doc.createElement("code");
    if (lang) newCode.setAttribute("data-w2b-lang", lang);
    newCode.textContent = text;
    newPre.append(newCode);
    pre.replaceWith(newPre);
  });
  // Code-block captions like "copy" left behind by removed buttons.
  root.querySelectorAll("div, span").forEach((el) => {
    if (!el.children.length && /^(copy|copied!?|copy code)$/i.test(collapse(el.textContent))) el.remove();
  });
}

/** <figcaption> must be the first or last child of a <figure>; anything else becomes a caption paragraph. */
function normaliseFigures(root, doc) {
  root.querySelectorAll("figcaption").forEach((cap) => {
    const fig = cap.parentElement;
    if (fig?.localName === "figure") {
      const caps = fig.querySelectorAll(":scope > figcaption");
      if (caps.length === 1) { fig.append(cap); return; }
    }
    const p = doc.createElement("p");
    p.className = "w2b-caption";
    p.append(...cap.childNodes);
    cap.replaceWith(p);
  });
}

function bestFromSrcset(srcset) {
  let best = null, bestW = -1;
  for (const part of srcset.split(/,\s+(?=\S)/)) {
    const [url, size = "1x"] = part.trim().split(/\s+/);
    const w = parseFloat(size) * (size.endsWith("x") ? 1000 : 1);
    if (url && w > bestW) { best = url; bestW = w; }
  }
  return best;
}

function normaliseImages(root, doc, abs) {
  root.querySelectorAll("picture").forEach((pic) => {
    const img = pic.querySelector("img");
    if (img) {
      if (!img.getAttribute("srcset")) {
        const source = pic.querySelector("source[srcset]");
        if (source) img.setAttribute("data-w2b-srcset", source.getAttribute("srcset"));
      }
      pic.replaceWith(img);
    } else pic.remove();
  });
  const images = [];
  root.querySelectorAll("img").forEach((img) => {
    const lazy = img.getAttribute("data-src") || img.getAttribute("data-original") || img.getAttribute("data-lazy-src");
    const srcset = img.getAttribute("srcset") || img.getAttribute("data-srcset") || img.getAttribute("data-w2b-srcset");
    let src = img.getAttribute("src") || "";
    if (lazy) src = lazy;
    else if ((!src || src.startsWith("data:image/gif") || src.startsWith("data:image/svg")) && srcset) src = bestFromSrcset(srcset);
    else if (srcset && /\/_next\/image|\/cdn-cgi\/image/.test(src)) src = bestFromSrcset(srcset) || src;
    if (!src || (src.startsWith("data:") && src.length < 200)) { img.remove(); return; }
    let url = src.startsWith("data:") ? src : abs(src);
    if (!url) { img.remove(); return; }
    if (!url.startsWith("data:")) { const u = new URL(url); u.hash = ""; url = u.href; }
    const alt = img.getAttribute("alt") || "";
    for (const a of [...img.attributes]) img.removeAttribute(a.name);
    img.setAttribute("src", url);
    img.setAttribute("alt", alt);
    images.push(url);
    // An <a> wrapping only the image and pointing at the image file is redundant.
    const a = img.parentElement;
    if (a?.localName === "a" && a.children.length === 1 && !collapse(a.textContent) && /\.(png|jpe?g|gif|webp|svg|avif)(\?|#|$)/i.test(a.getAttribute("href") || "")) a.replaceWith(img);
  });
  return [...new Set(images)];
}

function rewriteLinks(root, { abs, chapterId, chapterUrls }) {
  root.querySelectorAll("a").forEach((a) => {
    const href = a.getAttribute("href");
    if (!href || /^(javascript|data):/i.test(href)) { a.removeAttribute("href"); return; }
    if (href.startsWith("#")) {
      a.setAttribute("href", href.length > 1 ? `#${chapterId}-${decodeURIComponent(href.slice(1))}` : `#${chapterId}`);
      return;
    }
    const full = abs(href);
    if (!full) { a.removeAttribute("href"); return; }
    const target = chapterUrls.get(normalizeUrl(full));
    if (target) {
      const hash = new URL(full).hash.slice(1);
      a.setAttribute("href", hash ? `#${target}-${decodeURIComponent(hash)}` : `#${target}`);
    } else a.setAttribute("href", full);
  });
}

function prefixIds(root, chapterId) {
  const ids = new Set();
  root.querySelectorAll("[id]").forEach((el) => {
    ids.add(el.getAttribute("id"));
    el.setAttribute("id", `${chapterId}-${el.getAttribute("id")}`);
  });
  // SVG refers to its own gradients, patterns, markers and clip paths by id.
  const fix = (v) => v.replace(/url\(\s*(['"]?)#([^)'"]+)\1\s*\)/g, (all, q, id) => (ids.has(id) ? `url(${q}#${chapterId}-${id}${q})` : all));
  root.querySelectorAll("svg, svg *").forEach((el) => {
    for (const attr of [...el.attributes]) {
      if (attr.value.includes("url(")) el.setAttribute(attr.name, fix(attr.value));
      else if ((attr.name === "href" || attr.name === "xlink:href") && el.localName !== "a" && attr.value.startsWith("#") && ids.has(attr.value.slice(1))) {
        el.setAttributeNS(attr.namespaceURI, attr.name, `#${chapterId}-${attr.value.slice(1)}`);
      }
    }
    if (el.localName === "style") el.textContent = fix(el.textContent);
  });
}

/** Repairs MathML elements with the wrong number of children (KaTeX emits some), which strict readers reject. */
const MATH_ARITY = { msub: 2, msup: 2, mfrac: 2, mroot: 2, munder: 2, mover: 2, msubsup: 3, munderover: 3 };
function repairMathArity(root, doc) {
  for (const [name, n] of Object.entries(MATH_ARITY)) {
    for (const el of [...root.getElementsByTagNameNS(MATHML_NS, name)].reverse()) {
      const kids = [...el.children];
      if (kids.length > n) {
        const row = doc.createElementNS(MATHML_NS, "mrow");
        row.append(...kids.slice(n - 1));
        el.append(row);
      } else while (el.children.length < n) el.append(doc.createElementNS(MATHML_NS, "mrow"));
    }
  }
  // <semantics> holds exactly one presentation child, then annotations.
  for (const sem of root.getElementsByTagNameNS(MATHML_NS, "semantics")) {
    const pres = [...sem.children].filter((c) => !/^annotation/.test(c.localName));
    if (pres.length > 1) {
      const row = doc.createElementNS(MATHML_NS, "mrow");
      pres[0].before(row);
      row.append(...pres);
    }
  }
}

function renameElement(el, name, doc) {
  const n = doc.createElement(name);
  for (const a of el.attributes) n.setAttribute(a.name, a.value);
  n.append(...el.childNodes);
  el.replaceWith(n);
  return n;
}

function sanitiseAttributes(root) {
  for (const el of root.querySelectorAll("*")) {
    const ns = el.namespaceURI;
    for (const attr of [...el.attributes]) {
      const name = attr.name;
      if (!XML_NAME.test(name) || /^on/i.test(name)) { el.removeAttribute(name); continue; }
      if (ns === MATHML_NS) { if (name.startsWith("data-") || name === "style" || name === "class") el.removeAttribute(name); continue; }
      if (ns === SVG_NS) { if (name === "class" && el.localName !== "svg") continue; continue; }
      if (name === "data-w2b-lang") continue;
      if (name === "class" && el.classList.contains("w2b-embed")) continue;
      if (name === "class" && el.classList.contains("w2b-tex")) continue;
      if (name === "class" && el.classList.contains("w2b-caption")) continue;
      if (!KEEP_ATTRS.has(name)) el.removeAttribute(name);
      else if ((name === "width" || name === "height") && el.localName !== "img" && el.localName !== "td" && el.localName !== "th") el.removeAttribute(name);
    }
    if (el.localName === "img") { el.removeAttribute("width"); el.removeAttribute("height"); }
  }
}

function unwrapSpans(root) {
  root.querySelectorAll("span, font").forEach((s) => {
    if (s.namespaceURI !== "http://www.w3.org/1999/xhtml") return;
    if (!s.attributes.length || (s.attributes.length === 1 && s.hasAttribute("id") && !root.querySelector(`a[href="#${CSS.escape(s.id)}"]`))) s.replaceWith(...s.childNodes);
  });
}

function removeEmpty(root) {
  let changed = true;
  while (changed) {
    changed = false;
    root.querySelectorAll("div, p, section, li, ul, ol, figure, figcaption, blockquote, strong, em, b, i, a, h2, h3, h4, h5, h6, header").forEach((el) => {
      if (el.namespaceURI !== "http://www.w3.org/1999/xhtml") return;
      if (collapse(el.textContent)) return;
      if (el.querySelector(KEEP_EMPTY)) return;
      if (el.id && root.querySelector(`a[href="#${CSS.escape(el.id)}"]`)) return;
      el.remove();
      changed = true;
    });
  }
}
