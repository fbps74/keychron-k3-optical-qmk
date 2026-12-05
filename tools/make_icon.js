#!/usr/bin/env node
// Render desktop/icon.svg to desktop/icon.icns (the macOS app icon).
//
//   node tools/make_icon.js
//
// Each size is rendered on its own in headless Chromium, with the same Manrope
// subset the page embeds, and stored as PNG inside the .icns container. Also
// writes build/desktop/icon-1024.png to look at. Needs playwright-core and its
// headless shell (see tools/shot_web.js).
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const root = path.dirname(__dirname);
const nodeDir = path.join(root, "third_party", "_node");
const { chromium } = require(path.join(nodeDir, "node_modules", "playwright-core"));

// .icns entry types that hold PNG data, and their pixel size.
const ENTRIES = [["ic11", 32], ["ic12", 64], ["ic07", 128], ["ic13", 256], ["ic08", 256], ["ic14", 512], ["ic09", 512], ["ic10", 1024]];

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const hit = entry.isDirectory() ? findFile(full, name) : entry.name === name ? full : null;
    if (hit) return hit;
  }
  return null;
}

async function main() {
  const svg = fs.readFileSync(path.join(root, "desktop", "icon.svg"), "utf8");
  const font = fs.readFileSync(path.join(root, "web", "src", "fonts", "manrope-subset.woff2")).toString("base64");
  const html = `<!doctype html><style>
    @font-face { font-family: Manrope; font-weight: 500 800; src: url(data:font/woff2;base64,${font}) format("woff2"); }
    html, body { margin: 0; background: transparent; } svg { display: block; width: 100vw; height: 100vh; }
  </style>${svg}`;
  const browser = await chromium.launch({
    executablePath: findFile(path.join(nodeDir, "_browsers"), "chrome-headless-shell"),
    args: ["--font-render-hinting=none"],
  });
  const page = await browser.newPage();
  const png = {};
  for (const size of new Set(ENTRIES.map(([, size]) => size))) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready);
    png[size] = await page.screenshot({ omitBackground: true });
  }
  await browser.close();

  const chunks = ENTRIES.map(([type, size]) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, "latin1");
    head.writeUInt32BE(8 + png[size].length, 4);
    return Buffer.concat([head, png[size]]);
  });
  const head = Buffer.alloc(8);
  head.write("icns", 0, "latin1");
  head.writeUInt32BE(8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0), 4);
  const out = path.join(root, "desktop", "icon.icns");
  fs.writeFileSync(out, Buffer.concat([head, ...chunks]));
  fs.mkdirSync(path.join(root, "build", "desktop"), { recursive: true });
  fs.writeFileSync(path.join(root, "build", "desktop", "icon-1024.png"), png[1024]);
  console.log(`${out}: ${fs.statSync(out).size} bytes, ${ENTRIES.length} entries`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
