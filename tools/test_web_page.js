#!/usr/bin/env node
// End-to-end smoke test of web/k3-config.html without a browser.
//
// The bundled page runs inside jsdom with a stand-in for navigator.hid that
// forwards reports to the keyboard's hidraw node. Clicks go through the same
// handlers Chrome would call. Layout and styling are not covered.
//
// Needs jsdom:  (cd third_party/_node && npm install jsdom)
// Changes one key and one macro on the keyboard and restores both.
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
function fakeHid(window) {
  const fd = fs.openSync(findRawHid(), fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
  const listeners = [];
  const device = {
    opened: false, vendorId: 0x3434, productId: 0xfe04, productName: "Keychron K3 Optical ANSI (hidraw)",
    collections: [{ usagePage: 0xff60, usage: 0x61 }],
    async open() { this.opened = true; },
    async sendReport(id, data) { fs.writeSync(fd, Buffer.concat([Buffer.from([id]), Buffer.from(data)])); },
    addEventListener(type, fn) { if (type === "inputreport") listeners.push(fn); },
  };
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
      const copy = new window.Uint8Array(buffer.subarray(0, bytesRead));
      for (const fn of listeners) fn({ data: new window.DataView(copy.buffer) });
    }
  }, 1);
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
  const toast = () => $("toast").textContent;
  hid = fakeHid(window);

  $("connect").click();
  await until(() => doc.body.classList.contains("connected"), "connection");
  const keys = () => Array.from(doc.querySelectorAll("#keyboard .key"));
  assert.strictEqual(keys().length, 84);
  assert.strictEqual(keys()[0].textContent, "Esc");
  console.log(`connected: ${$("status").textContent}; ${keys().length} keys; first row: ` +
    keys().slice(0, 16).map((k) => k.textContent).join(" | "));

  // Keys tab: Win Fn layer, key "1" -> preset "Lock Mac", then back.
  Array.from(doc.querySelectorAll("#layers button")).find((b) => b.textContent === "Win Fn").click();
  const target = () => keys().find((k) => k.style.left.startsWith("calc(1 ") && k.style.top.startsWith("calc(1 "));
  const before = target().title;
  target().click();
  assert.ok($("assign").textContent.includes("Win Fn layer, key [1,1]"));
  Array.from(doc.querySelectorAll("#assign button")).find((b) => b.textContent === "Lock Mac").click();
  await until(() => target().title === "LCTL(LGUI(KC_Q))", "preset assignment");
  console.log(`keys: [1,1] on Win Fn ${before} -> ${target().title} ("${target().textContent}"), toast "${toast()}"`);

  // Shortcut builder: Ctrl+Shift+Esc.
  const boxes = Array.from(doc.querySelectorAll("#assign input[type=checkbox]"));
  boxes.find((b) => b.value === "LCTL").checked = true;
  boxes.find((b) => b.value === "LSFT").checked = true;
  doc.querySelector("#assign select").value = "KC_ESC";
  Array.from(doc.querySelectorAll("#assign button")).find((b) => b.textContent === "Assign shortcut").click();
  await until(() => target().title === "LCTL(LSFT(KC_ESC))", "shortcut builder");
  console.log(`keys: shortcut builder -> ${target().title} ("${target().textContent}")`);

  // Free-form field restores the original value. The panel is rebuilt after
  // every assignment, so look the field up again each time.
  const field = () => doc.querySelector("#assign form input");
  field().value = before;
  doc.querySelector("#assign form").dispatchEvent(new window.Event("submit", { cancelable: true }));
  await until(() => target().title === before, "restore by expression");
  console.log(`keys: restored to ${target().title}`);

  // A bad expression is reported and changes nothing.
  field().value = "KC_NOPE";
  doc.querySelector("#assign form").dispatchEvent(new window.Event("submit", { cancelable: true }));
  await until(() => $("toast").className.includes("error"), "error toast");
  assert.strictEqual(target().title, before);
  console.log(`keys: bad input rejected with "${toast()}"`);

  // Shortcuts tab: the lock shortcuts already on the keyboard are listed;
  // put "Snip an area" on Win Fn + 2, check the list, remove it again.
  const rowOf = (label, group) => {
    const rows = Array.from(doc.querySelectorAll("#shortcut-list > div"));
    const start = rows.findIndex((r) => r.className === "group-title" && r.textContent === group);
    return rows.slice(start + 1).find((r) => r.firstChild.textContent === label);
  };
  const chipsOf = (label, group) =>
    Array.from(rowOf(label, group).querySelectorAll(".chip")).map((c) => c.firstChild.textContent);
  console.log(`shortcuts: Mac "Lock screen" is on ${JSON.stringify(chipsOf("Lock screen", "Mac"))}, ` +
    `Windows "Task view" on ${JSON.stringify(chipsOf("Task view", "Windows"))}`);
  assert.ok($("shortcut-picker").hidden);
  assert.deepStrictEqual(chipsOf("Snip an area", "Windows"), []);
  rowOf("Snip an area", "Windows").lastElementChild.click(); // "Put on a key"
  assert.ok(!$("shortcut-picker").hidden);
  Array.from(doc.querySelectorAll("#shortcut-layers button")).find((b) => b.textContent === "Win Fn").click();
  const pick = Array.from(doc.querySelectorAll("#shortcut-keyboard .key"))
    .find((k) => k.style.left.startsWith("calc(2 ") && k.style.top.startsWith("calc(1 "));
  pick.click();
  await until(() => chipsOf("Snip an area", "Windows").length === 1, "shortcut placed");
  assert.deepStrictEqual(chipsOf("Snip an area", "Windows"), ["Win: Fn + 2"]);
  assert.ok($("shortcut-picker").hidden);
  const placedToast = toast();
  rowOf("Snip an area", "Windows").querySelector(".chip button").click();
  await until(() => chipsOf("Snip an area", "Windows").length === 0, "shortcut removed");
  console.log(`shortcuts: toast "${placedToast}", then removed again with "${toast()}"`);

  // Macros tab.
  const macroInputs = () => Array.from(doc.querySelectorAll("#macro-list input"));
  assert.strictEqual(macroInputs().length, 16);
  const oldMacro = macroInputs()[14].value;
  macroInputs()[14].value = "page test{100}{KC_ENT}";
  macroInputs()[14].dispatchEvent(new window.Event("input"));
  const usage = $("macro-usage").textContent;
  $("macro-save").click();
  await until(() => toast().startsWith("Macros saved"), "macro save");
  console.log(`macros: saved M14, ${usage}, toast "${toast()}"`);
  macroInputs()[14].value = "{bad";
  macroInputs()[14].dispatchEvent(new window.Event("input"));
  assert.ok(macroInputs()[14].classList.contains("invalid"));
  macroInputs()[14].value = oldMacro;
  macroInputs()[14].dispatchEvent(new window.Event("input"));
  $("toast").textContent = "";
  $("macro-save").click();
  await until(() => toast().startsWith("Macros saved"), "macro restore");
  console.log(`macros: invalid text flagged; M14 restored, ${$("macro-usage").textContent}`);

  // Lighting tab: controls are filled; setting the current brightness is a no-op write.
  const table = JSON.parse(fs.readFileSync(path.join(root, "tools", "keycodes-develop.json")));
  assert.strictEqual($("rgb-effect").options.length, table.rgb_effects.length);
  const brightness = $("rgb-brightness").value;
  $("rgb-brightness").dispatchEvent(new window.Event("input"));
  await sleep(200);
  console.log(`lighting: effect "${$("rgb-effect").selectedOptions[0].textContent}", brightness ${brightness}, ` +
    `speed ${$("rgb-speed").value}, hue ${$("rgb-hue").value}, sat ${$("rgb-sat").value}`);

  // Per-key colours, when the firmware has them. Nothing is saved: loading
  // the profile again at the end drops the changes.
  if ($("perkey").hidden) {
    console.log("per-key: section hidden, this firmware has no per-key colours");
  } else {
    const pkKeys = () => Array.from(doc.querySelectorAll("#perkey-keyboard .key"));
    const swatches = () => Array.from(doc.querySelectorAll("#perkey-palette button"));
    assert.strictEqual(pkKeys().length, 84);
    assert.strictEqual(swatches().length, 16);
    const effectBefore = $("rgb-effect").value;
    const wasEnabled = $("perkey-enabled").checked;
    if (!wasEnabled) {
      $("perkey-enabled").checked = true;
      $("perkey-enabled").dispatchEvent(new window.Event("change"));
      await until(() => $("rgb-effect").selectedOptions[0].textContent === "custom per key", "per-key effect");
    }
    swatches()[4].click(); // brush = palette entry 4
    const before = pkKeys()[0].style.background;
    pkKeys()[0].dispatchEvent(new window.MouseEvent("mousedown", { buttons: 1, bubbles: true, cancelable: true }));
    await until(() => pkKeys()[0].style.background === swatches()[4].style.background, "painted key");
    $("perkey-color").value = "#123456";
    $("perkey-color").dispatchEvent(new window.Event("input"));
    await until(() => swatches()[4].title.endsWith("#123456"), "palette edit");
    $("perkey-game").click();
    await sleep(300);
    const lit = pkKeys().filter((k) => k.style.background === swatches()[4].style.background).length;
    assert.strictEqual(lit, 8);
    console.log(`per-key: painted Esc (${before} -> ${pkKeys()[0].style.background}), palette 4 -> #123456, preset lights ${lit} keys`);
    $("perkey-profile").dispatchEvent(new window.Event("change")); // reload the stored profile
    await until(() => !swatches()[4].title.endsWith("#123456"), "profile reload");
    if (!wasEnabled) {
      $("perkey-enabled").checked = false;
      $("perkey-enabled").dispatchEvent(new window.Event("change"));
      await until(() => $("rgb-effect").value === effectBefore, "effect restored");
    }
    console.log(`per-key: unsaved changes dropped on reload, effect back to "${$("rgb-effect").selectedOptions[0].textContent}"`);
  }

  assert.deepStrictEqual(errors, []);
  console.log("page: no script errors");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
