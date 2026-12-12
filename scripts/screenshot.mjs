// Full-page screenshot of a live page, saved to tmp/screenshots/ (the bridge posts new ones to Matrix).
//   node screenshot.mjs <url> [mobile] [--before | --compare]
//   --before   save a "before" shot in tmp/screenshots/before/ (not posted)
//   --compare  take the "after" shot and post it side by side with the matching "before" shot
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const [url, variant] = args.filter((a) => !a.startsWith("--"));
if (!url) {
  console.error("usage: screenshot.mjs <url> [mobile] [--before | --compare]");
  process.exit(2);
}
const work = process.env.WORK_DIR || "/work";
const dir = join(work, "tmp", "screenshots");
const beforeDir = join(dir, "before");
mkdirSync(beforeDir, { recursive: true });
const mobile = variant === "mobile";
const viewport = mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 };
const scale = mobile ? 2 : 1;
// One "before" file per page and device: the matching --compare finds it again.
const beforeFile = join(beforeDir, `${createHash("sha1").update(`${url} ${mobile}`).digest("hex").slice(0, 16)}.png`);
const stamp = () => `${new Date().toISOString().replace(/[:.]/g, "-")}${mobile ? "-mobile" : ""}`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport, deviceScaleFactor: scale, isMobile: mobile });
  // Count 404s (page and assets on the site's host) against the shared budget in tmp/.http-404.log.
  const host = new URL(url).host;
  const log = join(work, "tmp", ".http-404.log");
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
  } else if (flags.has("--before")) {
    await page.screenshot({ path: beforeFile, fullPage: true });
    console.log(`HTTP ${res?.status()} — before shot saved (not posted). After the change run: just screenshot-compare <same path>${mobile ? " mobile" : ""}`);
  } else if (flags.has("--compare")) {
    const after = await page.screenshot({ fullPage: true });
    if (!existsSync(beforeFile)) {
      const file = join(dir, `${stamp()}.png`);
      await page.screenshot({ path: file, fullPage: true });
      console.log(`no before shot for this page${mobile ? " (mobile)" : ""}; saved only the after shot ${file}`);
    } else {
      const file = join(dir, `${stamp()}-compare.png`);
      await sideBySide(browser, readFileSync(beforeFile), after, file);
      console.log(`HTTP ${res?.status()} — before/after saved ${file}`);
    }
  } else {
    const file = join(dir, `${stamp()}.png`);
    await page.screenshot({ path: file, fullPage: true });
    console.log(`HTTP ${res?.status()} — saved ${file}`);
  }
  if (missing.length) console.log(`WARNING: ${missing.length} asset(s) on the site return 404 (counted toward the 404 limit):\n  ${missing.join("\n  ")}`);
} finally {
  await browser.close();
}

/** Render both shots next to each other with labels and save one image. */
async function sideBySide(browser, before, after, file) {
  const page = await browser.newPage({ viewport: { width: viewport.width * 2 + 72, height: 600 }, deviceScaleFactor: scale });
  const img = (b) => `data:image/png;base64,${b.toString("base64")}`;
  await page.setContent(`<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#e5e7eb;font:600 20px system-ui,sans-serif;color:#111">
    <div style="display:flex;gap:24px;align-items:flex-start">
      ${[["Before", before], ["After", after]]
        .map(([label, b]) => `<figure style="margin:0;width:${viewport.width}px"><figcaption style="margin-bottom:8px">${label}</figcaption>
          <img src="${img(b)}" style="display:block;width:${viewport.width}px;outline:1px solid #9ca3af"></figure>`)
        .join("")}
    </div></body></html>`);
  await page.waitForLoadState("load");
  await page.screenshot({ path: file, fullPage: true });
  await page.close();
}
