#!/usr/bin/env node
// Render the configurator in a real headless Chromium and take screenshots.
//
//   node tools/shot_web.js [--fake] [page.html] [output directory]
//
// navigator.hid is replaced by a bridge to the keyboard's hidraw node, so the
// page talks to the real keyboard while Chromium does the rendering. With
// --fake the bridge goes to the simulated keyboard in tools/fake_k3.js and no
// hardware is needed. Script errors and console errors are printed. The run
// assigns nothing.
//
// Needs playwright-core and its headless shell:
//   (cd third_party/_node && npm install playwright-core &&
//    PLAYWRIGHT_BROWSERS_PATH=$PWD/_browsers npx playwright-core install chromium-headless-shell)
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const root = path.dirname(__dirname);
const nodeDir = path.join(root, "third_party", "_node");
const { chromium } = require(path.join(nodeDir, "node_modules", "playwright-core"));

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFile(full, name);
      if (hit) return hit;
    } else if (entry.name === name) {
      return full;
    }
  }
  return null;
}

function findRawHid() {
  const base = "/sys/bus/hid/devices";
  for (const dev of fs.readdirSync(base).filter((d) => d.startsWith("0003:3434:FE04."))) {
    const descriptor = fs.readFileSync(path.join(base, dev, "report_descriptor"));
    if (descriptor.subarray(0, 5).equals(Buffer.from("0660ff0961", "hex"))) {
      return "/dev/" + fs.readdirSync(path.join(base, dev, "hidraw"))[0];
    }
  }
  throw new Error("raw HID interface not found");
}

// Runs in the page before its own scripts.
function installHidBridge() {
  const listeners = [];
  const device = {
    opened: false, vendorId: 0x3434, productId: 0xfe04, productName: "Keychron K3 Optical ANSI",
    collections: [{ usagePage: 0xff60, usage: 0x61 }],
    async open() { this.opened = true; },
    async sendReport(id, data) { await window.__hidSend(Array.from(data)); },
    addEventListener(type, fn) { if (type === "inputreport") listeners.push(fn); },
  };
  window.__hidReport = (bytes) => {
    const view = new DataView(Uint8Array.from(bytes).buffer);
    for (const fn of listeners) fn({ data: view });
  };
  Object.defineProperty(navigator, "hid", {
    configurable: true,
    value: { requestDevice: async () => [device], getDevices: async () => [], addEventListener() {} },
  });
}

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== "--fake");
  const fake = process.argv.includes("--fake") ? require("./fake_k3.js").createFakeK3() : null;
  const html = path.resolve(args[0] || path.join(root, "web", "k3-config.html"));
  const out = path.resolve(args[1] || path.join(root, "build", "screenshots"));
  fs.mkdirSync(out, { recursive: true });
  console.log(fake ? "simulated keyboard (tools/fake_k3.js)" : "real keyboard over hidraw");

  // Without hinting Chromium on Linux places glyphs at fractional positions, as
  // Chrome on macOS does; with it every advance is rounded to whole pixels.
  const browser = await chromium.launch({
    executablePath: findFile(path.join(nodeDir, "_browsers"), "chrome-headless-shell"),
    args: ["--font-render-hinting=none"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const problems = [];
  page.on("pageerror", (err) => problems.push("pageerror: " + err.message));
  page.on("console", (msg) => { if (msg.type() === "error") problems.push("console: " + msg.text()); });
  const deliver = (bytes) => page.evaluate((b) => window.__hidReport(b), Array.from(bytes)).catch(() => {});
  let pump = null;
  if (fake) {
    await page.exposeFunction("__hidSend", (bytes) => { setImmediate(() => deliver(fake.handle(bytes))); });
  } else {
    const fd = fs.openSync(findRawHid(), fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
    await page.exposeFunction("__hidSend", (bytes) => { fs.writeSync(fd, Buffer.from([0, ...bytes])); });
    const buffer = Buffer.alloc(64);
    pump = setInterval(() => {
      for (;;) {
        let n;
        try { n = fs.readSync(fd, buffer, 0, 64, null); } catch (err) { if (err.code === "EAGAIN") return; throw err; }
        deliver(buffer.subarray(0, n));
      }
    }, 1);
  }
  await page.addInitScript(installHidBridge);

  const shot = async (name) => {
    await page.screenshot({ path: path.join(out, name + ".png"), fullPage: true });
    console.log("screenshot " + path.join(out, name + ".png"));
  };
  const tab = (name) => page.click(`nav button[data-tab=${name}]`);

  await page.goto("file://" + html);
  await page.evaluate(() => document.fonts.ready);
  await shot("0-not-connected");
  await page.click("#connect");
  await page.waitForSelector("body.connected", { timeout: 15000 });
  await shot("1-keys");
  await page.click("#keyboard .key >> nth=55"); // the L key on the Mac layer
  await shot("2-keys-selected");
  await page.click("#key-cats button >> nth=6"); // Special
  await shot("3-keys-special");
  await page.click("#key-cats button >> nth=0");
  await tab("shortcuts");
  await shot("4-shortcuts");
  await page.click("#keyboard .key.selected"); // nothing selected: a choice now waits for a key
  await page.click("#shortcut-list .shortcut >> nth=1 >> button.soft");
  await shot("5-shortcuts-waiting");
  await page.keyboard.press("Escape");
  await tab("macros");
  await shot("6-macros");
  await tab("lighting");
  await shot("7-lighting");
  if (await page.locator("#light-cats button").count() > 1) {
    await page.click("#light-cats button >> nth=1");
    await shot("8-lighting-per-key");
    await page.click("#light-cats button >> nth=0");
  }
  await tab("backup");
  await shot("9-backup");
  await tab("keymap");
  await page.click("#layers button >> nth=1"); // Mac Fn
  await page.setViewportSize({ width: 1280, height: 720 });
  await shot("10-small-window-fn-layer");
  console.log(problems.length ? problems.join("\n") : "no script or console errors");
  if (pump) clearInterval(pump);
  await browser.close();
  process.exit(problems.length ? 1 : 0);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { installHidBridge, findFile }; // reused by tools/test_desktop.js and tools/check_layout.js
