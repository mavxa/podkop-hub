import { chromium } from "playwright";
import assert from "node:assert/strict";
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 390 ? 844 : 960 },
      colorScheme: width === 390 ? "dark" : "light",
    });
    page.setDefaultTimeout(5000);
    await page.goto("http://127.0.0.1:5173");
    await page.getByText("Amsterdam 01", { exact: false }).first().waitFor();
    const switches = page.getByRole("switch");
    assert.equal(await switches.count(), 124);
    assert.equal(await page.locator("input:checked").count(), 100);
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({ path: `docs/hub-${width}.png` });
    await page.locator("#ph-search").fill("Amsterdam 01");
    assert.equal(await switches.count(), 1);
    await switches.first().click();
    await page.getByText("Предпросмотр", { exact: true }).click();
    await page.getByText("Удалить · 1").waitFor();
    await page.keyboard.press("Escape");
    await page.getByText("Отменить", { exact: true }).click();
    await page.getByText("Подписки", { exact: true }).click();
    const file = page.locator("input[type=file]");
    await file.setInputFiles({
      name: "broken.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("broken"),
    });
    await page.getByRole("alert").waitFor();
    await file.setInputFiles("tests/xray.json");
    await page.getByRole("dialog").waitFor();
    await page.getByText("Удалить · 100").waitFor();
    await page.close();
    console.log(width, "ok");
  }
} finally {
  await browser.close();
}
