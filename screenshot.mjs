// Screenshot the generated recap page (desktop + mobile) for the README.
// Uses the puppeteer-core install + Chrome for Testing already on this VM.
// Not part of the submission build; run: node screenshot.mjs
import { createRequire } from "node:module";
const require = createRequire("/home/hatch/workspace/reels/anim/package.json");
const puppeteer = require("puppeteer-core").default;
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)));
const OUT = join(ROOT, "docs", "screenshots");
mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: "/home/hatch/workspace/reels/anim/chrome/linux-157.0.8103.78/chrome-linux64/chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});
const page = await browser.newPage();
await page.goto(pathToFileURL(join(ROOT, "docs", "index.html")).href, { waitUntil: "networkidle0" });

await page.setViewport({ width: 1280, height: 900 });
await page.screenshot({ path: join(OUT, "recap-desktop.png"), fullPage: true });
console.log("desktop saved");

await page.setViewport({ width: 390, height: 844 });
await page.screenshot({ path: join(OUT, "recap-mobile.png"), fullPage: true });
console.log("mobile saved");
await browser.close();
