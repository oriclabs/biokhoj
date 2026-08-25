import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

test("build emits every supported target", async () => {
  await Promise.all(["web/index.html", "web/sw.js", "extension/chrome/manifest.json", "extension/firefox/manifest.json", "extension/edge/manifest.json"]
    .map(path => access(new URL(`../dist/${path}`, import.meta.url))));
});

test("browser packages use the same product version", async () => {
  const versions = await Promise.all(["chrome", "firefox", "edge"].map(async browser =>
    JSON.parse(await readFile(new URL(`../dist/extension/${browser}/manifest.json`, import.meta.url), "utf8")).version
  ));
  assert.deepEqual(new Set(versions), new Set(["1.0.0"]));
});

test("browser packages contain every runtime entry point", async () => {
  const files = ["background.js", "sidebar.html", "sidebar.js", "font-controls.js", "help.html", "icons/icon16.png", "icons/icon32.png", "icons/icon48.png", "icons/icon128.png"];
  await Promise.all(["chrome", "firefox", "edge"].flatMap(browser =>
    files.map(file => access(new URL(`../dist/extension/${browser}/${file}`, import.meta.url)))
  ));
});
