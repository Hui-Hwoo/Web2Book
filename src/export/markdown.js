// Book model -> a single Markdown file.
import TurndownService from "../../vendor/turndown.es.js";
import { gfm } from "../../vendor/turndown-plugin-gfm.es.js";
import { mathmlToTex } from "../core/mathml2tex.js";
import { formatDate } from "../shared/util.js";
import { isCollection } from "./book.js";

function createTurndown() {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
    hr: "---",
  });
  td.use(gfm);
  td.addRule("math", {
    filter: (node) => node.nodeName.toLowerCase() === "math",
    replacement: (_content, node) => {
      const tex = mathmlToTex(node);
      if (!tex) return "";
      return node.getAttribute("display") === "block" ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`;
    },
  });
  td.addRule("codeBlock", {
    filter: (node) => node.nodeName === "PRE",
    replacement: (_content, node) => {
      const code = node.querySelector("code") || node;
      const lang = code.getAttribute("data-w2b-lang") || "";
      const text = code.textContent.replace(/\n$/, "");
      const fence = text.includes("```") ? "````" : "```";
      return `\n\n${fence}${lang}\n${text}\n${fence}\n\n`;
    },
  });
  td.addRule("texFallback", {
    filter: (node) => node.nodeName === "CODE" && node.classList.contains("w2b-tex"),
    replacement: (_content, node) => node.textContent,
  });
  td.addRule("svgDiagram", {
    filter: (node) => node.nodeName.toLowerCase() === "svg",
    replacement: () => "\n\n*[Diagram — see the PDF/EPUB edition or the original article]*\n\n",
  });
  td.addRule("figcaption", {
    filter: "figcaption",
    replacement: (content) => `\n\n*${content.trim()}*\n\n`,
  });
  td.addRule("anchorTarget", {
    filter: (node) => node.nodeName === "A" && !node.getAttribute("href") && !node.textContent.trim(),
    replacement: () => "",
  });
  td.remove(["style", "script"]);
  return td;
}

function demoteHeadings(container) {
  for (let level = 5; level >= 2; level--) {
    container.querySelectorAll(`h${level}`).forEach((h) => {
      const n = container.ownerDocument.createElement(`h${level + 1}`);
      n.append(...h.childNodes);
      h.replaceWith(n);
    });
  }
}

export function renderMarkdown(book) {
  const td = createTurndown();
  const collection = isCollection(book);
  const out = [];
  if (collection) {
    out.push(`# ${book.title}`, "");
    if (book.author) out.push(`*${book.author}*`, "");
    out.push(`> Source: <${book.sourceUrl}>  `, `> Compiled ${formatDate(book.createdAt)} with Web2Book · ${book.chapters.length} chapters`, "");
    out.push("## Contents", "");
    book.chapters.forEach((ch, i) => out.push(`${i + 1}. [${ch.title.replace(/[[\]]/g, "\\$&")}](#${ch.id})`));
    out.push("");
  }
  for (const ch of book.chapters) {
    const doc = new DOMParser().parseFromString(`<div>${ch.html}</div>`, "text/html");
    const container = doc.body.firstElementChild;
    if (collection) demoteHeadings(container);
    const body = td.turndown(container).trim();
    const meta = [ch.author, formatDate(ch.published)].filter(Boolean).join(" · ");
    if (collection) out.push("---", "", `<a id="${ch.id}"></a>`, "", `## ${ch.title}`, "");
    else out.push(`# ${ch.title}`, "");
    out.push(`> ${meta ? meta + " · " : ""}Source: <${ch.url}>`, "", body, "");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
