// Clicking the toolbar icon opens the Web2Book builder page next to the
// current tab. The builder runs the whole job, so closing a popup can't
// interrupt it.
chrome.action.onClicked.addListener((tab) => {
  const url = new URL(chrome.runtime.getURL("src/pages/builder/builder.html"));
  url.searchParams.set("url", tab.url || "");
  if (tab.id !== undefined) url.searchParams.set("tabId", String(tab.id));
  chrome.tabs.create({ url: url.href, index: tab.index + 1, openerTabId: tab.id });
});
