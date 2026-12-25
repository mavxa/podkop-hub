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
    await page.addInitScript(() => {
      const source = { name: "Primary", usage: {}, updated: 123, count: 153 };
      const node = {
        id: "a",
        enabled: true,
        name: "Live",
        region: "DE",
        protocol: "VLESS",
        transport: "tcp",
        reason: null,
      };
      let calls = 0;
      Object.assign(window, {
        podkopRead: async () => ({
          nodes: [node],
          section: "main",
          active: "a",
          revision: "test",
        }),
        hubSources: {
          policy: async (
            _: string,
            hours: number,
            countries: string,
            exclude: string,
          ) => ({ hours, countries, exclude }),
          list: async () => ({
            sources: [
              source,
              { ...source, name: "@manual", count: 7, manual: true },
            ],
          }),
          validate: async (_name: string, ids: string) => {
            if (ids === "custom5") return { error: "busy" };
            const batch = ids.split(",");
            if (batch.length > 8 || batch.includes("a")) throw Error();
            const skipped = batch.filter((id) => id === "2");
            return { accepted: batch.length - skipped.length, skipped };
          },
          refresh: async () =>
            ++calls === 1 ? source : { error: "oversized" },
          read: async (name: string) =>
            name === "@manual"
              ? {
                  nodes: Array.from({ length: 7 }, (_, i) => ({
                    ...node,
                    id: i ? "custom" + i : "a",
                    name: "Custom " + i,
                  })),
                }
              : {
                  nodes: [
                    {
                      ...node,
                      id: "custom6",
                      name: "LTE",
                      reason: "excluded",
                      enabled: false,
                    },
                    ...Array.from({ length: 153 }, (_, i) =>
                      i ? { ...node, id: String(i), name: "Test " + i } : node,
                    ),
                  ],
                },
        },
      });
    });
    await page.reload();
    await page.locator(".row").getByText("Live", { exact: true }).waitFor();
    await page.locator(".row").getByText("Custom 6", { exact: true }).waitFor();
    assert.equal(await switches.count(), 159);
    assert.equal(await page.locator("input:checked").count(), 1);
    await page.getByRole("switch", { name: "URLTest Custom 6" }).click();
    await page.getByText("Применить +1", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByText("Отменить", { exact: true }).click();
    await page.getByRole("switch", { name: "URLTest Custom 5" }).click();
    await page.getByText(/Podkop занят/).waitFor();
    await page.getByText("Перечитать группу").click();
    await page.locator(".row").getByText("Custom 6", { exact: true }).waitFor();
    const update = page.getByRole("button", {
      name: "Обновить подписку",
      exact: true,
    });
    await update.click();
    await page.getByText(/Ручные ключи сохранены/).waitFor();
    assert.equal(await switches.count(), 159);
    assert.equal(await page.locator("input:checked").count(), 1);
    await page.locator(".row").getByText("Custom 6", { exact: true }).waitFor();
    await update.click();
    await page.getByText(/превышает 8 МиБ/).waitFor();
    assert.equal(await switches.count(), 159);
    const keys = page.locator("summary").filter({ hasText: "Ручные ключи" });
    await keys.click();
    await page
      .getByLabel("VLESS, Trojan, Hysteria2", { exact: true })
      .waitFor();
    await keys.click();
    await page.locator("summary").filter({ hasText: "Primary" }).click();
    await page.locator("nav").getByText("Исключения").click();
    await page.locator(".chips").getByText("LTE", { exact: true }).click();
    await page.getByText("Совпадения · 1 / 154").waitFor();
    const lte = page.locator(".chips").getByText("LTE", { exact: true });
    assert.equal(await lte.getAttribute("aria-pressed"), "true");
    await lte.click();
    await page.getByText("Совпадения · 0 / 154").waitFor();
    await lte.click();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.locator("nav").getByText("Подписки").click();
    await page
      .locator(".collection > summary")
      .filter({ hasText: "Primary" })
      .click();
    await page.locator(".policy summary").click();
    assert.equal(await page.locator("[name=exclude]").inputValue(), "LTE");
    await page.locator("[name=hours]").selectOption("6");
    await page.locator("[name=countries]").fill("RU");
    await page.locator("[name=exclude]").fill("LTE");
    await page.locator(".policy button[type=submit]").press("Enter");
    await page.locator(".policy summary small").getByText("6 ч").waitFor();
    await page
      .getByRole("button", { name: "Добавить все", exact: true })
      .click();
    await page.getByText("Применить +151").waitFor();
    await page.getByText("Пропущено · 2").waitFor();
    await page.addInitScript(() => {
      let applied = false;
      let reads = 0;
      Object.assign(window, {
        podkopRead: async () => ({
          nodes: Array.from({ length: 8 }, (_, i) => ({
            id: String(i),
            name: "Probe " + i,
            region: "DE",
            protocol: "VLESS",
            transport: "tcp",
            reason: null,
          })).filter((node) => !applied || !["1", "2"].includes(node.id)),
          selector: "main-urltest-out",
          active: applied && reads++ === 0 ? null : "0",
          revision: "test",
          section: "main",
        }),
        hubSelector: {
          apply: async (name: string, ids: string, revision: string) => {
            if (name !== "@disable" || ids !== "1,2" || revision !== "test")
              throw Error();
            applied = true;
            return { token: "test", seconds: 90 };
          },
          confirmApply: async () => ({ ok: true }),
          batch: async (ids: string, revision: string) => {
            if (revision !== "test" || ids.split(",").length > 6) throw Error();
            await new Promise((resolve) => setTimeout(resolve, 300));
            return {
              delays: ids
                .split(",")
                .map((id) => (id === "1" ? -1 : id === "2" ? null : 42)),
            };
          },
        },
      });
    });
    await page.reload();
    const check = page.getByRole("button", { name: /Проверить все/ });
    await check.click();
    await page.getByRole("button", { name: /Остановить/ }).click();
    await page.getByText("Прервано · 6/8").waitFor();
    await check.click();
    await page.getByText("Готово · 8/8").waitFor();
    await page.getByText("Ответили · 6").waitFor();
    await page.getByText("Таймаут · 1").waitFor();
    await page.getByText("Ошибки · 1").waitFor();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    for (const id of [1, 2])
      await page
        .getByRole("switch", { name: "URLTest Probe " + id, exact: true })
        .click();
    await page.locator("footer .primary").click();
    await page.getByRole("button", { name: "Отключить · 2" }).click();
    await page.locator(".trial").waitFor();
    const confirmButton = page.getByRole("button", {
      name: "Подтвердить",
      exact: true,
    });
    assert(await confirmButton.isDisabled());
    await confirmButton.click({ timeout: 10000 });
    await page.getByText("Изменения подтверждены.").waitFor();
    assert.equal(await page.locator(".row input:checked").count(), 6);
    await page.addInitScript(() => {
      let changed = false,
        applied = false;
      const node = (id: string) => ({
        id,
        name: id === "custom" ? "Persistent" : "Stable",
        region: "DE",
        protocol: "VLESS",
        transport: "tcp",
        reason: null,
      });
      const source = { name: "Primary", updated: 123, count: 1, usage: {} };
      Object.assign(window, {
        podkopRead: async () => ({
          nodes: [node("custom"), node(applied ? "new" : "old")],
          section: "main",
          revision: "test",
          active: "custom",
          selector: "main-urltest-out",
        }),
        hubSelector: {
          apply: async (name: string, ids: string) => {
            if (name !== "@sync:Primary" || ids !== "new") throw Error();
            applied = true;
            return { token: "test", seconds: 90 };
          },
        },
        hubSources: {
          list: async () => ({ sources: [source] }),
          read: async () => ({
            nodes: [node(changed ? "new" : "old")],
            pairs: changed ? { new: "old" } : {},
          }),
          refresh: async () => {
            changed = true;
            return source;
          },
          validate: async () => ({ accepted: 1, skipped: [] }),
        },
      });
    });
    await page.reload();
    await update.click();
    await page.getByRole("button", { name: "Заменить ключи · 1" }).click();
    await page.getByText(/Состав проверен/).waitFor();
    assert.equal(await page.locator(".row input:checked").count(), 2);
    assert(
      await page
        .getByRole("switch", { name: "URLTest Persistent" })
        .isChecked(),
    );
    await page.close();
    console.log(width, "ok");
  }
} finally {
  await browser.close();
}
