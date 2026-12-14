export const DEFAULTS = {
  apiKey: "",
  paperSize: "A4", // "A4" | "Letter"
  concurrency: 4,
};

export async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

export async function saveSettings(patch) {
  await chrome.storage.local.set(patch);
}
