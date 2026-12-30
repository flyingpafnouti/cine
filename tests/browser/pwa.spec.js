import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname } from "node:path";
import { test, expect } from "@playwright/test";

test.use({ serviceWorkers: "allow" });

test("reopens offline with the catalogue after a single visit", async ({ page, context }) => {
  const datasets = JSON.parse(readFileSync("data/datasets.json", "utf8"));
  const cachedDataFiles = datasets.length + 2; // datasets.json and locations-enriched.json
  await page.goto("/");
  await expect(page.locator("#table-view tbody tr")).toHaveCount(250, { timeout: 15000 });
  await expect
    .poll(
      () => page.evaluate(async () => (await caches.keys()).length && (await caches.has("cinescope-v1")) && (await (await caches.open("cinescope-v1")).keys()).filter((r) => new URL(r.url).pathname.startsWith("/data/")).length),
      { timeout: 30000 },
    )
    .toBe(cachedDataFiles);
  await context.setOffline(true);
  // Leaflet may survive in the HTTP cache, which an installed app cannot rely on.
  await page.route("https://unpkg.com/**", (route) => route.abort());
  await page.reload();
  await expect(page.locator("#table-view tbody tr")).toHaveCount(250, { timeout: 30000 });
  await page.locator("#search").fill("matrix");
  await expect(page.locator("#table-view .title-button").first()).toContainText(/matrix/i, { timeout: 15000 });
  await page.locator("#view-map").click();
  await expect(page.getByText("La carte nécessite une connexion internet.")).toBeVisible();
});

test("starts without the network, then applies a complete new release at the next launch", async ({ page }) => {
  const types = { ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
  const changed = new Map();
  const requested = [];
  const read = (path) => changed.get(path) ?? readFileSync("." + path);
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://x").pathname.replace(/\/$/, "/index.html");
    requested.push(path);
    try {
      const body = read(path);
      response.setHeader("Content-Type", types[extname(path)] ?? "text/html");
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const open = async () => {
    await page.goto(url);
    await expect(page.locator("#table-view tbody tr")).toHaveCount(250, { timeout: 15000 });
  };
  const shells = () => page.evaluate(async () => (await caches.keys()).filter((name) => name.includes("shell")));
  try {
    await open();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    const [first] = await shells();
    requested.length = 0;
    await open();
    expect(requested.filter((path) => path.startsWith("/js/") || path === "/index.html")).toEqual([]);

    // Half-deployed release: new sw.js, but the page is still the old one.
    const worker = readFileSync("sw.js", "utf8");
    const html = readFileSync("index.html", "utf8").replace("<title>", "<title>Nouveau ");
    const hash = createHash("sha256");
    for (const [, file] of worker.match(/const SHELL_FILES = \[([^\]]*)\]/)[1].matchAll(/"([^"]+)"/g))
      hash.update(file === "./" ? html : readFileSync(file));
    changed.set("/sw.js", worker.replace(/(const SHELL_VERSION = ")[^"]*/, "$1" + hash.digest("hex")));
    requested.length = 0;
    await open();
    await expect.poll(() => requested.includes("/js/worker.js")).toBe(true);
    await page.waitForTimeout(1000);
    expect(await shells()).toEqual([first]);

    // Complete release: installed in the background, visible at the following launch.
    changed.set("/index.html", html);
    await open();
    await expect(page).not.toHaveTitle(/Nouveau/);
    await expect.poll(async () => (await shells()).includes(first), { timeout: 15000 }).toBe(false);
    await open();
    await expect(page).toHaveTitle(/Nouveau/);
  } finally {
    await page.close();
    server.close();
  }
});
