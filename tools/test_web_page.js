#!/usr/bin/env node
// End-to-end smoke test of web/k3-config.html without a browser.
//
//   node tools/test_web_page.js          against the keyboard on /dev/hidraw
//   node tools/test_web_page.js --fake   against the simulated keyboard in
//                                        tools/fake_k3.js, no hardware needed
//
// The bundled page runs inside jsdom with a stand-in for navigator.hid. Clicks
// go through the same handlers Chrome would call. Layout and styling are not
// covered; tools/shot_web.js renders the page in a real Chromium for that.
//
// Needs jsdom:  (cd third_party/_node && npm install jsdom)
// Against the keyboard it changes a few keys, one macro and the lighting
// effect, and puts each back. Run it only when nothing else uses the raw HID
// interface.
"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.dirname(__dirname);
const { JSDOM } = require(path.join(root, "third_party", "_node", "node_modules", "jsdom"));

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

// navigator.hid stand-in. Reads are non-blocking and polled: a blocking read
// on hidraw would keep a libuv worker thread stuck and stop the process from
// exiting.
function bridgeHid(window, fake) {
  const listeners = [];
  const deliver = (bytes) => {
    const copy = new window.Uint8Array(bytes);
    for (const fn of listeners) fn({ data: new window.DataView(copy.buffer) });
  };
  let send;
  if (fake) {
    send = (data) => setImmediate(() => deliver(fake.handle(data)));
  } else {
    const fd = fs.openSync(findRawHid(), fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
    send = (data) => fs.writeSync(fd, Buffer.concat([Buffer.from([0]), Buffer.from(data)]));
    const buffer = Buffer.alloc(64);
    setInterval(() => {
      for (;;) {
        let bytesRead;
        try {
          bytesRead = fs.readSync(fd, buffer, 0, 64, null);
        } catch (err) {
          if (err.code === "EAGAIN") return;
          throw err;
        }
        deliver(buffer.subarray(0, bytesRead));
      }
    }, 1);
  }
  const device = {
    opened: false, vendorId: 0x3434, productId: 0xfe04,
    productName: fake ? fake.productName : "Keychron K3 Optical ANSI (hidraw)",
    collections: [{ usagePage: 0xff60, usage: 0x61 }],
    async open() { this.opened = true; },
    async sendReport(id, data) { send(data); },
    addEventListener(type, fn) { if (type === "inputreport") listeners.push(fn); },
  };
  return {
    requestDevice: async () => [device],
    getDevices: async () => [],
    addEventListener() {},
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 160; i++) { // 8 s: one write may wait for an EEPROM consolidation
    if (check()) return;
    await sleep(50);
  }
  throw new Error("timed out waiting for " + what);
}

async function main() {
  const fake = process.argv.includes("--fake") ? require("./fake_k3.js").createFakeK3() : null;
  console.log(fake ? "simulated keyboard (tools/fake_k3.js): this says nothing about the firmware" : "real keyboard over hidraw");
  const errors = [];
  const html = fs.readFileSync(path.join(root, "web", "k3-config.html"), "utf8");
  let hid;
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    beforeParse(window) {
      window.addEventListener("error", (event) => errors.push(event.error || event.message));
      window.confirm = () => true;
      Object.defineProperty(window.navigator, "hid", {
        get: () => hid || { requestDevice: async () => [], getDevices: async () => [], addEventListener() {} },
      });
    },
  });
  const { window } = dom;
  const doc = window.document;
  const $ = (id) => doc.getElementById(id);
  const all = (selector) => Array.from(doc.querySelectorAll(selector));
  const byText = (selector, text) => all(selector).find((node) => node.textContent === text);
  const toast = () => $("toast").textContent;
  const side = () => $("side-body").textContent;
  const keys = () => all("#keyboard .key");
  const keyAt = (row, col) => keys().find((k) => k.dataset.row === String(row) && k.dataset.col === String(col));
  const tab = (name) => doc.querySelector(`nav button[data-tab=${name}]`).click();
  const layer = (name) => byText("#layers button", name).click();

  // Before connecting: the keyboard is drawn from the firmware defaults, greyed out.
  assert.strictEqual(keys().length, 84);
  assert.ok(keys().every((k) => k.disabled));
  assert.strictEqual(keys()[0].textContent, "Esc");
  hid = bridgeHid(window, fake);

  $("connect").click();
  await until(() => doc.body.classList.contains("connected"), "connection");
  assert.strictEqual(keys().length, 84);
  assert.ok(keys().every((k) => !k.disabled));
  assert.strictEqual(keys()[0].dataset.code, "KC_ESC");
  console.log(`connected: ${$("status").textContent}; ${keys().length} keys; first row: ` +
    keys().slice(0, 16).map((k) => k.textContent).join(" | "));

  // Keys tab: select Win Fn + 1, give it F13 from the Function category.
  layer("Win Fn");
  assert.strictEqual($("os").textContent, "WIN");
  const target = () => keyAt(1, 1);
  const before = target().dataset.code;
  target().click();
  assert.ok(target().classList.contains("selected"));
  assert.ok(side().includes("Win Fn layer, key 1"), side());
  byText("#key-cats button", "Function").click();
  byText("#key-choices .chip", "F13").click();
  await until(() => target().dataset.code === "KC_F13", "chip assignment");
  assert.ok(byText("#key-choices .chip", "F13").classList.contains("on"));
  console.log(`keys: Win Fn + 1 ${before} -> ${target().dataset.code}, toast "${toast()}"`);

  // Own shortcut builder: Ctrl+Shift+Esc on the same key.
  const mod = (text) => byText("#key-builder .mods button", text);
  for (const name of ["Ctrl", "Shift", "Alt", "Win"]) {
    if (mod(name).classList.contains("on") !== (name === "Ctrl" || name === "Shift")) mod(name).click();
  }
  const select = doc.querySelector("#key-builder select");
  select.value = "KC_ESC";
  select.dispatchEvent(new window.Event("change"));
  assert.strictEqual(doc.querySelector("#key-builder .result strong").textContent, "Ctrl+Shift+Esc");
  assert.strictEqual(doc.querySelector("#key-builder .primary").textContent, "Put on Fn + 1");
  doc.querySelector("#key-builder .primary").click();
  await until(() => target().dataset.code === "LCTL(LSFT(KC_ESC))", "shortcut builder");
  console.log(`keys: builder -> ${target().dataset.code}, keycap "${target().textContent}", ` +
    `card "${doc.querySelector("#side-body .keyrow strong").textContent}"`);

  // "Restore default" puts the firmware default back; the free-form field takes any expression.
  const restoreButton = () => byText("#side-body button", "Restore default");
  assert.ok(!restoreButton().disabled);
  restoreButton().click();
  await until(() => restoreButton().disabled, "restore default");
  const standard = target().dataset.code;
  byText("#key-cats button", "Special").click();
  const field = () => doc.querySelector("#key-choices form input");
  const submit = () => doc.querySelector("#key-choices form").dispatchEvent(new window.Event("submit", { cancelable: true }));
  field().value = "KC_NOPE";
  submit();
  await until(() => $("toast").className.includes("error"), "error toast");
  assert.strictEqual(target().dataset.code, standard);
  const rejected = toast();
  field().value = before;
  submit();
  await until(() => target().dataset.code === before, "restore by expression");
  console.log(`keys: default is ${standard}; bad input rejected with "${rejected}"; back to ${target().dataset.code}`);

  // "Reset this layer" writes the default to every key that differs, which
  // would also drop the user's own keys on that layer: simulated keyboard only.
  if (fake) {
    layer("Mac Fn");
    assert.strictEqual(keyAt(3, 9).dataset.code, "LCTL(LGUI(KC_Q))");
    byText("#board-actions button", "Reset this layer").click();
    await until(() => toast() === "Mac Fn layer reset.", "layer reset");
    assert.strictEqual(keyAt(3, 9).dataset.code, "KC_TRNS");
    assert.ok(keyAt(3, 9).classList.contains("through"));
    console.log("keys: Reset this layer put Mac Fn back to the firmware defaults");
    layer("Win Fn");
  } else {
    console.log("keys: Reset this layer not exercised on the real keyboard");
  }
  keyAt(1, 2).click();
  const before2 = keyAt(1, 2).dataset.code;
  byText("#key-cats button", "Basic").click();

  // Shortcuts tab with no key selected: the choice waits for the next key clicked.
  keyAt(1, 2).click(); // deselect
  assert.ok(side().includes("Click a key on the keyboard"), side());
  tab("shortcuts");
  byText("#shortcut-cats button", "Windows").click();
  const row = (label) => all("#shortcut-list .shortcut").find((r) => r.firstChild.textContent === label);
  const places = (label) => Array.from(row(label).querySelectorAll(".place")).map((p) => p.firstChild.textContent);
  console.log(`shortcuts: Windows "Lock screen" is on ${JSON.stringify(places("Lock screen"))}, ` +
    `"Task view" on ${JSON.stringify(places("Task view"))}`);
  assert.deepStrictEqual(places("Snip an area"), []);
  assert.strictEqual(row("Snip an area").lastElementChild.textContent, "Put on a key");
  row("Snip an area").lastElementChild.click();
  assert.ok(side().includes("Click a key"), side());
  assert.ok($("keyboard").classList.contains("pending"));
  keyAt(1, 2).click();
  await until(() => places("Snip an area").length === 1, "shortcut placed");
  assert.deepStrictEqual(places("Snip an area"), ["Win: Fn + 2"]);
  assert.strictEqual(keyAt(1, 2).textContent, "Snip");
  assert.strictEqual(row("Task view").lastElementChild.textContent, "Put on Fn + 2");
  const placedToast = toast();
  row("Snip an area").querySelector(".place button").click();
  await until(() => places("Snip an area").length === 0, "shortcut removed");
  assert.strictEqual(keyAt(1, 2).dataset.code, before2);
  console.log(`shortcuts: toast "${placedToast}", then removed again with "${toast()}"`);

  // Escape cancels a waiting choice.
  keyAt(1, 2).click(); // deselect
  row("Task view").lastElementChild.click();
  assert.ok($("keyboard").classList.contains("pending"));
  doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
  assert.ok(!$("keyboard").classList.contains("pending"));

  // Macros tab.
  tab("macros");
  const slots = () => all("#macro-list button");
  assert.strictEqual(slots().length, 16);
  slots()[14].click();
  const box = $("macro-text");
  const type = (text) => {
    box.value = text;
    box.dispatchEvent(new window.Event("input"));
  };
  const oldMacro = box.value;
  type("page test{100}{KC_ENT}");
  assert.ok($("macro-title").textContent.includes("not saved"));
  const usage = `${$("macro-bytes").textContent} ${$("macro-usage").textContent}`;
  $("macro-save").click();
  await until(() => toast().startsWith("Macros saved"), "macro save");
  assert.ok(!$("macro-title").textContent.includes("not saved"));
  console.log(`macros: saved M14, ${usage}, toast "${toast()}"`);
  type("{bad");
  assert.ok(box.classList.contains("invalid") && slots()[14].classList.contains("invalid"));
  assert.ok($("macro-usage").textContent.startsWith("M14:"));
  type(oldMacro);
  $("toast").textContent = "";
  $("macro-save").click();
  await until(() => toast().startsWith("Macros saved"), "macro restore");
  console.log(`macros: invalid text flagged; M14 restored, ${$("macro-bytes").textContent} ${$("macro-usage").textContent}`);

  // Lighting tab: effect chips and sliders; switch the effect and switch back.
  tab("lighting");
  const table = JSON.parse(fs.readFileSync(path.join(root, "tools", "keycodes-develop.json")));
  const effects = () => all("#rgb-effects .chip");
  assert.strictEqual(effects().length, table.rgb_effects.length);
  const effectBefore = effects().findIndex((chip) => chip.classList.contains("on"));
  const other = effectBefore === 2 ? 1 : 2;
  effects()[other].click();
  await until(() => effects()[other].classList.contains("on"), "effect change");
  effects()[effectBefore].click();
  await until(() => effects()[effectBefore].classList.contains("on"), "effect restore");
  $("rgb-brightness").dispatchEvent(new window.Event("input")); // writes the value it already has
  await sleep(200);
  console.log(`lighting: effect "${effects()[effectBefore].textContent}" (switched to "${effects()[other].textContent}" and back), ` +
    `brightness ${$("rgb-brightness").value}, speed ${$("rgb-speed").value}, hue ${$("rgb-hue").value}, sat ${$("rgb-sat").value}`);

  // Per-key colours, when the firmware has them: the keyboard on top becomes
  // the canvas. Nothing is saved; loading the profile again drops the changes.
  const perkeyView = byText("#light-cats button", "Colour per key");
  if (!perkeyView) {
    console.log("per-key: not offered, this firmware has no per-key colours");
  } else {
    perkeyView.click();
    assert.ok($("keyboard").classList.contains("paint"));
    assert.ok(!$("light-perkey").hidden && $("light-effect").hidden);
    const swatches = () => all("#perkey-palette button");
    assert.strictEqual(keys().length, 84);
    assert.strictEqual(swatches().length, 16);
    const wasEnabled = $("perkey-enabled").checked;
    if (!wasEnabled) {
      $("perkey-enabled").checked = true;
      $("perkey-enabled").dispatchEvent(new window.Event("change"));
      await until(() => effects().at(-1).classList.contains("on"), "per-key effect");
    }
    swatches()[4].click(); // brush = palette entry 4
    const colour = () => swatches()[4].style.background;
    const beforePaint = keys()[0].style.background;
    keys()[0].dispatchEvent(new window.MouseEvent("mousedown", { buttons: 1, bubbles: true, cancelable: true }));
    await until(() => keys()[0].style.background === colour(), "painted key");
    $("perkey-color").value = "#123456";
    $("perkey-color").dispatchEvent(new window.Event("input"));
    await until(() => swatches()[4].title.endsWith("#123456"), "palette edit");
    $("perkey-game").click();
    await sleep(300);
    const lit = keys().filter((k) => k.style.background === colour()).length;
    assert.strictEqual(lit, 8);
    console.log(`per-key: painted Esc (${beforePaint} -> ${colour()}), colour 5 -> #123456, preset lights ${lit} keys`);
    all("#layers button").find((b) => b.classList.contains("on")).click(); // load the stored profile again
    await until(() => !swatches()[4].title.endsWith("#123456"), "profile reload");
    if (!wasEnabled) {
      $("perkey-enabled").checked = false;
      $("perkey-enabled").dispatchEvent(new window.Event("change"));
      await until(() => effects()[effectBefore].classList.contains("on"), "effect restored");
    }
    console.log(`per-key: unsaved changes dropped on reload, effect back to "${effects()[effectBefore].textContent}"`);
    byText("#light-cats button", "Effect").click();
    assert.ok(!$("keyboard").classList.contains("paint"));
  }

  assert.deepStrictEqual(errors, []);
  console.log("page: no script errors");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
