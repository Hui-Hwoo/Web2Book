import { CONFIG } from "./config.js";

export const DEFAULTS = {
  paperSize: "A4", // "A4" | "Letter"
  concurrency: 4,
};

export async function getSettings() {
  const stored = await chrome.storage.local.get([...Object.keys(DEFAULTS), "apiBase"]);
  return { ...DEFAULTS, ...stored, apiBase: stored.apiBase || CONFIG.apiBase };
}

export async function saveSettings(patch) {
  await chrome.storage.local.set(patch);
}
