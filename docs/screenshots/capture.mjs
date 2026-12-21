import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../../package.json", import.meta.url));
const { chromium } = require("playwright");

const base =
  process.env.PB_SCREENSHOT_BASE || "http://127.0.0.1:8765/docs/screenshots/harness.html";
const out = fileURLToPath(new URL("../", import.meta.url));
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  locale: "zh-CN",
  colorScheme: "light",
});
const page = await context.newPage();
const open = async (query = "") => {
  await page.goto(`${base}${query}`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => window.__demoReady === true);
  await delay(250);
};

await open();
await page.screenshot({ path: `${out}/page.png` });

await open();
await page.locator('button[aria-label="视图选项"]').click();
await delay(220);
await page.screenshot({ path: `${out}/view-options.png` });

await open();
await page.locator('button[aria-label="项目显隐"]').click();
await delay(220);
await page.screenshot({ path: `${out}/project-panel.png` });

await open("?view=list");
await page.screenshot({ path: `${out}/list-view.png` });

await open("?theme=dark");
await page.screenshot({ path: `${out}/page-dark.png` });

await browser.close();
