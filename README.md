# Web2Book

A Chrome extension that turns the page you're reading, or every article linked from a blog index or series page, into a **PDF**, **EPUB**, or **Markdown** book. Pages are read through the [Context.dev](https://context.dev) Scrape API.

## What it does

- **Single article:** cleans the article (no navigation, sidebars, or share buttons) and saves it as a book.
- **Whole series or blog:** finds every article linked from the page and lets you pick which ones to include. Collapsed sections such as "expand all" are opened first through Context.dev browser actions. Articles keep the order of the index page and each becomes a chapter.
- **Content handling:**
  - Math from KaTeX and MathJax is kept as real math (MathML), and as TeX in Markdown.
  - Code blocks keep their indentation and language.
  - Images are kept, including lazy-loaded ones.
  - Links between articles in the same book jump inside the book.
- **Outputs:**
  - **PDF**, printed by Chrome's own engine, with a title page, clickable contents, bookmarks, and page numbers.
  - **EPUB 3**, with images packaged inside the file. It passes epubcheck.
  - **Markdown**, as a single `.md` file.

## Install (developer mode)

```bash
npm install        # only needed for the tests and packaging; vendor/ is committed
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose this folder.
3. Pin the Web2Book icon.

## Configure

Open the extension's **Settings** (right-click the icon → Options) and paste your Context.dev API key. You can also paste it the first time you click the icon. The key is stored only in `chrome.storage.local`.

Settings also let you choose the PDF paper size (A4 or Letter) and how many articles are fetched in parallel.

## Use

1. Open an article or a series or index page.
2. Click the Web2Book icon. A builder tab opens next to the page.
3. Check the detected mode (**This article only** or **All articles linked from this page**). In collection mode, untick any articles you don't want.
4. Edit the title or author if you like, pick formats, and click **Create book**.
5. Files are saved to `Downloads/Web2Book/`.

Each article costs one Context.dev credit, and finding links on an index page costs one more.

> When the PDF is printed, Chrome briefly shows a "Web2Book started debugging this browser" bar. That's how the extension uses Chrome's print engine (`chrome.debugger` → `Page.printToPDF`). It goes away when printing finishes.

## Permissions

| Permission | Why |
| - | - |
| `debugger` | Print the book to PDF with Chrome's print engine. |
| `scripting`, `tabs`, `<all_urls>` | Read the links on the current page, and download article images for the EPUB. |
| `downloads` | Save the generated files. |
| `storage` | Remember your API key and settings. |

## Limitations

- Interactive embeds (iframes, live charts, videos) can't go into a book. They're replaced with a note linking to the original.
- For MathJax 3 sites, Markdown TeX is rebuilt from MathML. Common notation converts cleanly, but unusual constructs may not. PDF and EPUB keep the MathML and aren't affected.
- Pages behind a login aren't supported.

## Development

```
manifest.json
src/
  background.js          toolbar click → opens the builder tab
  pages/
    builder/             main UI and orchestration (builder.html/js/css)
    options/             settings page
    print/               hidden page the PDF is printed from
  core/                  turning web pages into chapters
    contextdev.js        Context.dev API client (retries, link discovery, article fetch)
    discover.js          article-link filtering and ordering, single-article detection
    clean.js             article HTML cleanup (math, code, images, links, page chrome)
    mathml2tex.js        MathML → TeX for Markdown
  export/                turning chapters into files
    book.js              book model → HTML document, chapter renumbering
    book.css             book typography (PDF + EPUB)
    pdf.js               PDF (chrome.debugger + Page.printToPDF)
    epub.js              EPUB 3 (JSZip)
    markdown.js          Markdown (Turndown)
  shared/                util.js, settings.js, idb.js
vendor/                  turndown, turndown-plugin-gfm, jszip (copied by `npm run vendor`)
scripts/                 vendor, icons, zip
test/                    e2e.mjs (acceptance test), inspect_pdf.py
```

### End-to-end test

`npm run e2e` loads the unpacked extension into your local Google Chrome and drives the real UI through both acceptance cases: the series at thegustafson.com and a single post at syhya.github.io. Outputs go to `out/`, and every check prints PASS or FAIL.

```bash
cp .env.example .env       # then put your key in it
npm run e2e
# deeper PDF/EPUB checks:
PYTHON=/path/to/python-with-pymupdf EPUBCHECK_JAR=/path/to/epubcheck.jar npm run e2e
# one case only:
E2E_ONLY=single npm run e2e
```

A full run costs about 90 Context.dev credits.

### Package

```bash
npm run zip    # → dist/web2book-<version>.zip
```
