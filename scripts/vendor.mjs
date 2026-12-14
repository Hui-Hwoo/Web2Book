// Copies the browser builds of third-party libraries into vendor/ so the
// extension can load them without a bundler. Run after `npm install`.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = [
  ["node_modules/turndown/lib/turndown.browser.es.js", "vendor/turndown.es.js"],
  ["node_modules/turndown-plugin-gfm/lib/turndown-plugin-gfm.browser.es.js", "vendor/turndown-plugin-gfm.es.js"],
  ["node_modules/jszip/dist/jszip.min.js", "vendor/jszip.min.js"],
];
mkdirSync(join(root, "vendor"), { recursive: true });
for (const [from, to] of files) {
  copyFileSync(join(root, from), join(root, to));
  console.log(`vendored ${to}`);
}
