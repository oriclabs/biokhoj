// BioKhoj web app: layout and readability of every tab, with data in it, at
// desktop, tablet and phone widths, in both themes.
// @ts-check
const { test, expect } = require("@playwright/test");
const { useStandInSources, openApp, seedApp, samplePapers, openTab, pageProblems, settle } = require("./fixtures");

const SIZES = {
  desktop: { width: 1280, height: 860 },
  tablet: { width: 768, height: 1024 },
  phone: { width: 375, height: 760 },
};
const TABS = ["feed", "discover", "watchlist", "trends", "reading-list", "settings"];

for (const [size, viewport] of Object.entries(SIZES)) {
  for (const theme of ["dark", "light"]) {
    test(`${size}, ${theme} theme: every tab fits, is readable and has usable controls`, async ({ page, context }) => {
      await page.setViewportSize(viewport);
      await useStandInSources(context);
      await openApp(page);
      await seedApp(page, { entities: ["TP53", "BRCA1", "immune checkpoint"], papers: samplePapers(), settings: { theme } });
      await settle(page);
      await expect(page.locator("html")).toHaveClass(theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/);

      const problems = {};
      for (const tab of TABS) {
        await openTab(page, tab);
        await expect(page.locator(`#tab-${tab}`)).toBeVisible();
        const found = await page.evaluate(pageProblems);
        if (found.length) problems[tab] = found;
      }
      expect(problems).toEqual({});
    });
  }
}

test("first run: the empty feed fits on a phone and points to the watchlist", async ({ page, context }) => {
  await page.setViewportSize(SIZES.phone);
  await useStandInSources(context);
  await openApp(page);
  await settle(page);
  await expect(page.getByRole("heading", { name: "Your feed is empty" })).toBeVisible();
  expect(await page.evaluate(pageProblems)).toEqual([]);
  await page.getByRole("button", { name: "Set up watchlist" }).click();
  await expect(page.locator("#add-entity-input")).toBeVisible();
});
