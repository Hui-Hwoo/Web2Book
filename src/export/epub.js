// Book model -> EPUB 3 (with an EPUB 2 NCX for older readers).
// Images are downloaded and packaged; math stays as MathML.
import { escapeHtml, formatDate, mapLimit } from "../shared/util.js";
import { isCollection } from "./book.js";

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const MEDIA_TYPES = {
  "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/avif": "avif",
};

const xml = (s) => escapeHtml(s);
// Characters that are illegal in XML 1.0.
const stripInvalid = (s) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");

function sniffType(bytes, declared) {
  const b = new Uint8Array(bytes.slice(0, 16));
  if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49) return "image/gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return "image/webp";
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return "image/avif";
  const head = new TextDecoder().decode(bytes.slice(0, 200)).trimStart();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  return MEDIA_TYPES[declared] ? declared : null;
}

/** Downloads every image once. Returns Map<url, {path, mediaType, data}>. */
export async function fetchImages(urls, { onProgress, signal } = {}) {
  const map = new Map();
  let done = 0;
  await mapLimit(urls, 6, async (url) => {
    try {
      const res = await fetch(url, { signal, referrerPolicy: "no-referrer", credentials: "omit" });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.arrayBuffer();
      const mediaType = sniffType(data, (res.headers.get("content-type") || "").split(";")[0].trim());
      if (mediaType) map.set(url, { mediaType, data, path: `images/img-${map.size + 1}.${MEDIA_TYPES[mediaType]}` });
    } catch (err) {
      if (signal?.aborted) throw err;
    } finally {
      onProgress?.(++done, urls.length);
    }
  });
  return map;
}

/** Serialises chapter HTML to well-formed XHTML, pointing images at packaged files. */
function toXhtml(html, images, chapterFile) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const root = doc.body.firstElementChild;
  root.querySelectorAll("img").forEach((img) => {
    const hit = images.get(img.getAttribute("src"));
    if (hit) img.setAttribute("src", hit.path);
    else {
      const span = doc.createElement("span");
      span.className = "w2b-missing-image";
      span.textContent = img.getAttribute("alt") ? `[Image: ${img.getAttribute("alt")}]` : "";
      img.replaceWith(span);
    }
  });
  root.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href");
    const m = href.match(/^#(ch-\d+)(-.*)?$/);
    if (m) a.setAttribute("href", m[1] === chapterFile ? href : `${m[1]}.xhtml${m[2] ? "#" + m[1] + m[2] : ""}`);
  });
  root.querySelectorAll("code[data-w2b-lang]").forEach((c) => {
    c.setAttribute("class", `language-${c.getAttribute("data-w2b-lang")}`);
    c.removeAttribute("data-w2b-lang");
  });
  // EPUB readers dislike `display` on inline math wrappers only when invalid; keep as is.
  const s = new XMLSerializer();
  // Only top-level nodes carry a redundant xmlns; HTML inside SVG <foreignObject> needs its own.
  const decl = ` xmlns="${XHTML_NS}"`;
  return stripInvalid([...root.childNodes].map((n) => {
    const out = s.serializeToString(n);
    const i = out.indexOf(decl);
    return n.nodeType === 1 && n.namespaceURI === XHTML_NS && i > 0 && i < out.indexOf(">") ? out.slice(0, i) + out.slice(i + decl.length) : out;
  }).join(""));
}

function page(title, body, lang, { css = true } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="${XHTML_NS}" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${xml(lang)}" lang="${xml(lang)}">
<head>
<meta charset="UTF-8"/>
<title>${xml(title)}</title>
${css ? '<link rel="stylesheet" type="text/css" href="book.css"/>' : ""}
</head>
<body>
${body}
</body>
</html>`;
}

export async function buildEpub(book, { css, images, JSZip }) {
  const lang = book.language || "en";
  const uid = `urn:uuid:${crypto.randomUUID()}`;
  const modified = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);

  const oebps = zip.folder("OEBPS");
  oebps.file("book.css", css + "\n.title-page{padding-top:20%}\n.w2b-missing-image{color:#777;font-style:italic}\n");

  const manifest = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `<item id="css" href="book.css" media-type="text/css"/>`,
  ];
  const spine = [];

  const used = new Set();
  const chapters = book.chapters.map((ch) => {
    const body = toXhtml(ch.html, images, ch.id);
    for (const [url, img] of images) if (body.includes(`src="${img.path}"`)) used.add(url);
    return { ...ch, body };
  });

  if (isCollection(book)) {
    oebps.file("title.xhtml", page(book.title, `<section class="title-page" epub:type="titlepage">
<h1 class="book-title">${xml(book.title)}</h1>
${book.author ? `<p class="book-author">${xml(book.author)}</p>` : ""}
<p class="book-source"><a href="${xml(book.sourceUrl)}">${xml(book.sourceUrl)}</a></p>
<p class="book-generated">${book.chapters.length} chapters · compiled ${xml(formatDate(book.createdAt))} with Web2Book</p>
</section>`, lang));
    manifest.push(`<item id="title" href="title.xhtml" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="title"/>`);
  }

  for (const ch of chapters) {
    const props = [ch.body.includes("<math") && "mathml", ch.body.includes("<svg") && "svg"].filter(Boolean).join(" ");
    const meta = [ch.author && xml(ch.author), ch.published && xml(formatDate(ch.published)), `<a href="${xml(ch.url)}">${xml(ch.url)}</a>`].filter(Boolean).join(" · ");
    oebps.file(`${ch.id}.xhtml`, page(ch.title, `<section class="chapter" id="${ch.id}" epub:type="chapter">
<h1 class="chapter-title">${xml(ch.title)}</h1>
<p class="chapter-meta">${meta}</p>
<div class="chapter-body">
${ch.body}
</div>
</section>`, lang));
    manifest.push(`<item id="${ch.id}" href="${ch.id}.xhtml" media-type="application/xhtml+xml"${props ? ` properties="${props}"` : ""}/>`);
    spine.push(`<itemref idref="${ch.id}"/>`);
  }

  let n = 0;
  for (const [url, img] of images) {
    if (!used.has(url)) continue;
    oebps.file(img.path, img.data);
    manifest.push(`<item id="img${++n}" href="${img.path}" media-type="${img.mediaType}"/>`);
  }

  const navList = chapters.map((ch) => `<li><a href="${ch.id}.xhtml">${xml(ch.title)}</a></li>`).join("\n");
  oebps.file("nav.xhtml", page("Contents", `<nav epub:type="toc" id="toc" class="book-toc">
<h2>Contents</h2>
<ol>
${navList}
</ol>
</nav>`, lang));

  oebps.file("toc.ncx", `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="${uid}"/></head>
<docTitle><text>${xml(book.title)}</text></docTitle>
<navMap>
${chapters.map((ch, i) => `<navPoint id="np${i + 1}" playOrder="${i + 1}"><navLabel><text>${xml(ch.title)}</text></navLabel><content src="${ch.id}.xhtml"/></navPoint>`).join("\n")}
</navMap>
</ncx>`);

  if (isCollection(book)) spine.splice(1, 0, `<itemref idref="nav"/>`);

  oebps.file("content.opf", `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${xml(lang)}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">${uid}</dc:identifier>
<dc:title>${xml(book.title)}</dc:title>
<dc:language>${xml(lang)}</dc:language>
${book.author ? `<dc:creator>${xml(book.author)}</dc:creator>` : ""}
<dc:source>${xml(book.sourceUrl)}</dc:source>
<dc:date>${formatDate(book.createdAt)}</dc:date>
<meta property="dcterms:modified">${modified}</meta>
</metadata>
<manifest>
${manifest.join("\n")}
</manifest>
<spine toc="ncx">
${spine.join("\n")}
</spine>
</package>`);

  return zip.generateAsync({ type: "blob", mimeType: "application/epub+zip", compression: "DEFLATE", compressionOptions: { level: 6 } });
}
