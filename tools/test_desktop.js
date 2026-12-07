#!/usr/bin/env node
// Start the desktop app (desktop/main.js) under Electron on this machine and
// check the shell around the page: that the page loads, that the main process
// answers the WebHID request, that navigation is refused, and that the page
// works inside Electron against the simulated keyboard.
//
//   node tools/test_desktop.js [screenshot.png]
//
// Runs Electron for Linux without a display (ozone headless). It says nothing
// about the packaged macOS app: bundle, signature, icon and the macOS HID
// backend are not exercised here.
//
// If the real K3 is plugged in, the page connects to it at start and reads its
// settings; this script assigns nothing either way.
//
// Needs: (cd desktop && npm ci && npx install-electron), plus playwright-core
// in third_party/_node (see tools/shot_web.js).
"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.dirname(__dirname);
const { _electron } = require(path.join(root, "third_party", "_node", "node_modules", "playwright-core"));
const { installHidBridge } = require("./shot_web.js");
const { createFakeK3 } = require("./fake_k3.js");
const { inspect } = require("./check_layout.js");

const realKeyboardAttached = () => fs.existsSync("/sys/bus/hid/devices") &&
  fs.readdirSync("/sys/bus/hid/devices").some((d) => d.startsWith("0003:3434:FE04."));

async function main() {
  const shot = path.resolve(process.argv[2] || path.join(root, "build", "desktop", "electron-linux.png"));
  fs.mkdirSync(path.dirname(shot), { recursive: true });
  const app = await _electron.launch({
    executablePath: path.join(root, "desktop", "node_modules", "electron", "dist", "electron"),
    // No sandbox: this Linux host does not allow the unprivileged user namespace
    // Chromium wants. The packaged macOS app keeps its sandbox.
    // The headless platform reports a 1x1 screen unless told otherwise.
    args: [path.join(root, "desktop"), "--no-sandbox", "--ozone-platform=headless",
      "--ozone-override-screen-size=1920,1200", "--font-render-hinting=none"],
  });
  const problems = [];
  const page = await app.firstWindow();
  page.on("pageerror", (err) => problems.push("pageerror: " + err.message));
  page.on("console", (msg) => { if (msg.type() === "error") problems.push("console: " + msg.text()); });
  await page.waitForLoadState("load");
  console.log("electron " + await app.evaluate(() => process.versions.electron) +
    ", chromium " + await app.evaluate(() => process.versions.chrome));

  // The page as the shell loads it.
  const url = page.url();
  assert.ok(url.startsWith("file://") && url.endsWith("/web/k3-config.html"), url);
  assert.strictEqual(await page.title(), "K3 Configurator");
  assert.deepStrictEqual(await page.evaluate(() => [isSecureContext, "hid" in navigator, typeof require, typeof process]),
    [true, true, "undefined", "undefined"]);
  console.log("page loaded from file://, WebHID present, no Node in the page");

  // The WebHID request reaches the main process.
  await app.evaluate(({ dialog }) => {
    global.shown = [];
    dialog.showMessageBox = async (...args) => { global.shown.push(args[args.length - 1].message); return { response: 0 }; };
  });
  if (realKeyboardAttached()) {
    await page.waitForSelector("body.connected", { timeout: 15000 });
    console.log("real keyboard attached: the page connected by itself at start");
  } else {
    assert.deepStrictEqual(await page.evaluate(async () => (await navigator.hid.getDevices()).length), 0);
    await page.click("#connect");
    await assertEventually(async () => (await app.evaluate(() => global.shown)).length === 1, "no 'Keyboard not found' dialog");
    assert.deepStrictEqual(await app.evaluate(() => global.shown), ["Keyboard not found"]);
    assert.strictEqual(await page.evaluate(() => document.body.classList.contains("connected")), false);
    console.log("no keyboard attached: Connect is answered by the main process with 'Keyboard not found'");
  }

  // Other permissions are refused; the page cannot navigate or open windows.
  assert.strictEqual(await page.evaluate(() => navigator.permissions.query({ name: "geolocation" }).then((p) => p.state)), "denied");
  assert.strictEqual(await page.evaluate(() => window.open("file:///etc/hostname")), null);
  await page.evaluate(() => { location.href = "file:///etc/hostname"; });
  await page.waitForTimeout(300);
  assert.strictEqual(page.url(), url);
  assert.strictEqual((await app.windows()).length, 1);
  console.log("navigation and new windows are refused");

  // The page itself inside Electron, against the simulated keyboard.
  if (!realKeyboardAttached()) {
    const fake = createFakeK3();
    const deliver = (bytes) => page.evaluate((b) => window.__hidReport(b), Array.from(bytes)).catch(() => {});
    await page.exposeFunction("__hidSend", (bytes) => { setImmediate(() => deliver(fake.handle(bytes))); });
    await page.addInitScript(installHidBridge);
    await page.reload();
    await page.evaluate(() => document.fonts.ready);
    await page.click("#connect");
    await page.waitForSelector("body.connected", { timeout: 15000 });
    await page.click("#keyboard .key >> nth=55");
    const size = await page.evaluate(() => [innerWidth, innerHeight]);
    assert.deepStrictEqual(size, [1440, 900]);
    await page.screenshot({ path: shot });
    console.log("simulated keyboard: connected inside Electron, content " + size.join("x") + ", screenshot " + shot);

    // The window can be resized and the page follows it: nothing cut off at
    // the smallest size the shell allows, at the design size, or larger.
    const setContent = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setContentSize(w, h);
      return { content: win.getContentSize(), min: win.getMinimumSize(), frame: win.getSize()[1] - win.getContentSize()[1] };
    }, [width, height]);
    for (const [width, height] of [[720, 776], [984, 776], [1440, 900], [1900, 1150]]) {
      await setContent(width, height);
      await assertEventually(async () => (await page.evaluate(() => innerWidth + "x" + innerHeight)) === `${width}x${height}`,
        `the page did not become ${width}x${height}`);
      for (const tab of ["keymap", "shortcuts", "macros", "lighting", "backup"]) {
        await page.click(`nav button[data-tab=${tab}]`);
        assert.deepStrictEqual(await page.evaluate(inspect), [], `${width}x${height}, ${tab}`);
      }
      const key = await page.evaluate(() => document.querySelector("#keyboard .key").getBoundingClientRect().height + 4);
      console.log(`window ${width}x${height}: nothing cut off on any tab, key ${key.toFixed(1)} px`);
      if (width === 1900) await page.screenshot({ path: shot.replace(/\.png$/, "-large.png") });
    }
    const asked = await setContent(300, 200);
    console.log(`asked for 300x200: content ${asked.content.join("x")}, minimum window ${asked.min.join("x")}, frame ${asked.frame}`);
    assert.deepStrictEqual(asked.min, [720, 776 + asked.frame]);
    await setContent(1440, 900);
    await page.click("nav button[data-tab=keymap]");

    // The backup download ends up in the main process as a download item. The
    // save dialog that would follow is skipped by naming the file here.
    const saved = path.join(path.dirname(shot), "backup-from-electron.json");
    fs.rmSync(saved, { force: true });
    await app.evaluate(({ session }, target) => {
      session.defaultSession.once("will-download", (event, item) => {
        item.setSavePath(target);
        item.once("done", (e, state) => { global.download = [item.getFilename(), state]; });
      });
    }, saved);
    await page.click("nav button[data-tab=backup]");
    await page.click("#backup-download");
    await assertEventually(async () => Boolean(await app.evaluate(() => global.download)), "backup download did not finish");
    assert.deepStrictEqual(await app.evaluate(() => global.download), ["k3-keymap.json", "completed"]);
    const backup = JSON.parse(fs.readFileSync(saved, "utf8"));
    assert.strictEqual(Object.keys(backup.layers).length, 4);
    console.log("backup download: " + saved + ", 4 layers");
  }

  console.log(problems.length ? problems.join("\n") : "desktop: no script or console errors");
  await app.close();
  process.exit(problems.length ? 1 : 0);
}

async function assertEventually(check, message) {
  for (let i = 0; i < 50; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(message);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
