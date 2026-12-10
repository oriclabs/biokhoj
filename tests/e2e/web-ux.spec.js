// BioKhoj web app: what a reader does and what they should see.
// @ts-check
const { test, expect } = require("@playwright/test");
const { useStandInSources, openApp, seedApp, samplePapers, openTab, pageProblems, settle } = require("./fixtures");

const card = (page, pmid) => page.locator(`#feed-papers > [data-pmid="${pmid}"]`);
const storedPmids = (page) => page.evaluate(async () => (await window.BioKhojStorage.getAllPapers()).map((p) => p.pmid));

async function addEntity(page, term) {
  await openTab(page, "watchlist");
  await page.locator("#add-entity-input").fill(term);
  await page.locator("#add-entity-input").press("Enter");
}

test("adding an entity lists it once and fetches its papers straight away", async ({ page, context }) => {
  await useStandInSources(context);
  await openApp(page);
  await addEntity(page, "TP53");
  await expect(page.locator("#watchlist-entities")).toContainText("TP53");

  await openTab(page, "feed");
  await expect(card(page, "38000001")).toBeVisible();
  await expect(card(page, "38000002")).toBeVisible();

  // The same term again, in other capitals, is not a second entity.
  await addEntity(page, "tp53");
  await expect(page.getByText("TP53 is already on your watchlist.")).toBeVisible();
  expect(await page.evaluate(() => window.BioKhojStorage.getWatchlistCount())).toBe(1);
});

test("an entity added to a watchlist that already has papers is checked at once", async ({ page, context }) => {
  await useStandInSources(context);
  await openApp(page);
  await seedApp(page, { entities: ["TP53"], papers: samplePapers().filter((p) => p.pmid === "38000002") });
  await addEntity(page, "immune checkpoint");
  await openTab(page, "feed");
  await expect(card(page, "38000004")).toBeVisible();
});

test("a paper found for two entities is shown once, with both", async ({ page, context }) => {
  await useStandInSources(context);
  await openApp(page);
  await addEntity(page, "TP53");
  await expect(page.locator("#watchlist-entities")).toContainText("TP53");
  await addEntity(page, "BRCA1");
  await openTab(page, "feed");
  await expect(card(page, "38000003")).toBeVisible();

  await expect(card(page, "38000001")).toHaveCount(1);
  await expect(card(page, "38000001").locator(".chip")).toHaveText(["TP53", "BRCA1"]);

  // Multi-entity shows papers that match more than one entity.
  await page.locator("#comention-filter-btn").click();
  await expect(page.locator("#comention-filter-btn")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#feed-papers > [data-pmid]")).toHaveCount(1);
  await expect(card(page, "38000001")).toBeVisible();
});

test("overlapping checks search once and store each paper once", async ({ page, context }) => {
  const sources = await useStandInSources(context, { delayMs: 200 });
  await openApp(page);
  await seedApp(page, { entities: ["TP53", "BRCA1"] });
  sources.pubmed.length = 0;

  // The refresh button pressed three times in quick succession, while it
  // spins (force: Playwright would otherwise wait for the spin to stop).
  const refresh = page.locator("#sidebar-refresh-btn");
  await refresh.click();
  await refresh.click({ force: true });
  await refresh.click({ force: true });
  await expect(card(page, "38000003")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#sidebar-refresh-btn")).not.toHaveClass(/animate-spin/, { timeout: 20_000 });

  const pmids = await storedPmids(page);
  expect(pmids.sort()).toEqual(["38000001", "38000002", "38000003"]);
  const searches = sources.pubmed.filter((q) => q.startsWith("esearch.fcgi") && q.includes("db=pubmed"));
  expect(searches).toHaveLength(2);
});

test("while a check runs, the feed says so instead of asking for one", async ({ page, context }) => {
  await useStandInSources(context, { delayMs: 1500 });
  await openApp(page);
  await seedApp(page, { entities: ["TP53"] });
  await page.locator("#feed-empty").getByRole("button", { name: "Check PubMed now" }).click();
  await expect(page.getByRole("heading", { name: "Checking PubMed…" })).toBeVisible();
  await expect(page.getByText("Click refresh")).toHaveCount(0);
  await expect(card(page, "38000002")).toBeVisible({ timeout: 20_000 });
});

test("abstracts show text, not PubMed's markup or character codes", async ({ page, context }) => {
  await useStandInSources(context);
  await openApp(page);
  await addEntity(page, "immune checkpoint");
  await openTab(page, "feed");
  const text = await card(page, "38000004").locator(".abstract-preview").textContent();
  expect(text).toContain("T cell and B cell");
  expect(text).toContain("compared in vivo with ex vivo results & outcomes (p < 0.05).");
  expect(text).not.toMatch(/&#x|&lt;|&amp;|<\/?i>/);
});

test("a paper an earlier version stored twice is merged when the app opens", async ({ page, context }) => {
  await useStandInSources(context);
  await openApp(page);
  const [paper] = samplePapers();
  await seedApp(page, {
    entities: ["TP53", "BRCA1"],
    papers: [
      { ...paper, matchedEntities: ["TP53"], saved: false, savedAt: null },
      { ...paper, matchedEntities: ["BRCA1"], saved: true, savedAt: Date.now() },
    ],
  });
  expect(await storedPmids(page)).toEqual([paper.pmid]);
  await expect(card(page, paper.pmid)).toHaveCount(1);
  await expect(card(page, paper.pmid).locator(".chip")).toHaveText(["TP53", "BRCA1"]);
  await expect(card(page, paper.pmid).locator('[data-action="save"]')).toHaveAttribute("aria-pressed", "true");
});

test("when the search or filters hide every paper, the feed says so and can show them again", async ({ page, context }) => {
  await useStandInSources(context);
  await openApp(page);
  await seedApp(page, { entities: ["TP53", "BRCA1", "immune checkpoint"], papers: samplePapers() });
  await expect(page.locator("#feed-papers > [data-pmid]")).toHaveCount(4);

  await page.locator("#feed-highsignal-filter-btn").click();
  await expect(page.locator("#feed-highsignal-filter-btn")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#feed-papers > [data-pmid]")).toHaveCount(2);

  await page.locator("#global-search").fill("no such paper");
  await expect(page.getByRole("heading", { name: "No papers match" })).toBeVisible();
  await page.getByRole("button", { name: "Show all papers" }).click();
  await expect(page.locator("#feed-papers > [data-pmid]")).toHaveCount(4);
  await expect(page.locator("#global-search")).toHaveValue("");
  await expect(page.locator("#feed-highsignal-filter-btn")).toHaveAttribute("aria-pressed", "false");
});

test("on a phone the search box is there, and typing on another tab opens the feed", async ({ page, context }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  await useStandInSources(context);
  await openApp(page);
  await seedApp(page, { entities: ["TP53", "BRCA1", "immune checkpoint"], papers: samplePapers() });
  await openTab(page, "watchlist");
  const search = page.getByRole("searchbox", { name: "Search your feed" });
  await expect(search).toBeVisible();
  await search.fill("PARP");
  await expect(page.locator("#tab-feed")).toBeVisible();
  await expect(page.locator("#feed-papers > [data-pmid]")).toHaveCount(1);
  await expect(card(page, "38000003")).toBeVisible();
  await expect(page.locator('#mobile-tabs [data-tab="feed"]')).toHaveAttribute("aria-current", "page");
});

test("a saved paper is in the reading list, and stays there after a reload", async ({ page, context }) => {
  await useStandInSources(context);
  await openApp(page);
  await seedApp(page, { entities: ["BRCA1"], papers: samplePapers().map((p) => ({ ...p, saved: false, savedAt: null })) });
  const save = card(page, "38000003").locator('[data-action="save"]');
  await expect(save).toHaveAttribute("aria-pressed", "false");
  await save.click();
  await expect(card(page, "38000003").locator('[data-action="save"]')).toHaveAttribute("aria-pressed", "true");

  await openTab(page, "reading-list");
  await expect(page.locator('#reading-list-papers [data-pmid="38000003"]').first()).toBeVisible();
  await openApp(page);
  await openTab(page, "reading-list");
  await expect(page.locator('#reading-list-papers [data-pmid="38000003"]').first()).toBeVisible();
});

test("the chosen theme is kept, and a light page does not start dark", async ({ page, context }) => {
  await useStandInSources(context);
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => { window.__classAtLoad = document.documentElement.className; }, { once: true, capture: true });
  });
  await openApp(page);
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await page.locator("#theme-toggle-btn").click();
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);

  await openApp(page);
  expect(await page.evaluate(() => window.__classAtLoad)).not.toMatch(/\bdark\b/);
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
});

test("keyboard: / goes to search, and an abstract opens with Enter", async ({ page, context }) => {
  await useStandInSources(context);
  await openApp(page);
  await seedApp(page, { entities: ["TP53"], papers: samplePapers() });
  await page.locator("body").press("/");
  await expect(page.locator("#global-search")).toBeFocused();
  await page.keyboard.press("Escape");

  const more = card(page, "38000002").getByRole("button", { name: "more" });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(card(page, "38000002").locator(".abstract-full")).toBeVisible();
  await expect(page.locator('#desktop-tabs [data-tab="feed"]')).toHaveAttribute("aria-current", "page");
});

test("a score stored wrongly is corrected, and the score says what it is made of", async ({ page, context }) => {
  await useStandInSources(context);
  await openApp(page);
  const papers = samplePapers();
  // An earlier catch-up check stored 50 beside the scorer's real parts.
  papers[2].signalScore = 50;
  papers[2].signalBreakdown = { recency: 20, citation_velocity: 0, journal_tier: 10, co_mention_novelty: 0, entity_match_count: 3, author_reputation: 0 };
  await seedApp(page, { entities: ["BRCA1"], papers });

  const badge = card(page, "38000003").locator(".signal-badge");
  await expect(badge).toContainText("33");
  await expect(badge).toHaveAccessibleName("Signal 33 of 100: published recently, journal, mentions your watched topics. Show why.");

  await badge.click();
  const popover = page.locator("#signal-popover");
  await expect(popover).toBeVisible();
  await expect(popover).toContainText("How likely this paper is to matter to you, out of 100");
  await expect(popover).toContainText("Journal10 of 15");
  await expect(popover).toContainText("Published recently20 of 25");
  await expect(popover).toContainText("Signal33");
  await settle(page);
  expect(await page.evaluate(pageProblems)).toEqual([]);

  // Papers with no breakdown keep their score.
  await expect(card(page, "38000001").locator(".signal-badge")).toContainText("86");
});

test("opening the app contacts no site but the paper sources", async ({ page, context }) => {
  const log = await useStandInSources(context);
  await openApp(page);
  await settle(page);
  expect(log.refused).toEqual([]);
  // Styles and charts still work from the local copies.
  expect(await page.evaluate(() => typeof window.Dexie === "function" && typeof window.Chart === "function")).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).not.toMatch(/Inter/);
  const hiddenWorks = await page.evaluate(() => { const d = document.createElement("div"); d.className = "hidden"; document.body.appendChild(d); const v = getComputedStyle(d).display; d.remove(); return v; });
  expect(hiddenWorks).toBe("none");
});
