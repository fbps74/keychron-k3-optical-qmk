#!/usr/bin/env node
// Render the configurator in a real headless Chromium and take screenshots.
//
//   node tools/shot_web.js [page.html] [output directory]
//
// navigator.hid is replaced by a bridge to the keyboard's hidraw node, so the
// page talks to the real keyboard while Chromium does the rendering. Script
// errors and console errors are printed. The run assigns nothing.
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
    opened: false, vendorId: 0x3434, productId: 0xfe04, productName: "Keychron K3 Optical ANSI (bridge)",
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
  const html = path.resolve(process.argv[2] || path.join(root, "web", "k3-config.html"));
  const out = path.resolve(process.argv[3] || path.join(root, "build", "screenshots"));
  fs.mkdirSync(out, { recursive: true });

  const fd = fs.openSync(findRawHid(), fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
  const browser = await chromium.launch({ executablePath: findFile(path.join(nodeDir, "_browsers"), "chrome-headless-shell") });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const problems = [];
  page.on("pageerror", (err) => problems.push("pageerror: " + err.message));
  page.on("console", (msg) => { if (msg.type() === "error") problems.push("console: " + msg.text()); });
  await page.exposeFunction("__hidSend", (bytes) => { fs.writeSync(fd, Buffer.from([0, ...bytes])); });
  await page.addInitScript(installHidBridge);
  const buffer = Buffer.alloc(64);
  const pump = setInterval(() => {
    for (;;) {
      let n;
      try { n = fs.readSync(fd, buffer, 0, 64, null); } catch (err) { if (err.code === "EAGAIN") return; throw err; }
      page.evaluate((bytes) => window.__hidReport(bytes), Array.from(buffer.subarray(0, n))).catch(() => {});
    }
  }, 1);

  const shot = async (name) => {
    await page.screenshot({ path: path.join(out, name + ".png"), fullPage: true });
    console.log("screenshot " + path.join(out, name + ".png"));
  };

  await page.goto("file://" + html);
  await shot("0-not-connected");
  await page.click("#connect");
  await page.waitForSelector("body.connected", { timeout: 15000 });
  await shot("1-keys");
  await page.click("#keyboard .key >> nth=56"); // the L key on the Mac layer
  await shot("2-keys-selected");
  for (const tab of await page.$$eval("nav button", (buttons) => buttons.map((b) => b.dataset.tab))) {
    if (tab === "keymap") continue;
    await page.click(`nav button[data-tab=${tab}]`);
    await shot(`3-${tab}`);
  }
  console.log(problems.length ? problems.join("\n") : "no script or console errors");
  clearInterval(pump);
  await browser.close();
  process.exit(problems.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
