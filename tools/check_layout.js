#!/usr/bin/env node
// Check the configurator's layout at a range of window sizes.
//
//   node tools/check_layout.js [--shots] [page.html]
//
// Renders the page in headless Chromium against the simulated keyboard
// (tools/fake_k3.js, no hardware) and, for every size and every tab, checks
// that nothing is cut off: the page does not scroll sideways, every control is
// inside the window or inside a box that scrolls, and no label is clipped by
// its own box. With --shots it also writes build/layout/<width>x<height>.png.
//
// Needs playwright-core and its headless shell, see tools/shot_web.js.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const root = path.dirname(__dirname);
const nodeDir = path.join(root, "third_party", "_node");
const { chromium } = require(path.join(nodeDir, "node_modules", "playwright-core"));
const { installHidBridge, findFile } = require("./shot_web.js");
const { createFakeK3 } = require("./fake_k3.js");

// Content sizes, width x height. The first is the smallest window the desktop
// app allows (MIN_CONTENT in desktop/main.js). 692x774 and 984x710 are the
// smallest the narrow and the wide layout take without scrolling, 983 and 984
// wide are either side of the switch between the two, 1440x900 is the design
// size.
const SIZES = [
  [720, 776], [692, 774], [760, 900], [900, 800], [983, 776], [984, 710], [984, 776], [1000, 752], [1024, 720],
  [1100, 710], [1180, 760],
  [1280, 720], [1280, 1400], [1440, 820], [1440, 900], [1512, 944], [1728, 1050], [1920, 1000], [2560, 1300],
  [2560, 1412], [3440, 1340],
];
// With --shots every tab is photographed at these; elsewhere only the Keys tab.
const ALL_TABS_AT = ["720x776", "2560x1412"];
const TABS = ["keymap", "shortcuts", "macros", "lighting", "backup"];

// Runs in the page. Returns a list of problems, empty when the layout holds.
function inspect() {
  const problems = [];
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  const name = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") +
    (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : "") +
    (el.children.length ? "" : ` "${el.textContent.trim().slice(0, 24)}"`);
  const scrolls = (el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY + getComputedStyle(el).overflowX);

  const page = document.scrollingElement;
  if (page.scrollWidth > vw) problems.push(`page scrolls sideways: ${page.scrollWidth} > ${vw}`);
  if (page.scrollHeight > vh) problems.push(`page scrolls down: ${page.scrollHeight} > ${vh}`);

  for (const el of document.querySelectorAll("#app *")) {
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height || getComputedStyle(el).visibility === "hidden") continue;
    // Outside the window, and not inside something the user can scroll.
    let scroller = el.parentElement;
    while (scroller && !scrolls(scroller)) scroller = scroller.parentElement;
    if (!scroller && (box.left < -0.5 || box.right > vw + 0.5 || box.top < -0.5 || box.bottom > vh + 0.5)) {
      problems.push(`outside the window: ${name(el)} [${Math.round(box.left)},${Math.round(box.top)} ` +
        `${Math.round(box.right)},${Math.round(box.bottom)}]`);
    }
    // Sticking out of its parent, where the parent neither scrolls nor clips on purpose.
    const parent = el.parentElement;
    if (parent && !scrolls(parent) && parent.id !== "app") {
      const outer = parent.getBoundingClientRect();
      if (box.left < outer.left - 1 || box.right > outer.right + 1 || box.top < outer.top - 1 || box.bottom > outer.bottom + 1) {
        problems.push(`sticks out of ${name(parent)}: ${name(el)}`);
      }
    }
    // Text that does not fit its own box.
    const style = getComputedStyle(el);
    const clips = style.overflowX === "hidden" || style.overflowY === "hidden";
    if (clips && style.textOverflow !== "ellipsis" && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) {
      problems.push(`clipped: ${name(el)} needs ${el.scrollWidth}x${el.scrollHeight}, has ${el.clientWidth}x${el.clientHeight}`);
    }
  }
  // Boxes that scroll are fine, but the two columns of a tab should not both
  // be squeezed to nothing.
  for (const el of document.querySelectorAll(".panel > section:not([hidden]) > :not([hidden])")) {
    const box = el.getBoundingClientRect();
    if (box.width < 120 || box.height < 90) problems.push(`too small to use: ${name(el)} ${Math.round(box.width)}x${Math.round(box.height)}`);
  }
  return [...new Set(problems)];
}

async function main() {
  const shots = process.argv.includes("--shots");
  const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const html = path.resolve(args[0] || path.join(root, "web", "k3-config.html"));
  const out = path.join(root, "build", "layout");
  if (shots) fs.mkdirSync(out, { recursive: true });

  const browser = await chromium.launch({
    executablePath: findFile(path.join(nodeDir, "_browsers"), "chrome-headless-shell"),
    args: ["--font-render-hinting=none"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (err) => errors.push("pageerror: " + err.message));
  page.on("console", (msg) => { if (msg.type() === "error") errors.push("console: " + msg.text()); });
  const fake = createFakeK3();
  const deliver = (bytes) => page.evaluate((b) => window.__hidReport(b), Array.from(bytes)).catch(() => {});
  await page.exposeFunction("__hidSend", (bytes) => { setImmediate(() => deliver(fake.handle(bytes))); });
  await page.addInitScript(installHidBridge);
  await page.goto("file://" + html);
  await page.evaluate(() => document.fonts.ready);

  let failed = 0;
  const report = async (size, what) => {
    const problems = await page.evaluate(inspect);
    if (problems.length) {
      failed += 1;
      console.log(`FAIL ${size.join("x")} ${what}\n  ` + problems.slice(0, 12).join("\n  ") +
        (problems.length > 12 ? `\n  ... and ${problems.length - 12} more` : ""));
    }
    return problems.length === 0;
  };

  for (const size of SIZES) {
    await page.setViewportSize({ width: size[0], height: size[1] });
    await report(size, "not connected");
  }
  await page.click("#connect");
  await page.waitForSelector("body.connected", { timeout: 15000 });
  await page.click("#keyboard .key >> nth=55");

  for (const size of SIZES) {
    await page.setViewportSize({ width: size[0], height: size[1] });
    let ok = true;
    for (const tab of TABS) {
      await page.click(`nav button[data-tab=${tab}]`);
      ok = await report(size, tab) && ok;
      if (shots && ALL_TABS_AT.includes(size.join("x"))) await page.screenshot({ path: path.join(out, `${size.join("x")}-${tab}.png`) });
      if (tab === "lighting" && await page.locator("#light-cats button").count() > 1) {
        await page.click("#light-cats button >> nth=1");
        ok = await report(size, "lighting, per key") && ok;
        await page.click("#light-cats button >> nth=0");
      }
    }
    await page.click("nav button[data-tab=keymap]");
    const m = await page.evaluate(() => ({
      u: document.querySelector("#keyboard .key").getBoundingClientRect().height + 4,
      board: document.querySelector(".board").getBoundingClientRect(),
      dock: document.querySelector(".dock").getBoundingClientRect(),
      label: parseFloat(getComputedStyle(document.querySelector("#keyboard .key")).fontSize),
    }));
    console.log(`${ok ? "ok  " : "FAIL"} ${String(size[0]).padStart(4)}x${String(size[1]).padEnd(4)}  key ${m.u.toFixed(1)} px, ` +
      `label ${m.label.toFixed(1)} px, board ${Math.round(m.board.width)}x${Math.round(m.board.height)}, ` +
      `panel ${Math.round(m.dock.width)}x${Math.round(m.dock.height)}`);
    if (shots) await page.screenshot({ path: path.join(out, `${size[0]}x${size[1]}.png`) });
  }
  if (shots) console.log("screenshots in " + out);
  if (errors.length) console.log(errors.join("\n"));
  console.log(failed || errors.length ? `${failed} layout failures` : "layout holds at every size");
  await browser.close();
  process.exit(failed || errors.length ? 1 : 0);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { inspect }; // reused by tools/test_desktop.js
