import { test, expect } from "@playwright/test";
import { createHarness, restrictBrowser, fixturePassword } from "../../scripts/workers-browser-harness.mjs";

// A normal phone browser: headless Chrome announces itself and is (rightly) treated as a bot.
const phone = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const isBeacon = (response) => new URL(response.url()).pathname === "/api/catalog/seen";

test("a page view is counted once, a bot is not, the admin is not, and /admin/visitas shows it", async ({ browser }) => {
  const h = await createHarness();
  const context = await browser.newContext({ viewport: { width: 390, height: 740 }, userAgent: phone });
  const total = async () => Number((await h.db.prepare("SELECT COALESCE(SUM(views),0) AS n FROM visit_counts WHERE dim='total'").first()).n);
  try {
    await restrictBrowser(context, h.baseURL);
    const page = await context.newPage();
    const sent = [];
    page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/catalog/seen") sent.push(request.postDataJSON()); });

    const first = page.waitForResponse(isBeacon);
    await page.goto(h.baseURL + "/producto/synthetic-visible", { waitUntil: "load" });
    expect((await first).status()).toBe(204);
    await expect.poll(total).toBe(1);
    expect(sent).toEqual([{ p: "/producto/synthetic-visible", r: "", w: 390 }]);
    // Only the path, referrer host and width leave the browser; no cookie is set.
    expect((await context.cookies()).length).toBe(0);

    // A second view of the same page by the same visitor: views 2, visitors still 1.
    const again = page.waitForResponse(isBeacon);
    await page.reload({ waitUntil: "load" });
    await again;
    await expect.poll(total).toBe(2);
    const row = await h.db.prepare("SELECT views, visitors FROM visit_counts WHERE dim='total'").first();
    expect(row).toEqual({ views: 2, visitors: 1 });
    expect(sent.length).toBe(2);

    // A bot posting the same beacon is answered 204 and not counted.
    const bot = await fetch(h.baseURL + "/api/catalog/seen", {
      method: "POST",
      headers: { origin: h.baseURL, "content-type": "application/json", "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" },
      body: JSON.stringify({ p: "/", r: "", w: 1024 }),
    });
    expect(bot.status).toBe(204);
    expect(await total()).toBe(2);
    // (Cross-origin 403 is covered in tests/workers/visit-stats.test.mjs: this harness rewrites Origin.)

    // The owner opens the panel: no beacon from /admin, and the page shows the counts.
    await page.goto(h.baseURL + "/admin/login", { waitUntil: "networkidle" });
    await page.getByTestId("admin-login-email").fill("owner@fixture.invalid");
    await page.getByTestId("admin-login-password").fill(fixturePassword);
    await page.getByTestId("admin-login-submit").click();
    await page.waitForURL((url) => url.pathname !== "/admin/login");
    await page.goto(h.baseURL + "/admin/visitas?dias=7", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Visitas", level: 1 })).toBeVisible();
    await expect(page.locator("dt", { hasText: "Páginas vistas" }).locator("+ dd")).toHaveText("2");
    await expect(page.locator("dt", { hasText: "Visitantes (suma de cada día)" }).locator("+ dd")).toHaveText("1");
    await expect(page.getByRole("link", { name: "Synthetic visible" }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Descargar la tabla diaria (CSV)" })).toHaveAttribute("href", /^data:text\/csv/);
    expect(await total()).toBe(2);
    expect(sent.length).toBe(2);

    // The privacy page carries the sentence about this counting.
    await page.goto(h.baseURL + "/privacidad", { waitUntil: "load" });
    await expect(page.getByText("Contamos las visitas nosotros mismos")).toBeVisible();
  } finally {
    await context.close();
    await h.close();
  }
});

test("the encargado sees /admin/visitas, the vendedor does not", async ({ browser }) => {
  const h = await createHarness();
  try {
    for (const [role, allowed] of [["staff", true], ["vendedor", false]]) {
      const context = await browser.newContext({ userAgent: phone });
      await restrictBrowser(context, h.baseURL);
      const page = await context.newPage();
      await page.goto(h.baseURL + "/admin/login", { waitUntil: "networkidle" });
      await page.getByTestId("admin-login-email").fill(role + "@fixture.invalid");
      await page.getByTestId("admin-login-password").fill(fixturePassword);
      await page.getByTestId("admin-login-submit").click();
      await page.waitForURL((url) => url.pathname !== "/admin/login");
      await page.goto(h.baseURL + "/admin/visitas", { waitUntil: "networkidle" });
      if (allowed) await expect(page.getByRole("heading", { name: "Visitas", level: 1 })).toBeVisible();
      else expect(new URL(page.url()).pathname).not.toBe("/admin/visitas");
      await context.close();
    }
  } finally {
    await h.close();
  }
});
