// Public configuration. Nothing here is secret: the Context.dev key lives on the server.
export const CONFIG = {
  // Deployed Web2Book API (Cloudflare Worker). Override for local development by
  // setting `apiBase` in chrome.storage.local (the e2e test does this).
  apiBase: "https://web2book-api.REPLACE_WITH_WORKERS_SUBDOMAIN.workers.dev",
  // OAuth client ID ("Web application" type) from Google Cloud Console.
  // Users email this address when they need more credits.
  contactEmail: "web2book@algostones.com",
  googleClientId: "791283436511-qqat0fvct4j3b97d5revch6jrrgp1fj7.apps.googleusercontent.com",
};
