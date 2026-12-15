// Renders a stored book document, waits until every image and font is ready,
// then tells the builder it can print this tab to PDF.
import { getJob } from "../../shared/idb.js";

const job = new URLSearchParams(location.search).get("job");

function waitForImage(img, ms) {
  if (img.complete) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    img.addEventListener("load", done, { once: true });
    img.addEventListener("error", done, { once: true });
    setTimeout(done, ms);
  });
}

async function main() {
  const html = await getJob(job);
  if (!html) throw new Error("Print job not found");
  const doc = new DOMParser().parseFromString(html, "text/html");
  document.documentElement.lang = doc.documentElement.lang;
  document.title = doc.title;
  document.head.append(...[...doc.head.children].filter((n) => n.localName === "style" || n.localName === "meta"));
  document.body.className = doc.body.className;
  document.body.innerHTML = doc.body.innerHTML;
  for (const img of document.images) {
    img.referrerPolicy = "no-referrer";
    img.loading = "eager";
    img.decoding = "sync";
  }
  const imgs = [...document.images];
  const failed = [];
  await Promise.all(imgs.map((img) => waitForImage(img, 45_000).then(() => { if (!img.naturalWidth) failed.push(img); })));
  // Broken images print as a broken-image glyph; show their alt text instead.
  for (const img of failed) {
    const span = document.createElement("p");
    span.style.cssText = "color:#777;font-style:italic;text-align:center";
    span.textContent = img.alt ? `[Image unavailable: ${img.alt}]` : "[Image unavailable]";
    img.replaceWith(span);
  }
  await document.fonts.ready;
  // Background tabs don't run requestAnimationFrame; a short timeout lets layout settle.
  await new Promise((r) => setTimeout(r, 300));
  chrome.runtime.sendMessage({ type: "w2b-print-ready", job, images: imgs.length, failedImages: failed.length });
}

main().catch((err) => chrome.runtime.sendMessage({ type: "w2b-print-error", job, message: String(err?.message || err) }));
