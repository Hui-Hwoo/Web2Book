// Book model -> one HTML document (used for the PDF).
//
// Book shape:
// { title, author, language, sourceUrl, createdAt,
//   chapters: [{ id, title, url, author, published, html, images, hasMath, hasSvg }] }
import { escapeHtml, formatDate } from "../shared/util.js";

export function isCollection(book) {
  return book.chapters.length > 1;
}

function chapterMeta(ch) {
  const bits = [];
  if (ch.author) bits.push(escapeHtml(ch.author));
  if (ch.published) bits.push(escapeHtml(formatDate(ch.published)));
  bits.push(`<a href="${escapeHtml(ch.url)}">${escapeHtml(ch.url)}</a>`);
  return bits.join(" · ");
}

export function renderBookBody(book) {
  const parts = [];
  if (isCollection(book)) {
    parts.push(`<section class="title-page">
  <h1 class="book-title">${escapeHtml(book.title)}</h1>
  ${book.author ? `<p class="book-author">${escapeHtml(book.author)}</p>` : ""}
  <p class="book-source"><a href="${escapeHtml(book.sourceUrl)}">${escapeHtml(book.sourceUrl)}</a></p>
  <p class="book-generated">${book.chapters.length} chapters · compiled ${escapeHtml(formatDate(book.createdAt))} with Web2Book</p>
</section>
<nav class="book-toc">
  <h2>Contents</h2>
  <ol>
${book.chapters.map((ch) => `    <li><a href="#${ch.id}">${escapeHtml(ch.title)}</a></li>`).join("\n")}
  </ol>
</nav>`);
  }
  for (const ch of book.chapters) {
    parts.push(`<article class="chapter" id="${ch.id}">
  <h1 class="chapter-title">${escapeHtml(ch.title)}</h1>
  <p class="chapter-meta">${chapterMeta(ch)}</p>
  <div class="chapter-body">
${ch.html}
  </div>
</article>`);
  }
  return parts.join("\n");
}

export function renderBookDocument(book, css) {
  return `<!DOCTYPE html>
<html lang="${escapeHtml(book.language || "en")}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(book.title)}</title>
<meta name="author" content="${escapeHtml(book.author || "")}">
<style>${css}</style>
</head>
<body class="${isCollection(book) ? "collection" : "single"}">
${renderBookBody(book)}
</body>
</html>`;
}

/**
 * Gives successful chapters contiguous ids (ch-1, ch-2, …) after some failed,
 * rewriting in-book links. Links to a failed chapter point back to the web.
 * Mutates `chapters`; `fetched` is every attempt, including failures.
 */
export function renumberChapters(chapters, fetched) {
  const idMap = new Map(chapters.map((c, i) => [c.id, `ch-${i + 1}`]));
  const failedUrl = new Map(fetched.filter((f) => f.error).map((f) => [f.id, f.url]));
  for (const c of chapters) {
    c.html = c.html.replace(/(href|id)="#?(ch-\d+)(-[^"]*)?"/g, (all, attr, id, rest = "") => {
      const nid = idMap.get(id);
      if (nid) return `${attr}="${attr === "href" ? "#" : ""}${nid}${rest}"`;
      return attr === "href" && failedUrl.has(id) ? `href="${failedUrl.get(id)}"` : all;
    });
    c.id = idMap.get(c.id);
  }
}
