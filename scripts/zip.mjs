// Packages the extension into dist/web2book-<version>.zip for the Chrome Web Store.
import JSZip from "jszip";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
const zip = new JSZip();
function add(path) {
  const full = join(root, path);
  if (statSync(full).isDirectory()) for (const f of readdirSync(full)) add(join(path, f));
  else zip.file(relative(root, full), readFileSync(full));
}
["src", "vendor", "icons"].forEach(add);
// The Web Store assigns its own key; uploading one is rejected.
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
delete manifest.key;
zip.file("manifest.json", JSON.stringify(manifest, null, 2));
mkdirSync(join(root, "dist"), { recursive: true });
const out = join(root, "dist", `web2book-${version}.zip`);
writeFileSync(out, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
console.log(`wrote ${relative(root, out)}`);
