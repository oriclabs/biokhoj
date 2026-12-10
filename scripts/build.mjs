import { execFileSync } from "node:child_process";
import { cp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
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
await rm(path.join(dist, "web", "tailwind.css"));

// The web app's styles and libraries are served from its own origin, so a
// visit contacts no third party. Tailwind is compiled from the classes the
// app uses; Dexie and Chart.js are the pinned package builds, with licences.
const require = createRequire(import.meta.url);
execFileSync(process.execPath, [
  require.resolve("tailwindcss/lib/cli.js"),
  "-c", path.join(root, "tailwind.config.cjs"),
  "-i", path.join(src, "web", "tailwind.css"),
  "-o", path.join(dist, "web", "app.css"),
  "--minify"
], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
const vendor = path.join(dist, "web", "vendor");
const pkg = (name) => path.join(root, "node_modules", name);
await copyTree(path.join(pkg("dexie"), "dist", "dexie.min.js"), path.join(vendor, "dexie.min.js"));
await copyTree(path.join(pkg("dexie"), "LICENSE"), path.join(vendor, "dexie-LICENSE.txt"));
await copyTree(path.join(pkg("chart.js"), "dist", "chart.umd.min.js"), path.join(vendor, "chart.umd.min.js"));
await copyTree(path.join(pkg("chart.js"), "LICENSE.md"), path.join(vendor, "chart.js-LICENSE.md"));

for (const browser of ["chrome", "firefox", "edge"]) {
  const platform = browser === "edge" ? "chrome" : browser;
  const out = path.join(dist, "extension", browser);
  await copyTree(path.join(src, "extension", "common"), out);
  await copyTree(path.join(src, "extension", "platform", platform), out);
}

console.log("Built BioKhoj web, Chrome, Firefox, and Edge outputs in dist/");

