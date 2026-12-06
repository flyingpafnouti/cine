import { test, expect } from "@playwright/test";

const SUPABASE = "https://gnayyrrvlpgkdfifauuw.supabase.co/**";
const SESSION_KEY = "cine-scope-supabase-session-v1";
const user = { id: "user-1", email: "a@test.invalid" };

async function seedSession(page, expiresIn) {
  await page.addInitScript(([key, session]) => {
    if (!sessionStorage.getItem("seeded")) {
      localStorage.setItem(key, JSON.stringify(session));
      sessionStorage.setItem("seeded", "1");
    }
  }, [SESSION_KEY, {
    access_token: "old-token",
    refresh_token: "old-refresh",
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    user,
  }]);
}

function readSession(page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "null"), SESSION_KEY);
}

test("signed-in state is shown in the header without opening the lists", async ({ page }) => {
  await seedSession(page, 3600);
  await page.route(SUPABASE, (route) => route.fulfill({ contentType: "application/json", body: "[]" }));
  await page.goto("/");
  const badge = page.locator("#cloud-badge");
  await expect(badge).toHaveAttribute("data-state", "connected");
  await expect(badge).toHaveText("Connecté");
  await expect(page.locator("#cloud-account")).not.toBeVisible();
  await badge.click();
  await expect(page.locator("#cloud-account")).toBeVisible();
  await expect(page.locator(".cloud-user")).toContainText(user.email);
});

test("an unreachable server keeps the session instead of signing out", async ({ page }) => {
  await seedSession(page, -60);
  let online = false;
  await page.route(SUPABASE, (route) => {
    if (!online) return route.abort("internetdisconnected");
    const body = route.request().url().includes("/auth/v1/token")
      ? { access_token: "new-token", refresh_token: "new-refresh", expires_in: 3600, user }
      : [];
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto("/");
  const badge = page.locator("#cloud-badge");
  await expect(badge).toHaveAttribute("data-state", "offline");
  await expect(badge).toHaveText("Connecté · hors ligne");
  expect((await readSession(page))?.refresh_token).toBe("old-refresh");
  online = true;
  await page.locator("#lists-settings summary").click();
  await page.locator("#cloud-refresh").click();
  await expect(badge).toHaveAttribute("data-state", "connected");
  const session = await readSession(page);
  expect(session.refresh_token).toBe("new-refresh");
  expect(session.expires_at).toBeGreaterThan(Date.now() / 1000 + 3000);
});

test("a revoked refresh token signs out and shows the sign-in form", async ({ page }) => {
  await seedSession(page, -60);
  await page.route(SUPABASE, (route) => route.request().url().includes("/auth/v1/token")
    ? route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" }) })
    : route.fulfill({ contentType: "application/json", body: "[]" }));
  await page.goto("/");
  await expect(page.locator("#cloud-badge")).toHaveAttribute("data-state", "signed-out");
  expect(await readSession(page)).toBeNull();
  await page.locator("#lists-settings summary").click();
  await expect(page.locator("#cloud-email")).toBeVisible();
  await expect(page.locator("#cloud-status")).toContainText("Session expirée");
});

test("concurrent syncs refresh the token once and sign-out stays local", async ({ page }) => {
  await seedSession(page, -60);
  let refreshes = 0;
  let logoutUrl = null;
  await page.route(SUPABASE, async (route) => {
    const url = route.request().url();
    if (url.includes("/auth/v1/token")) {
      refreshes++;
      await new Promise((resolve) => setTimeout(resolve, 300));
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ access_token: "new-token", refresh_token: `new-refresh-${refreshes}`, expires_in: 3600, user }) });
    }
    if (url.includes("/auth/v1/logout")) {
      logoutUrl = url;
      return route.fulfill({ status: 204, body: "" });
    }
    return route.fulfill({ contentType: "application/json", body: "[]" });
  });
  await page.goto("/");
  await expect.poll(async () => (await readSession(page))?.refresh_token).toBe("new-refresh-1");
  await page.evaluate(async () => {
    const cloud = await import("./js/storage/cloud-lists.js?v=pwa-2");
    localStorage.setItem("cine-scope-supabase-session-v1", JSON.stringify({
      ...JSON.parse(localStorage.getItem("cine-scope-supabase-session-v1")), expires_at: 0,
    }));
    await Promise.all([cloud.validSession(), cloud.validSession(), cloud.validSession()]);
  });
  expect(refreshes).toBe(2); // one at start-up, one for the three concurrent calls
  await expect(page.locator("#cloud-badge")).toHaveAttribute("data-state", "connected");
  await page.locator("#lists-settings summary").click();
  await page.locator("#cloud-signout").click();
  await expect(page.locator("#cloud-badge")).toHaveAttribute("data-state", "signed-out");
  await expect(page.locator("#cloud-status")).toContainText("Déconnecté");
  expect(logoutUrl).toContain("scope=local");
});
