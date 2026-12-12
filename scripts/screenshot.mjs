// Full-page screenshot of a live page, saved to tmp/screenshots/ (the bridge posts new ones to Matrix).
//   node screenshot.mjs <url> [mobile]
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const [url, variant] = process.argv.slice(2);
if (!url) {
  console.error("usage: screenshot.mjs <url> [mobile]");
  process.exit(2);
}
const dir = join(process.env.WORK_DIR || "/work", "tmp", "screenshots");
mkdirSync(dir, { recursive: true });
const mobile = variant === "mobile";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 },
    deviceScaleFactor: mobile ? 2 : 1,
    isMobile: mobile,
  });
  // Count 404s (page and assets on the site's host) against the shared budget in tmp/.http-404.log.
  const host = new URL(url).host;
  const log = join(process.env.WORK_DIR || "/work", "tmp", ".http-404.log");
  const missing = [];
  page.on("response", (r) => {
    if ((r.status() === 404 || r.status() === 410) && new URL(r.url()).host === host) {
      missing.push(r.url());
      appendFileSync(log, `${Math.floor(Date.now() / 1000)} ${r.url()}\n`);
    }
  });
  const res = await page.goto(url, { waitUntil: "networkidle", timeout: 60_000 });
  if (res && res.status() >= 400) {
    console.error(`HTTP ${res.status()} for ${url}; no screenshot taken`);
    process.exitCode = 1;
    await browser.close();
    process.exit();
  }
  const name = `${new Date().toISOString().replace(/[:.]/g, "-")}${mobile ? "-mobile" : ""}.png`;
  const file = join(dir, name);
  await page.screenshot({ path: file, fullPage: true });
  console.log(`HTTP ${res?.status()} — saved ${file}`);
  if (missing.length) console.log(`WARNING: ${missing.length} asset(s) on the site return 404 (counted toward the 404 limit):\n  ${missing.join("\n  ")}`);
} finally {
  await browser.close();
}
