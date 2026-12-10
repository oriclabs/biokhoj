import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import test from "node:test";

test("build emits every supported target", async () => {
  await Promise.all(["web/index.html", "web/sw.js", "extension/chrome/manifest.json", "extension/firefox/manifest.json", "extension/edge/manifest.json"]
    .map(path => access(new URL(`../dist/${path}`, import.meta.url))));
});

test("browser packages use the same product version", async () => {
  const versions = await Promise.all(["chrome", "firefox", "edge"].map(async browser =>
    JSON.parse(await readFile(new URL(`../dist/extension/${browser}/manifest.json`, import.meta.url), "utf8")).version
  ));
  assert.deepEqual(new Set(versions), new Set(["1.1.0"]));
});

test("browser packages contain every runtime entry point", async () => {
  const files = ["background.js", "biokhoj-shared.js", "sidebar.html", "sidebar.js", "font-controls.js", "help.html", "icons/icon16.png", "icons/icon32.png", "icons/icon48.png", "icons/icon128.png"];
  await Promise.all(["chrome", "firefox", "edge"].flatMap(browser =>
    files.map(file => access(new URL(`../dist/extension/${browser}/${file}`, import.meta.url)))
  ));
});

const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

async function listFiles(dir) {
  const { readdir } = await import("node:fs/promises");
  const out = [];
  for (const entry of await readdir(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...await listFiles(rel));
    else out.push(rel);
  }
  return out;
}

test("biokhoj-core.js has one source and every built copy matches it", async () => {
  const sources = (await listFiles("src")).filter(f => f.endsWith("/biokhoj-core.js"));
  assert.deepEqual(sources, ["src/web/js/biokhoj-core.js"]);
  const source = await read(sources[0]);
  for (const copy of (await listFiles("dist")).filter(f => f.endsWith("/biokhoj-core.js"))) {
    assert.equal(await read(copy), source, `${copy} drifted from ${sources[0]}`);
  }
});

test("manifests name Oric Labs as author, carry no email, and link biolang.dev", async () => {
  for (const browser of ["chrome", "firefox", "edge"]) {
    const text = await read(`dist/extension/${browser}/manifest.json`);
    const manifest = JSON.parse(text);
    assert.equal(manifest.author, "Oric Labs", browser);
    // Firefox's add-on id has an email-like form by design; everything else must not
    const { browser_specific_settings, ...rest } = manifest;
    assert.doesNotMatch(JSON.stringify(rest), /[\w.+-]+@[\w-]+\.[\w.]+/, `${browser} manifest has an email address`);
    assert.equal(manifest.homepage_url, "https://khoj.biolang.dev/");
  }
});

test("no build output links to the old lang.bio domain", async () => {
  for (const file of (await listFiles("dist")).filter(f => /\.(html|js|json|webmanifest)$/.test(f))) {
    assert.doesNotMatch(await read(file), /https?:\/\/(www\.)?lang\.bio\b/, file);
  }
});

test("extension help screenshots are WebP and all present", async () => {
  for (const browser of ["chrome", "firefox", "edge"]) {
    const files = await listFiles(`dist/extension/${browser}`);
    assert.ok(!files.some(f => f.includes("/screenshots/") && f.endsWith(".png")), `${browser} still ships PNG screenshots`);
    const help = await read(`dist/extension/${browser}/help.html`);
    const images = [...help.matchAll(/<img src="([^"]+)"/g)].map(m => m[1]);
    assert.ok(images.length > 0);
    for (const src of images) {
      assert.match(src, /\.webp$/);
      await access(new URL(`../dist/extension/${browser}/${src}`, import.meta.url));
    }
  }
});

test("the shared helper script loads before the code that uses it", async () => {
  const sidebar = await read("dist/extension/chrome/sidebar.html");
  assert.ok(sidebar.indexOf('src="biokhoj-shared.js"') !== -1);
  assert.ok(sidebar.indexOf('src="biokhoj-shared.js"') < sidebar.indexOf('src="sidebar.js"'));
  const firefox = JSON.parse(await read("dist/extension/firefox/manifest.json"));
  assert.deepEqual(firefox.background.scripts, ["biokhoj-shared.js", "background.js"]);
  assert.match(await read("dist/extension/chrome/background.js"), /importScripts\("biokhoj-shared\.js"\)/);
  for (const browser of ["chrome", "firefox", "edge"]) {
    await access(new URL(`../dist/extension/${browser}/biokhoj-shared.js`, import.meta.url));
  }
});

// The icons users already have, from the live 1.0.0 store package. A new
// version must not change the product's icon by accident: if the change is
// meant, update these hashes in the same commit.
const STORE_ICONS = {
  "icons/icon16.png": "1626a8c45925ec32a444589539293a21c72bcc26cd717203316497760b4688d2",
  "icons/icon32.png": "9501a2d784b270b41c18f283d4b028ae8429c8e48c9feef5bca03c4a5aae9299",
  "icons/icon48.png": "06dbd2081b17f1f22f35cf34b27aa63d7c61b1aab62e3a9ba0a0697490103f1e",
  "icons/icon128.png": "7437e32859b62bb35eeac90c92296fa1aab1e00b40523cea56c32d094015a12f"
};

test("browser packages keep the published store icons", async () => {
  for (const browser of ["chrome", "firefox", "edge"]) {
    for (const [file, sha256] of Object.entries(STORE_ICONS)) {
      const bytes = await readFile(new URL(`../dist/extension/${browser}/${file}`, import.meta.url));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256, `${browser} ${file}`);
    }
  }
});

const PAGES = ["sidebar.html"];

test("extension pages take their version label from the manifest", async () => {
  for (const page of PAGES) {
    const html = await readFile(new URL(`../dist/extension/chrome/${page}`, import.meta.url), "utf8");
    assert.doesNotMatch(html, /(BioPeek|BioGist|BioKhoj)?\s*<span>v\d+\.\d+|\b(BioPeek|BioGist|BioKhoj) v\d+\.\d+/, page);
  }
});

test("the web app loads nothing from another site, and ships what it used to fetch", async () => {
  const html = await readFile(new URL("../dist/web/index.html", import.meta.url), "utf8");
  const remote = /<(?:script|link|img|iframe)\b[^>]*\b(?:src|href)=["']https?:|@import\s+url\(\s*["']?https?:/i;
  assert.equal(html.match(remote), null);
  for (const file of ["app.css", "vendor/dexie.min.js", "vendor/dexie-LICENSE.txt", "vendor/chart.umd.min.js", "vendor/chart.js-LICENSE.md"]) {
    await access(new URL(`../dist/web/${file}`, import.meta.url));
  }
  // Compiled Tailwind has the app's own colours and the class-based dark mode.
  const css = await readFile(new URL("../dist/web/app.css", import.meta.url), "utf8");
  assert.match(css, /saffron-400/);
  assert.match(css, /\.dark /);
  // The service worker caches the local copies for offline use.
  const sw = await readFile(new URL("../dist/web/sw.js", import.meta.url), "utf8");
  for (const file of ["./app.css", "./vendor/dexie.min.js", "./vendor/chart.umd.min.js"]) assert.ok(sw.includes(`'${file}'`), file);
});

test("the web app brings data over from biolang.dev before it starts, and keeps the mover offline", async () => {
  const html = await readFile(new URL("../dist/web/index.html", import.meta.url), "utf8");
  const mover = html.indexOf('src="js/move-from-biolang-dev.js"');
  assert.ok(mover > 0 && mover < html.indexOf('src="app.js"'));
  const app = await readFile(new URL("../dist/web/app.js", import.meta.url), "utf8");
  const start = app.indexOf("document.addEventListener('DOMContentLoaded'");
  assert.ok(app.indexOf("BiolangMove.run()", start) < app.indexOf("store.", start), "the move must run before the app touches storage");
  const sw = await readFile(new URL("../dist/web/sw.js", import.meta.url), "utf8");
  assert.ok(sw.includes("'./js/move-from-biolang-dev.js'"));
});
