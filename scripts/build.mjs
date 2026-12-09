import { cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "src");
const dist = path.join(root, "dist");

async function copyTree(from, to) {
  await mkdir(path.dirname(to), { recursive: true });
  await cp(from, to, { recursive: true });
}

await rm(dist, { recursive: true, force: true });
// src/web/js/biokhoj-core.js is the only copy of the core. The extension does
// not load it (its sidebar and background use biokhoj-shared.js), so it is not
// copied there; tests/repository.test.mjs fails if a second copy appears.
await copyTree(path.join(src, "web"), path.join(dist, "web"));

for (const browser of ["chrome", "firefox", "edge"]) {
  const platform = browser === "edge" ? "chrome" : browser;
  const out = path.join(dist, "extension", browser);
  await copyTree(path.join(src, "extension", "common"), out);
  await copyTree(path.join(src, "extension", "platform", platform), out);
}

console.log("Built BioKhoj web, Chrome, Firefox, and Edge outputs in dist/");

