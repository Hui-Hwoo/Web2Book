// Prints a book document to PDF with Chrome's own print engine
// (chrome.debugger -> Page.printToPDF), so MathML, SVG, fonts and links
// come out exactly as Chrome renders them, with a clickable outline.
import { deleteJob, putJob } from "../shared/idb.js";

const PAPER = { A4: { w: 8.27, h: 11.69 }, Letter: { w: 8.5, h: 11 } };

function waitForPrintPage(job, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error("Timed out preparing the PDF page")); }, timeoutMs);
    function onMessage(msg) {
      if (msg?.job !== job) return;
      if (msg.type === "w2b-print-ready") { cleanup(); resolve(msg); }
      if (msg.type === "w2b-print-error") { cleanup(); reject(new Error(msg.message)); }
    }
    function cleanup() { clearTimeout(timer); chrome.runtime.onMessage.removeListener(onMessage); }
    chrome.runtime.onMessage.addListener(onMessage);
  });
}

const send = (target, method, params) => chrome.debugger.sendCommand(target, method, params);

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function buildPdf(documentHtml, { paperSize = "A4", onStatus } = {}) {
  const job = crypto.randomUUID();
  await putJob(job, documentHtml);
  let tab, target, attached = false;
  try {
    onStatus?.("Rendering the book and loading images…");
    const ready = waitForPrintPage(job, 300_000);
    tab = await chrome.tabs.create({ url: chrome.runtime.getURL(`src/pages/print/print.html?job=${job}`), active: false });
    const info = await ready;
    target = { tabId: tab.id };
    onStatus?.("Printing to PDF…");
    await chrome.debugger.attach(target, "1.3");
    attached = true;
    const paper = PAPER[paperSize] || PAPER.A4;
    const footer = `<div style="font-size:8px;width:100%;text-align:center;color:#888;font-family:-apple-system,Helvetica,sans-serif;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>`;
    const { stream } = await send(target, "Page.printToPDF", {
      printBackground: true,
      paperWidth: paper.w,
      paperHeight: paper.h,
      marginTop: 0.75,
      marginBottom: 0.8,
      marginLeft: 0.75,
      marginRight: 0.75,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: footer,
      generateDocumentOutline: true,
      generateTaggedPDF: true,
      transferMode: "ReturnAsStream",
    });
    const chunks = [];
    for (;;) {
      const r = await send(target, "IO.read", { handle: stream, size: 4 * 1024 * 1024 });
      if (r.data) chunks.push(r.base64Encoded ? base64ToBytes(r.data) : new TextEncoder().encode(r.data));
      if (r.eof) break;
    }
    await send(target, "IO.close", { handle: stream });
    return { blob: new Blob(chunks, { type: "application/pdf" }), images: info.images, failedImages: info.failedImages };
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
    if (tab) await chrome.tabs.remove(tab.id).catch(() => {});
    await deleteJob(job).catch(() => {});
  }
}
