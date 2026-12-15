// End-to-end acceptance test: loads the unpacked extension into the local
// Chrome, runs both test cases through the real UI, and checks the outputs.
//
// Starts the Web2Book API locally (wrangler dev, real Context.dev calls) and
// signs in with the dev-only login, so no Google account is needed.
//
//   CONTEXT_DEV_API_KEY=... npm run e2e              (or put the key in .env)
//   optional: PYTHON=/path/to/python-with-pymupdf  EPUBCHECK_JAR=/path/to/epubcheck.jar
//   optional: E2E_ONLY=series|single   CHROME_PATH=...
import puppeteer from "puppeteer-core";
import JSZip from "jszip";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = join(root, "out");

function loadEnv() {
  const f = join(root, ".env");
  if (!existsSync(f)) return;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
loadEnv();
const KEY = process.env.CONTEXT_DEV_API_KEY;
if (!KEY) { console.error("Set CONTEXT_DEV_API_KEY (env or .env)"); process.exit(2); }

const EXPECTED_EXTENSION_ID = "ailaapjclfcgadoeaahldipjachploik";
const E2E_USER = "e2e@example.com";
const serverDir = join(root, "server");
const persist = mkdtempSync(join(tmpdir(), "w2b-e2e-d1-"));

async function startServer() {
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "web2book", "--local", "--persist-to", persist], { cwd: serverDir, stdio: "ignore" });
  const port = 28787;
  const vars = { CONTEXT_DEV_API_KEY: KEY, SESSION_SECRET: randomBytes(32).toString("hex"), DEV_LOGIN: "1", INITIAL_CREDITS: "200" };
  const proc = spawn("npx", ["wrangler", "dev", "--local", "--port", String(port), "--persist-to", persist, ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { cwd: serverDir, stdio: "ignore" });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${base}/v1/health`)).ok) return { proc, base }; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  proc.kill();
  throw new Error("local API did not start");
}
const admin = (...args) => execFileSync("node", ["scripts/admin.mjs", ...args], { cwd: serverDir, encoding: "utf8", env: { ...process.env, W2B_PERSIST: persist } });
const server = await startServer();
const login = await (await fetch(`${server.base}/v1/auth/dev`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: E2E_USER }) })).json();
const me = async () => (await fetch(`${server.base}/v1/me`, { headers: { Authorization: `Bearer ${login.token}` } })).json();

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const CASES = [
  {
    name: "series",
    url: "https://thegustafson.com/series",
    formats: ["pdf", "epub", "md"],
    // These posts illustrate with inline SVG diagrams rather than <img> files.
    expect: { mode: "collection", minSelected: 80, selectedPathPrefix: "/blog/", minChapterRatio: 0.95, minDiagramChapterRatio: 0.5 },
  },
  {
    name: "single",
    url: "https://syhya.github.io/posts/2026-11-24-gpu-kernel-reward-hacking/",
    formats: ["pdf", "epub", "md"],
    expect: { mode: "single", minImages: 8, author: "Yue Shui" },
  },
].filter((c) => !process.env.E2E_ONLY || c.name === process.env.E2E_ONLY);

const JUNK = [/\bexpand all\b/i, /^\s*copy\s*$/im, /Open series navigation/i, /Table of Contents/];
const results = [];
function check(caseName, label, ok, detail = "") {
  results.push({ caseName, label, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  [${caseName}] ${label}${detail ? ` — ${detail}` : ""}`);
}

async function waitForPhase(page, phases, timeoutMs) {
  await page.waitForFunction((p) => p.includes(document.body.dataset.phase), { timeout: timeoutMs, polling: 1000 }, phases);
  return page.evaluate(() => document.body.dataset.phase);
}

async function waitForFiles(dir, exts, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const files = existsSync(dir) ? readdirSync(dir) : [];
    const done = exts.every((e) => files.some((f) => f.endsWith(`.${e}`)));
    if (done && !files.some((f) => f.endsWith(".crdownload"))) return files;
    if (Date.now() > deadline) return files;
    await new Promise((r) => setTimeout(r, 500));
  }
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: process.env.HEADFUL ? false : true,
  pipe: true,
  enableExtensions: [root],
  args: ["--no-first-run", "--no-default-browser-check", "--window-size=1280,900"],
  protocolTimeout: 1_800_000,
});

try {
  const workerTarget = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().includes("/src/background.js"), { timeout: 20_000 });
  const extId = new URL(workerTarget.url()).host;
  const worker = await workerTarget.worker();
  await worker.evaluate((apiBase, session) => chrome.storage.local.set({ apiBase, session, paperSize: "A4", concurrency: 4 }), server.base, login);
  console.log(`Extension loaded: ${extId}`);
  check("setup", "extension ID is pinned (OAuth redirect stays valid)", extId === EXPECTED_EXTENSION_ID, extId);
  check("setup", "new account starts with INITIAL_CREDITS", login.user.credits === 200, String(login.user.credits));

  for (const tc of CASES) {
    const dir = join(outRoot, tc.name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const cdp = await browser.target().createCDPSession();
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dir, eventsEnabled: true });

    // Open the source page like a user would, then open the builder for that tab.
    const source = await browser.newPage();
    await source.goto(tc.url, { waitUntil: "networkidle2", timeout: 90_000 }).catch(() => {});
    const tabId = await worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u || t.url === u + "/")?.id, source.url());
    const page = await browser.newPage();
    const builderUrl = `chrome-extension://${extId}/src/pages/builder/builder.html?url=${encodeURIComponent(tc.url)}${tabId ? `&tabId=${tabId}` : ""}`;
    const before = (await me()).credits;
    await page.goto(builderUrl);
    const t0 = Date.now();
    const phase = await waitForPhase(page, ["ready", "error"], 300_000);
    check(tc.name, "page analysed", phase === "ready", await page.$eval("#source-status", (e) => e.textContent));
    if (phase !== "ready") continue;

    const analysis = await page.evaluate(() => ({
      mode: window.__w2b.mode,
      title: document.getElementById("source-title").textContent,
      total: window.__w2b.candidates.length,
      selected: window.__w2b.candidates.filter((c) => c.selected).map((c) => c.url),
    }));
    check(tc.name, `auto-detected mode is "${tc.expect.mode}"`, analysis.mode === tc.expect.mode, analysis.mode);
    if (tc.expect.minSelected) {
      check(tc.name, `found ≥ ${tc.expect.minSelected} articles, pre-selected`, analysis.selected.length >= tc.expect.minSelected, `${analysis.selected.length} selected of ${analysis.total}`);
      const stray = analysis.selected.filter((u) => !new URL(u).pathname.startsWith(tc.expect.selectedPathPrefix));
      check(tc.name, "no non-article links selected", stray.length === 0, stray.join(", "));
      writeFileSync(join(dir, "selected-links.txt"), analysis.selected.join("\n") + "\n");
    }

    // Choose formats and build.
    await page.evaluate((formats) => {
      document.querySelectorAll("input[name=format]").forEach((b) => { b.checked = formats.includes(b.value); });
    }, tc.formats);
    await page.click("#build");
    const end = await waitForPhase(page, ["done", "error", "cancelled"], 1_500_000);
    const report = await page.evaluate(() => window.__w2b.report);
    writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2));
    console.log(`  built in ${Math.round((Date.now() - t0) / 1000)}s: ${report.chapters}/${report.requested} chapters, ${report.failed.length} failed`);
    check(tc.name, "build finished", end === "done", report.error || "");
    if (tc.expect.minChapterRatio) {
      const ratio = report.chapters / report.requested;
      check(tc.name, `≥ ${tc.expect.minChapterRatio * 100}% chapters succeeded`, ratio >= tc.expect.minChapterRatio, `${report.chapters}/${report.requested}; failed: ${report.failed.map((f) => f.url + " (" + f.error + ")").join("; ")}`);
    } else {
      check(tc.name, "one chapter", report.chapters === 1, String(report.chapters));
    }
    const after = (await me()).credits;
    const shown = Number(await page.$eval("#account-credits", (e) => e.textContent));
    check(tc.name, "credits charged ≈ articles read (+ link discovery)", before - after >= report.chapters && before - after <= report.chapters + 4, `${before} → ${after} (${before - after} credits for ${report.chapters} chapters)`);
    check(tc.name, "balance shown in the extension matches the server", shown === after, `shown ${shown}, server ${after}`);
    for (const o of report.outputs) check(tc.name, `${o.format} generated`, !o.error, o.error || `${o.name} ${o.size} bytes`);

    const files = await waitForFiles(dir, tc.formats, 60_000);
    await page.close();
    await source.close();
    const file = (ext) => { const f = files.find((x) => x.endsWith(`.${ext}`)); return f ? join(dir, f) : null; };
    await verifyOutputs(tc, { pdf: file("pdf"), epub: file("epub"), md: file("md") }, report);
  }
  await creditsFlow(extId);
} finally {
  await browser.close();
  server.proc.kill();
  rmSync(persist, { recursive: true, force: true });
}

async function creditsFlow(extId) {
  const name = "credits";
  admin("set", E2E_USER, "0");
  const url = "https://syhya.github.io/posts/2026-11-24-gpu-kernel-reward-hacking/";
  const page = await browser.newPage();
  await page.goto(`chrome-extension://${extId}/src/pages/builder/builder.html?url=${encodeURIComponent(url)}`);
  await page.waitForFunction(() => ["ready", "error"].includes(document.body.dataset.phase), { timeout: 120_000 });
  check(name, "balance 0 is shown", (await page.$eval("#account-credits", (e) => e.textContent)) === "0");
  if (await page.$eval("#setup", (e) => !e.hidden)) {
    check(name, "build button disabled with 0 credits", await page.$eval("#build", (b) => b.disabled));
  }
  // Out of credits: the request panel is offered.
  await page.evaluate(() => document.getElementById("more-credits").click());
  check(name, "request panel opens", await page.$eval("#credits-panel", (e) => !e.hidden));
  await page.type("#credits-message", "e2e: need credits for a reading list");
  await page.click("#credits-form button[type=submit]");
  await page.waitForFunction(() => /Request sent/.test(document.getElementById("credits-status").textContent), { timeout: 30_000 }).catch(() => {});
  check(name, "request submitted", /Request sent/.test(await page.$eval("#credits-status", (e) => e.textContent)));
  check(name, "admin sees the request", /e2e@example\.com[\s\S]*reading list/.test(admin("requests")));
  admin("grant", E2E_USER, "5");
  await page.reload();
  await page.waitForFunction(() => document.getElementById("account-credits").textContent === "5", { timeout: 60_000 }).catch(() => {});
  check(name, "granted credits show after reload", (await page.$eval("#account-credits", (e) => e.textContent)) === "5");
  await page.close();
}

// ---------- Output checks ----------


async function verifyOutputs(tc, files, report) {
  const collection = tc.expect.mode === "collection";

  // Markdown
  if (files.md) {
    const md = readFileSync(files.md, "utf8");
    const junk = JUNK.filter((re) => re.test(md)).map(String);
    check(tc.name, "markdown has no page-chrome leftovers", junk.length === 0, junk.join(", "));
    const chapterHeads = (md.match(/^## (?!Contents)/gm) || []).length;
    if (collection) {
      check(tc.name, "markdown has one section per chapter", chapterHeads >= report.chapters, `${chapterHeads} chapter headings`);
      check(tc.name, "markdown has contents list", /^## Contents/m.test(md));
      check(tc.name, "markdown keeps KaTeX TeX source", /\$[^$\n]*\\(frac|sqrt|sum|mathbf|top|cdot)[^$\n]*\$/.test(md));
    } else {
      check(tc.name, "markdown has the scoring formula as TeX", /\\frac\{[^$]*T_\{?b\}?[^$]*\}/.test(md), (md.match(/\$\$\n.*S\(T.*\n\$\$/) || [""])[0].slice(0, 160));
      check(tc.name, "markdown has python code fence", /```python\n/.test(md));
      check(tc.name, "markdown has source link", md.includes(tc.url));
    }
    check(tc.name, "markdown has fenced code with indentation", /```\w*\n(.*\n)*?\s{4}\S/.test(md));
  }

  // EPUB
  if (files.epub) {
    const zip = await JSZip.loadAsync(readFileSync(files.epub));
    const names = Object.keys(zip.files);
    const chapters = names.filter((n) => /OEBPS\/ch-\d+\.xhtml$/.test(n));
    const imgs = names.filter((n) => n.startsWith("OEBPS/images/"));
    check(tc.name, "epub has every chapter", chapters.length === report.chapters, `${chapters.length} chapter files`);
    check(tc.name, "epub has nav", names.includes("OEBPS/nav.xhtml"));
    if (tc.expect.minImages) check(tc.name, "epub packages images", imgs.length >= tc.expect.minImages, `${imgs.length} images`);
    if (tc.expect.minDiagramChapterRatio) {
      let withSvg = 0;
      for (const n of chapters) if ((await zip.file(n).async("string")).includes("<svg")) withSvg++;
      check(tc.name, "epub keeps inline SVG diagrams", withSvg >= report.chapters * tc.expect.minDiagramChapterRatio, `${withSvg}/${chapters.length} chapters have diagrams`);
    }
    if (process.env.EPUBCHECK_JAR) {
      let out = "";
      let ok = true;
      try { out = execFileSync("java", ["-jar", process.env.EPUBCHECK_JAR, files.epub], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
      catch (e) { out = (e.stdout || "") + (e.stderr || ""); ok = false; }
      const fatal = (out.match(/^FATAL.*$/gm) || []);
      const errors = (out.match(/^ERROR.*$/gm) || []);
      writeFileSync(join(dirname(files.epub), "epubcheck.txt"), out);
      check(tc.name, "epubcheck: no fatal errors", fatal.length === 0, fatal.slice(0, 3).join(" | "));
      check(tc.name, "epubcheck: no errors", ok && errors.length === 0, `${errors.length} errors${errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""}`);
    }
  }

  // PDF (deep checks need Python with PyMuPDF)
  if (files.pdf) {
    check(tc.name, "pdf is non-trivial", statSync(files.pdf).size > 50_000, `${statSync(files.pdf).size} bytes`);
    if (process.env.PYTHON) {
      const raw = execFileSync(process.env.PYTHON, [join(root, "test", "inspect_pdf.py"), files.pdf], { encoding: "utf8", maxBuffer: 1 << 28 });
      const info = JSON.parse(raw);
      writeFileSync(files.pdf + ".json", JSON.stringify(info, null, 2));
      const junk = JUNK.filter((re) => re.test(info.text)).map(String);
      check(tc.name, "pdf has no page-chrome leftovers", junk.length === 0, junk.join(", "));
      check(tc.name, "pdf has page numbers", info.pagesWithNumber >= info.pages * 0.9, `${info.pagesWithNumber}/${info.pages}`);
      check(tc.name, "pdf has bookmarks (outline)", info.outline >= (collection ? report.chapters : 1), `${info.outline} entries`);
      if (tc.expect.minImages) check(tc.name, "pdf contains images", info.images >= tc.expect.minImages, `${info.images} images`);
      if (tc.expect.minDiagramChapterRatio) check(tc.name, "pdf keeps diagrams", report.chaptersWithDiagrams >= report.chapters * tc.expect.minDiagramChapterRatio && info.vectorPages > 0, `${report.chaptersWithDiagrams}/${report.chapters} chapters with diagrams, ${info.vectorPages} pages with vector drawings`);
      if (collection) {
        check(tc.name, "pdf has clickable contents", info.internalLinksOnTocPages >= report.chapters * 0.95, `${info.internalLinksOnTocPages} links on contents pages`);
        check(tc.name, "pdf chapters start on new pages", info.chapterStartsAtTop >= report.chapters * 0.95, `${info.chapterStartsAtTop}`);
      } else {
        check(tc.name, "pdf title and author", info.text.includes("Reward Hacking in GPU Kernel Optimization") && info.text.includes(tc.expect.author));
        const stacked = /𝑆\(\s*\n\s*𝑇𝑘\s*\n\s*\)/u.test(info.text); // S( / T_k / ) on separate lines
        check(tc.name, "pdf display formula laid out inline (not stacked)", info.text.includes("SOL") && !info.text.includes("S(Tk)\\=Tb") && !stacked, stacked ? "formula tokens stacked vertically" : "");
        check(tc.name, "pdf code keeps indentation", /\n\s{4}if _reusable|\n {4}in_args/.test(info.codeText) || info.codeIndented, "");
      }
    }
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
writeFileSync(join(outRoot, "e2e-summary.json"), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
