import { test, expect } from "@playwright/test";
import { catalogCount, filmCount } from "./catalog-helpers.js";

// Holds the datasets back, as if the catalogue took a long time to prepare.
async function reopenSlowly(page) {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route("**/data/source/**", async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  return release;
}
const rows = (page) => page.locator("#table-view tbody tr");

test("the saved list shows at once and stays in place when the catalogue is ready", async ({ page }) => {
  await page.goto("/");
  const count = await catalogCount(page);
  const first = await rows(page).first().textContent();
  const release = await reopenSlowly(page);
  await expect(rows(page)).toHaveCount(250, { timeout: 3000 });
  expect(await rows(page).first().textContent()).toBe(first);
  await expect(page.locator("#result-count")).toHaveText(filmCount(count));

  // A favourite is applied immediately, and a film page opens as soon as possible.
  await rows(page).first().locator(".favorite-button").click();
  await expect(rows(page).first().locator(".favorite-button")).toHaveAttribute("aria-pressed", "true");
  await rows(page).first().evaluate((row) => (row.dataset.kept = "yes"));
  await rows(page).first().locator(".title-button").click();
  await expect(page.locator("#modal")).not.toBeVisible();
  release();
  await expect(page.locator("#modal")).toBeVisible({ timeout: 20000 });
  await expect(page.locator("#modal")).toContainText("Synopsis");
  await expect(rows(page).first()).toHaveAttribute("data-kept", "yes");
});

test("a search typed before the catalogue is ready is kept and applied", async ({ page }) => {
  await page.goto("/");
  await catalogCount(page);
  const release = await reopenSlowly(page);
  await expect(rows(page)).toHaveCount(250, { timeout: 3000 });
  await page.locator("#search").fill("matrix");
  await expect(page.locator("#notice")).toContainText("Préparation du catalogue");
  release();
  await expect(page.locator("#table-view .title-button").first()).toContainText(/matrix/i, { timeout: 20000 });
  await expect(page.locator("#search")).toHaveValue("matrix");
  await expect(page.locator("#notice")).toHaveText("");
  // The filtered list must not become the page shown at the next launch.
  const total = await page.evaluate(() => JSON.parse(localStorage.getItem("cine-scope-first-page-v1")).data.total);
  expect(total).toBeGreaterThan(80000);
});

test("an outdated or damaged saved list is replaced", async ({ page }) => {
  await page.goto("/");
  const count = await catalogCount(page);
  await page.evaluate(() => {
    const key = "cine-scope-first-page-v1";
    const saved = JSON.parse(localStorage.getItem(key));
    saved.data.rows[0].title = "Ancien titre";
    saved.data.total = 12;
    localStorage.setItem(key, JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.locator("#result-count")).toHaveText(filmCount(count), { timeout: 20000 });
  await expect(rows(page).first()).not.toContainText("Ancien titre");
  await page.evaluate(() => localStorage.setItem("cine-scope-first-page-v1", '{"data":{"rows":[{}]},"summary":{"genres":[],"countries":[]}}'));
  await page.reload();
  await expect(page.locator("#result-count")).toHaveText(filmCount(count), { timeout: 20000 });
});

test("the saved list is dropped when no dataset can be loaded", async ({ page }) => {
  await page.goto("/");
  await catalogCount(page);
  await page.route("**/data/source/**", (route) => route.abort());
  await page.reload();
  await expect(page.locator("#dataset-status")).toHaveText("Aucun dataset chargé", { timeout: 20000 });
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator("#notice")).toContainText("Datasets locaux absents");
});
