import { getSettings, saveSettings } from "../../shared/settings.js";
import { ContextDev } from "../../core/contextdev.js";

const $ = (id) => document.getElementById(id);
const status = (text, cls = "muted") => { $("status").textContent = text; $("status").className = cls; };

const s = await getSettings();
$("apiKey").value = s.apiKey;
$("concurrency").value = s.concurrency;
document.querySelector(`input[name=paperSize][value=${s.paperSize}]`).checked = true;

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const concurrency = Math.min(10, Math.max(1, parseInt($("concurrency").value, 10) || 4));
  await saveSettings({
    apiKey: $("apiKey").value.trim(),
    paperSize: document.querySelector("input[name=paperSize]:checked").value,
    concurrency,
  });
  $("concurrency").value = concurrency;
  status("Saved.", "muted");
});

$("test").addEventListener("click", async () => {
  status("Testing…");
  try {
    const meta = await new ContextDev($("apiKey").value.trim()).ping();
    status(`Key works. ${meta.credits_remaining ?? "?"} credits remaining.`);
  } catch (err) {
    status(err.message, "error");
  }
});
