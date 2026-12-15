import { getSettings, saveSettings } from "../../shared/settings.js";
import { getSession, signIn, signOut } from "../../shared/auth.js";
import { Web2BookApi } from "../../core/api.js";

const $ = (id) => document.getElementById(id);

async function renderAccount() {
  let session = await getSession();
  if (session) {
    try { session.user = await (await Web2BookApi.create()).me(); } catch { session = await getSession(); }
  }
  $("signin").hidden = !!session;
  $("signout").hidden = !session;
  $("account-status").textContent = session
    ? `Signed in as ${session.user.email} · ${session.user.credits} credits left · ${session.user.used} used`
    : "Not signed in.";
}

$("signin").addEventListener("click", async () => {
  try { await signIn(); } catch (err) { $("account-status").textContent = err.message; return; }
  renderAccount();
});
$("signout").addEventListener("click", async () => { await signOut(); renderAccount(); });

const s = await getSettings();
$("concurrency").value = s.concurrency;
document.querySelector(`input[name=paperSize][value=${s.paperSize}]`).checked = true;

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const concurrency = Math.min(8, Math.max(1, parseInt($("concurrency").value, 10) || 4));
  await saveSettings({ paperSize: document.querySelector("input[name=paperSize]:checked").value, concurrency });
  $("concurrency").value = concurrency;
  $("status").textContent = "Saved.";
});

renderAccount();
