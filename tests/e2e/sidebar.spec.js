// BioKhoj extension sidebar: layout and readability at side-panel widths in
// both themes, and a watch-and-check round trip through the real background
// script.
// @ts-check
const { test, expect } = require("@playwright/test");
const { useStandInSources, openSidebar, pageProblems, settle } = require("./fixtures");

const now = Date.now();
const STORAGE = {
  biokhoj_onboarded: true,
  biokhoj_watchlist: [
    { name: "TP53", type: "gene", priority: 3, addedAt: now, lastChecked: now },
    { name: "BRCA1", type: "gene", priority: 3, addedAt: now, lastChecked: now },
    { name: "immune checkpoint blockade", type: "topic", priority: 3, addedAt: now, lastChecked: now },
  ],
  biokhoj_papers: [
    { pmid: "38000001", title: "TP53 and BRCA1 co-loss drives homologous recombination deficiency in ovarian cancer", journal: "Nature", date: "2026 Dec 1", authors: "Okafor N, Li W, Smith J", entity: "TP53", entityType: "gene", signalScore: 86, read: false, fetchedAt: now },
    { pmid: "38000003", title: "BRCA1 foci predict PARP inhibitor response", journal: "Nucleic Acids Research", date: "2026 Dec 3", authors: "Okafor N, Li W", entity: "BRCA1", entityType: "gene", signalScore: 41, read: true, fetchedAt: now - 3600_000 },
  ],
};
const TABS = ["recent", "watch", "search", "trends"];

for (const width of [320, 400]) {
  for (const theme of ["dark", "light"]) {
    test(`${width}px wide, ${theme} theme: every tab fits, is readable and has usable controls`, async ({ page, context }) => {
      await useStandInSources(context);
      await openSidebar(page, { width, storage: { ...STORAGE, biokhoj_settings: { theme } } });
      await settle(page);
      await expect(page.locator("body")).toHaveClass(theme === "light" ? /light-theme/ : /^(?!.*light-theme)/);
      await expect(page.locator("text=TP53 and BRCA1 co-loss")).toBeVisible();

      const problems = {};
      for (const tab of TABS) {
        await page.locator(`#sidebar-tabs [data-tab="${tab}"]`).click();
        await page.waitForTimeout(200);
        const found = await page.evaluate(pageProblems);
        if (found.length) problems[tab] = found;
      }
      expect(problems).toEqual({});
    });
  }
}

test("watching an entity and checking now lists its papers once", async ({ page, context }) => {
  await useStandInSources(context);
  await openSidebar(page, { storage: { biokhoj_onboarded: true } });
  await page.locator("#sidebar-tabs [data-tab=\"watch\"]").click();
  await page.locator("#add-input").fill("TP53");
  await page.locator("#btn-add").click();
  await expect(page.locator("#panel-watch")).toContainText("TP53");

  await page.locator("#btn-refresh").click();
  await page.locator("#sidebar-tabs [data-tab=\"recent\"]").click();
  await expect(page.getByText("TP53 reactivation restores apoptosis")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("TP53 and BRCA1 co-loss")).toHaveCount(1);
});
