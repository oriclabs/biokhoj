// Moving to khoj.biolang.dev: on the first visit, the watchlist, papers and
// settings come over from biolang.dev/biokhoj/, and the old copy is cleared.
// Both addresses are served from local files, so this runs offline.
// @ts-check
const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const { useStandInSources, samplePapers } = require("./fixtures");

const WEB = path.resolve(__dirname, "..", "..", "dist", "web");
const MOVED = path.resolve(__dirname, "..", "fixtures", "moved");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png" };

function serve(dir, prefix) {
  return (route) => {
    let rel = decodeURIComponent(new URL(route.request().url()).pathname).slice(prefix.length) || "index.html";
    if (rel.endsWith("/")) rel += "index.html";
    const file = path.join(dir, rel);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: "not found" });
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || "application/octet-stream", body: fs.readFileSync(file) });
  };
}

async function setUp(context) {
  await useStandInSources(context);
  // Registered after the stand-ins, so these win for the two addresses.
  await context.route("https://biolang.dev/biokhoj/**", serve(WEB, "/biokhoj/"));
  await context.route("https://biolang.dev/moved/**", serve(MOVED, "/moved/"));
  await context.route("https://biolang.dev/seed", (r) => r.fulfill({ status: 200, contentType: "text/html",
    body: '<!doctype html><script src="/biokhoj/vendor/dexie.min.js"></script><script src="/biokhoj/js/biokhoj-storage.js"></script>' }));
  await context.route("https://khoj.biolang.dev/**", serve(WEB, "/"));
  const old = await context.newPage();
  await old.goto("https://biolang.dev/seed");
  return old;
}

// What biolang.dev/biokhoj/ saved, written with BioKhoj's own storage code.
async function seedOld(old) {
  const [paper] = samplePapers();
  await old.evaluate(async (paper) => {
    const store = window.BioKhojStorage;
    store.init(window.Dexie);
    await store.addWatchlistEntity({ term: "TP53", type: "gene", lastChecked: Date.now() });
    await store.addPaper(paper);
    await store.saveSetting("onboarded", true);
    await store.saveSetting("onboardingDismissed", true);
    await store.saveSetting("theme", "light"); // the app keeps it here and mirrors it below
    localStorage.setItem("biokhoj-theme", "light");
    localStorage.setItem("vw-heatmap", "0"); // BioPeek's, not BioKhoj's
    await store.getDB().close();
  }, paper);
  return paper;
}

function oldState(old) {
  return old.evaluate(async () => ({
    keys: Object.keys(localStorage).sort(),
    databases: (await indexedDB.databases()).map((d) => d.name),
  }));
}

async function openNew(page) {
  await page.goto("https://khoj.biolang.dev/");
  await page.waitForFunction(() => window.BioKhojStorage && document.getElementById("feed-papers"));
  await page.waitForLoadState("networkidle");
}

test("the first visit brings the watchlist, papers and settings over, then clears the old copy", async ({ context }) => {
  const old = await setUp(context);
  const paper = await seedOld(old);
  const page = await context.newPage();
  await openNew(page);

  await expect(page.locator("#sidebar-watchlist")).toContainText("TP53");
  await expect(page.locator("#onboarding-card")).toBeHidden();
  const here = await page.evaluate(async (pmid) => {
    const store = window.BioKhojStorage;
    return {
      watchlist: (await store.getWatchlist()).map((e) => e.term),
      paper: !!(await store.getDB().papers.where("pmid").equals(pmid).first()),
      onboarded: await store.getSetting("onboarded"),
      theme: localStorage.getItem("biokhoj-theme"),
      flag: localStorage.getItem("moved-from-biolang-dev"),
      foreign: localStorage.getItem("vw-heatmap"),
    };
  }, paper.pmid);
  expect(here).toEqual({ watchlist: ["TP53"], paper: true, onboarded: true, theme: "light", flag: "1", foreign: null });
  expect(await oldState(old)).toEqual({ keys: ["vw-heatmap"], databases: [] });
});

test("a watchlist already started here is kept, and the old copy is left in place", async ({ context }) => {
  const old = await setUp(context);
  const page = await context.newPage();
  // Someone who started on the new address before the move could run:
  await page.route("https://khoj.biolang.dev/", (r) => r.fulfill({ status: 200, contentType: "text/html",
    body: '<!doctype html><script src="vendor/dexie.min.js"></script><script src="js/biokhoj-storage.js"></script>' }));
  await page.goto("https://khoj.biolang.dev/");
  await page.evaluate(async () => {
    const store = window.BioKhojStorage;
    store.init(window.Dexie);
    await store.addWatchlistEntity({ term: "BRCA1", type: "gene", lastChecked: Date.now() });
    await store.getDB().close();
  });
  await page.unroute("https://khoj.biolang.dev/");
  await seedOld(old);
  await openNew(page);
  const terms = await page.evaluate(async () => (await window.BioKhojStorage.getWatchlist()).map((e) => e.term));
  expect(terms).toEqual(["BRCA1"]);
  expect((await oldState(old)).databases).toEqual(["BioKhojDB"]);
});

test("if biolang.dev does not answer, the app still starts and tries again next time", async ({ context }) => {
  await useStandInSources(context);
  await context.route("https://khoj.biolang.dev/**", serve(WEB, "/"));
  await context.route("https://biolang.dev/**", (r) => r.abort());
  const page = await context.newPage();
  await openNew(page);
  await expect(page.locator("#feed-papers")).toBeAttached();
  expect(await page.evaluate(() => [localStorage.getItem("moved-from-biolang-dev"), localStorage.getItem("moved-from-biolang-dev-tries")]))
    .toEqual([null, "1"]);
});

test("a setting that cannot be saved here keeps the old copy", async ({ context }) => {
  const old = await setUp(context);
  await seedOld(old);
  const before = await oldState(old);
  // The browser refuses to save it, as when its storage is full.
  await context.addInitScript(() => {
    if (location.hostname !== "khoj.biolang.dev") return;
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === "biokhoj-theme") throw new DOMException("full", "QuotaExceededError");
      return save.call(this, k, v);
    };
  });
  const page = await context.newPage();
  await openNew(page);
  await expect(page.locator("#sidebar-watchlist")).toContainText("TP53");
  expect(await page.evaluate(() => localStorage.getItem("moved-from-biolang-dev"))).toBe(null);
  expect(await oldState(old)).toEqual(before);
});
