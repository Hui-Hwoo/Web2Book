// Web2Book builder: discovers articles, fetches them through Context.dev,
// and writes the selected formats.
import { Web2BookApi } from "../../core/api.js";
import { getSession, signIn } from "../../shared/auth.js";
import { rankCandidates, looksLikeArticle, collectLinksInPage } from "../../core/discover.js";
import { cleanArticle } from "../../core/clean.js";
import { renderBookDocument, renumberChapters } from "../../export/book.js";
import { renderMarkdown } from "../../export/markdown.js";
import { buildEpub, fetchImages } from "../../export/epub.js";
import { buildPdf } from "../../export/pdf.js";
import { getSettings } from "../../shared/settings.js";
import { cleanTitle, collapse, mapLimit, normalizeUrl, slugify } from "../../shared/util.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const state = {
  sourceUrl: params.get("url") || "",
  tabId: params.has("tabId") ? Number(params.get("tabId")) : null,
  metadata: {},
  candidates: [],
  mode: "single",
  abort: null,
  api: null,
  user: null,
  report: null, // read by the e2e test
};
window.__w2b = state;

function setPhase(phase) { state.phase = phase; document.body.dataset.phase = phase; }

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

// ---------- Account & credits ----------

function showCredits(credits) {
  state.user = { ...state.user, credits };
  $("account-credits").textContent = credits;
  updateCounts();
}

async function ensureSignedIn() {
  if (!(await getSession())) {
    $("signin-panel").hidden = false;
    await new Promise((resolve) => {
      $("signin").addEventListener("click", async () => {
        $("signin-error").hidden = true;
        $("signin").disabled = true;
        try {
          await signIn();
          $("signin-panel").hidden = true;
          resolve();
        } catch (err) {
          $("signin-error").textContent = err.message;
          $("signin-error").hidden = false;
        } finally {
          $("signin").disabled = false;
        }
      });
    });
  }
  state.api = await Web2BookApi.create();
  state.api.onCredits = showCredits;
  try {
    state.user = await state.api.me();
  } catch (err) {
    if (err.status === 401) return ensureSignedIn(); // session expired: the API client signed us out
    throw err;
  }
  $("account").hidden = false;
  $("account-email").textContent = state.user.email;
  showCredits(state.user.credits);
}

function openCreditsPanel(reason = "") {
  const pending = state.user?.pendingRequest;
  $("credits-panel").hidden = false;
  $("credits-title").textContent = reason ? "Not enough credits" : "Request more credits";
  $("credits-text").textContent = pending
    ? `Your request from ${pending.since} UTC is being reviewed. We'll add credits to ${state.user.email} soon.`
    : `${reason ? reason + " " : ""}Tell us a little about what you're building and we'll top up ${state.user.email}.`;
  $("credits-form").hidden = !!pending;
  $("credits-status").hidden = true;
  $("credits-panel").scrollIntoView({ behavior: "smooth" });
}

async function sendCreditRequest(e) {
  e.preventDefault();
  const status = $("credits-status");
  status.hidden = false;
  status.className = "muted";
  status.textContent = "Sending…";
  try {
    await state.api.requestCredits($("credits-message").value);
    state.user = await state.api.me();
    $("credits-form").hidden = true;
    status.textContent = "Request sent. We'll add credits to your account soon; this page shows your balance when you open it again.";
  } catch (err) {
    status.className = "error";
    status.textContent = err.message;
  }
}

// ---------- Discovery ----------

async function linksFromTab() {
  if (state.tabId === null || Number.isNaN(state.tabId)) return [];
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: state.tabId }, func: collectLinksInPage });
    return res?.result || [];
  } catch {
    return []; // tab closed, or a page we can't script (chrome://, Web Store)
  }
}

async function analyse() {
  setPhase("analysing");
  $("source-url").textContent = state.sourceUrl;
  $("source-url").href = state.sourceUrl;
  if (!/^https?:\/\//.test(state.sourceUrl)) {
    $("source-title").textContent = "This page can't be turned into a book";
    $("source-status").textContent = "Open a regular web page (http or https) and click the Web2Book icon again.";
    setPhase("error");
    return;
  }
  $("source-status").textContent = "Looking for articles with Context.dev…";
  const [remote, local] = await Promise.all([
    state.api.listLinks(state.sourceUrl).catch((err) => ({ error: err })),
    linksFromTab(),
  ]);
  if (remote.error?.code === "INSUFFICIENT_CREDITS") openCreditsPanel("You're out of credits.");
  if (remote.error && !local.length) {
    $("source-title").textContent = remote.error.code === "INSUFFICIENT_CREDITS" ? "You're out of credits" : "Could not read this page";
    $("source-status").textContent = remote.error.message;
    $("source-status").className = "error";
    setPhase("error");
    return;
  }
  state.metadata = remote.metadata || {};
  state.candidates = rankCandidates([remote.links || [], local], state.sourceUrl);
  const title = cleanTitle(state.metadata.title || params.get("title") || "", state.metadata.siteName) || state.sourceUrl;
  $("source-title").textContent = title;
  const article = looksLikeArticle(state.metadata);
  const selectable = state.candidates.filter((c) => c.selected).length;
  state.mode = article || selectable < 2 ? "single" : "collection";
  $("source-status").textContent = article
    ? `Looks like a single article. ${state.candidates.length} other links found on the page.`
    : `Found ${state.candidates.length} article links${remote.expanded ? " (after expanding collapsed sections)" : ""}.`;
  $("book-title").value = title;
  $("book-author").value = state.metadata.author || "";
  renderList();
  setMode(state.mode);
  $("setup").hidden = false;
  setPhase("ready");
}

function renderList() {
  const list = $("article-list");
  list.replaceChildren(...state.candidates.map((c, i) => {
    const li = document.createElement("li");
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = c.selected;
    box.dataset.index = i;
    box.addEventListener("change", () => { c.selected = box.checked; updateCounts(); });
    const text = document.createElement("span");
    const t = document.createElement("span"); t.className = "t"; t.textContent = c.text;
    const u = document.createElement("span"); u.className = "u"; u.textContent = c.url;
    text.append(t, u);
    label.append(box, text);
    li.append(label);
    return li;
  }));
  $("empty-list").hidden = state.candidates.length > 0;
  updateCounts();
}

function updateCounts() {
  const n = state.candidates.filter((c) => c.selected).length;
  $("selected-count").textContent = n;
  $("total-count").textContent = state.candidates.length;
  const chapters = state.mode === "single" ? 1 : n;
  const credits = state.user?.credits ?? 0;
  const short = chapters > credits;
  $("cost").textContent = `Uses about ${chapters} credit${chapters === 1 ? "" : "s"} · you have ${credits}` + (short ? " — not enough" : "");
  $("cost").classList.toggle("short", short);
  $("build").disabled = chapters === 0 || state.phase === "building";
}

function setMode(mode) {
  state.mode = mode;
  document.querySelector(`input[name=mode][value=${mode}]`).checked = true;
  $("collection-panel").hidden = mode !== "collection";
  const pageTitle = $("source-title").textContent;
  if (!$("book-title").dataset.edited) $("book-title").value = pageTitle;
  updateCounts();
}

// ---------- Build ----------

function logChapter(i, text, cls) {
  const li = $("chapter-log").children[i];
  li.textContent = text;
  li.className = cls;
}

function progress(done, total, status) {
  $("bar-fill").style.width = `${total ? Math.round((done / total) * 100) : 0}%`;
  $("progress-count").textContent = total ? `${done} / ${total}` : "";
  if (status) $("progress-status").textContent = status;
}

function addResult(ok, text, detail = "") {
  const li = document.createElement("li");
  li.innerHTML = `<span class="${ok ? "ok" : "err"}">${ok ? "✓" : "✗"}</span><span></span><span class="muted"></span>`;
  li.children[1].textContent = text;
  li.children[2].textContent = detail;
  $("results").append(li);
}

async function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const id = await chrome.downloads.download({ url, filename: `Web2Book/${filename}`, conflictAction: "uniquify", saveAs: false });
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
  return id;
}

async function fetchChapters(targets, signal) {
  const settings = await getSettings();
  const api = state.api;
  const chapterUrls = new Map(targets.map((t, i) => [normalizeUrl(t.url), `ch-${i + 1}`]));
  $("chapter-log").replaceChildren(...targets.map((t) => {
    const li = document.createElement("li");
    li.className = "pending";
    li.textContent = `${t.text || t.url} — waiting`;
    return li;
  }));
  let done = 0;
  progress(0, targets.length, "Reading articles with Context.dev…");
  const results = await mapLimit(targets, settings.concurrency || 4, async (t, i) => {
    const id = `ch-${i + 1}`;
    try {
      let page = await api.getArticle(t.url, { signal });
      let m = page.metadata;
      const fallbackTitle = collapse(t.text).split(/\s{2,}/)[0];
      const metaTitle = cleanTitle(m.title || "", m.siteName);
      const opts = { chapterId: id, title: metaTitle, chapterUrls };
      let cleaned = cleanArticle(page.html, { ...opts, pageUrl: page.url });
      if (cleaned.rootKind === "body") {
        // No article container: let Context.dev find the main content instead.
        page = await api.getArticle(t.url, { signal, mainContentOnly: true });
        cleaned = cleanArticle(page.html, { ...opts, pageUrl: page.url });
      }
      const title = metaTitle || cleaned.firstHeading || fallbackTitle || t.url;
      if (cleaned.textLength < 200) throw new Error("almost no article text was found on the page");
      logChapter(i, `${title} — ${cleaned.images.length} images${cleaned.hasMath ? ", math" : ""}`, "ok");
      return { id, title, url: t.url, author: m.author || "", published: m.publishedTime || "", language: m.language, ...cleaned };
    } catch (err) {
      if (signal.aborted) throw err;
      if (err.code === "INSUFFICIENT_CREDITS" || err.status === 401) state.outOfCredits = err;
      logChapter(i, `${t.text || t.url} — failed: ${err.message}`, "err");
      return { id, url: t.url, error: err.message };
    } finally {
      progress(++done, targets.length);
    }
  });
  return results;
}

async function build() {
  const formats = [...document.querySelectorAll("input[name=format]:checked")].map((b) => b.value);
  if (!formats.length) { alert("Pick at least one format."); return; }
  const targets = state.mode === "single"
    ? [{ url: state.sourceUrl, text: $("source-title").textContent }]
    : state.candidates.filter((c) => c.selected);
  if (!targets.length) return;
  if (targets.length > (state.user?.credits ?? 0)) {
    openCreditsPanel(`This book needs about ${targets.length} credits and you have ${state.user?.credits ?? 0}.`);
    return;
  }
  state.outOfCredits = null;

  state.abort = new AbortController();
  const signal = state.abort.signal;
  $("build").disabled = true;
  $("cancel").hidden = false;
  $("progress-card").hidden = false;
  $("results").replaceChildren();
  $("progress-title").textContent = "Building…";
  $("chapter-log-wrap").open = targets.length <= 20;
  setPhase("building");
  const report = { mode: state.mode, requested: targets.length, chapters: 0, failed: [], outputs: [] };
  state.report = report;

  try {
    const fetched = await fetchChapters(targets, signal);
    const chapters = fetched.filter((c) => !c.error);
    report.failed = fetched.filter((c) => c.error).map((c) => ({ url: c.url, error: c.error }));
    report.chapters = chapters.length;
    if (state.outOfCredits?.code === "INSUFFICIENT_CREDITS") openCreditsPanel("You ran out of credits partway through; the book includes the chapters read so far.");
    if (!chapters.length) throw new Error(state.outOfCredits?.message || "None of the articles could be read.");
    renumberChapters(chapters, fetched);

    const single = state.mode === "single";
    const book = {
      title: collapse($("book-title").value) || chapters[0].title,
      author: collapse($("book-author").value),
      language: (state.metadata.language || chapters[0].language || "en").split(/[-_]/)[0],
      sourceUrl: state.sourceUrl,
      createdAt: new Date().toISOString(),
      chapters,
    };
    if (single && chapters[0]) {
      if (!$("book-title").dataset.edited) book.title = chapters[0].title;
      if (!book.author) book.author = chapters[0].author;
    }
    report.title = book.title;
    report.images = new Set(chapters.flatMap((c) => c.images)).size;
    report.chaptersWithDiagrams = chapters.filter((c) => c.hasSvg).length;
    report.chaptersWithMath = chapters.filter((c) => c.hasMath).length;
    const css = await (await fetch(chrome.runtime.getURL("src/export/book.css"))).text();
    const base = slugify(book.title);
    const { paperSize } = await getSettings();

    for (const format of formats) {
      if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
      try {
        let blob, name;
        if (format === "md") {
          progress(1, 1, "Writing Markdown…");
          blob = new Blob([renderMarkdown(book)], { type: "text/markdown;charset=utf-8" });
          name = `${base}.md`;
        } else if (format === "epub") {
          const urls = [...new Set(chapters.flatMap((c) => c.images))].filter((u) => !u.startsWith("data:"));
          const images = await fetchImages(urls, { signal, onProgress: (d, t) => progress(d, t, "Downloading images for the EPUB…") });
          progress(1, 1, "Packaging EPUB…");
          blob = await buildEpub(book, { css, images, JSZip: window.JSZip });
          name = `${base}.epub`;
          report.epubImages = { found: urls.length, packaged: images.size };
        } else if (format === "pdf") {
          progress(0, 1, "Preparing PDF…");
          const r = await buildPdf(renderBookDocument(book, css), { paperSize, onStatus: (s) => progress(0, 1, s) });
          blob = r.blob;
          name = `${base}.pdf`;
          report.pdfImages = { found: r.images, failed: r.failedImages };
          progress(1, 1);
        }
        await download(blob, name);
        report.outputs.push({ format, name, size: blob.size });
        addResult(true, name, fmtBytes(blob.size));
      } catch (err) {
        if (signal.aborted) throw err;
        report.outputs.push({ format, error: err.message });
        addResult(false, `${format.toUpperCase()} failed`, err.message);
      }
    }
    const failedNote = report.failed.length ? ` ${report.failed.length} article(s) could not be read; see Chapter details.` : "";
    $("progress-title").textContent = "Done";
    progress(1, 1, `${chapters.length} chapter${chapters.length === 1 ? "" : "s"} saved to Downloads/Web2Book.${failedNote}`);
    setPhase("done");
  } catch (err) {
    const cancelled = signal.aborted;
    $("progress-title").textContent = cancelled ? "Cancelled" : "Failed";
    $("progress-status").textContent = cancelled ? "" : err.message;
    report.error = cancelled ? "cancelled" : err.message;
    setPhase(cancelled ? "cancelled" : "error");
  } finally {
    $("build").disabled = false;
    $("cancel").hidden = true;
    state.abort = null;
  }
}

// ---------- Wiring ----------

document.querySelectorAll("input[name=mode]").forEach((r) => r.addEventListener("change", () => setMode(r.value)));
$("select-all").addEventListener("click", () => { state.candidates.forEach((c) => (c.selected = true)); renderList(); });
$("select-none").addEventListener("click", () => { state.candidates.forEach((c) => (c.selected = false)); renderList(); });
$("book-title").addEventListener("input", () => ($("book-title").dataset.edited = "1"));
$("build").addEventListener("click", build);
$("cancel").addEventListener("click", () => state.abort?.abort());
$("more-credits").addEventListener("click", () => openCreditsPanel());
$("credits-form").addEventListener("submit", sendCreditRequest);
$("credits-close").addEventListener("click", () => ($("credits-panel").hidden = true));

(async () => {
  try {
    await ensureSignedIn();
    await analyse();
  } catch (err) {
    $("source-title").textContent = "Something went wrong";
    $("source-status").textContent = err.message;
    $("source-status").className = "error";
    setPhase("error");
  }
})();
