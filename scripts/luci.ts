import { chromium } from "playwright";
import assert from "node:assert/strict";

// Fixed port of the disposable QEMU guest. Never point at a live LuCI instance.
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(30000);
  await page.goto(
    "http://127.0.0.1:8057/cgi-bin/luci/admin/services/podkop-hub",
  );
  await page.locator("input[type=password]").press("Enter");
  await page.locator("#podkop-hub .row .name").first().waitFor();
  const count = await page.locator(".row input:checked").count();
  assert.equal(count, 1);
  await page.getByText("Subscriptions", { exact: true }).click();
  const trial = page.locator(".collection").filter({ hasText: "Trial" });
  await trial.locator("summary").click();
  await trial.getByText("Select servers", { exact: true }).click();
  await page.getByRole("switch").click();
  await page.locator("footer .primary").click();
  await page.getByText("Apply +1", { exact: true }).click();
  await page.locator(".trial").waitFor();
  await page.locator(".row input:checked").nth(1).waitFor();
  assert.equal(await page.locator(".row input:checked").count(), 2);
  await page.getByText("Restore", { exact: true }).click();
  await page.locator(".trial").waitFor({ state: "detached" });
  await page
    .locator(".row input:checked")
    .nth(1)
    .waitFor({ state: "detached" });
  assert.equal(await page.locator(".row input:checked").count(), 1);
  console.log("LuCI: 1 -> 2 -> 1");
} finally {
  await browser.close();
}
