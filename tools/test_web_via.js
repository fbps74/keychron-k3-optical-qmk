#!/usr/bin/env node
// Tests for web/src/via.js, the logic behind the configuration page.
//
//   node tools/test_web_via.js           offline checks only
//   node tools/test_web_via.js --device  also talk to the keyboard through
//                                        /dev/hidraw (same code path the page
//                                        uses over WebHID)
//
// The device test writes one macro and one key, reads them back and restores
// both. Run it only when nothing else is using the raw HID interface.
"use strict";
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.dirname(__dirname);
const K3 = require(path.join(root, "web", "src", "via.js"));
const table = JSON.parse(fs.readFileSync(path.join(root, "tools", "keycodes-develop.json")));
const kc = new K3.Keycodes(table);

// --- offline -------------------------------------------------------------
assert.strictEqual(K3.LAYOUT.length, 84);
assert.strictEqual(new Set(K3.LAYOUT.map(([r, c]) => r * 16 + c)).size, 84);

// Every value in the table survives format -> parse.
for (const value of new Set(Object.values(table.keycodes))) {
  assert.strictEqual(kc.parse(kc.format(value)), value, `round trip 0x${value.toString(16)}`);
}

// Same answers as the Python CLI for a set of expressions.
const expressions = ["KC_ESC", "KC_TRNS", "QK_BOOT", "MO(1)", "TO(2)", "TG(3)", "TT(1)", "OSL(2)", "DF(0)",
  "LT(1, KC_SPC)", "MT(0x01, KC_ESC)", "LCTL(LGUI(KC_Q))", "LSFT(LGUI(KC_4))", "RCTL(KC_A)", "LALT(LGUI(KC_SPC))",
  "RM_TOGG", "RM_NEXT", "MC_0", "MC_15", "KC_MCTL", "KC_LPAD", "KC_BRIU", "KC_MPLY", "0x7C00"];
const py = `
import sys, json
sys.path.insert(0, ${JSON.stringify(path.join(root, "tools"))})
import k3via
kc = k3via.Keycodes(0x000D)
out = {}
for e in json.loads(sys.argv[1]):
    v = kc.parse(e)
    out[e] = [v, kc.format(v)]
macro = 'Hi{KC_ENT}{+KC_LSFT}a{-KC_LSFT}{250}x {{y}}'
print(json.dumps({"k": out, "macro": list(k3via.encode_macro(macro, kc)), "text": macro}))
`;
const ref = JSON.parse(execFileSync("python3", ["-c", py, JSON.stringify(expressions)], { encoding: "utf8" }));
for (const [expr, [value, name]] of Object.entries(ref.k)) {
  assert.strictEqual(kc.parse(expr), value, expr);
  assert.strictEqual(kc.format(value), name, expr);
}
assert.deepStrictEqual(Array.from(K3.encodeMacro(ref.text, kc)), ref.macro);
assert.strictEqual(K3.decodeMacro(Uint8Array.from(ref.macro), kc), ref.text);
const joined = K3.joinMacros([Uint8Array.from([65]), new Uint8Array(0), Uint8Array.from([66, 67])]);
assert.deepStrictEqual(Array.from(joined), [65, 0, 0, 66, 67, 0]);
assert.deepStrictEqual(K3.splitMacros(joined, 4).map((m) => Array.from(m)), [[65], [], [66, 67], []]);
assert.throws(() => kc.parse("KC_NOPE"));
assert.throws(() => K3.encodeMacro("{MO(1)}", kc));
console.log(`offline: ok (${new Set(Object.values(table.keycodes)).size} keycode values, ${expressions.length} expressions vs Python)`);

if (!process.argv.includes("--device")) process.exit(0);

// --- device --------------------------------------------------------------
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

// Non-blocking reads, polled: a blocking read on hidraw would keep a libuv
// worker thread stuck and stop the process from exiting.
function openTransport(node) {
  const fd = fs.openSync(node, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
  const transport = {
    onReport: null,
    async send(report) {
      fs.writeSync(fd, Buffer.concat([Buffer.from([0]), Buffer.from(report)])); // report id 0 + payload
    },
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
      if (transport.onReport) transport.onReport(Uint8Array.from(buffer.subarray(0, bytesRead)));
    }
  }, 1);
  return transport;
}

async function main() {
  // Reference export first: replies to another process's commands are
  // delivered to every open hidraw handle, ours included.
  const cli = path.join(root, "tools", "k3via.py");
  const tmp = path.join(require("node:os").tmpdir(), `k3-keymap-${process.pid}.json`);
  execFileSync("python3", [cli, "export", tmp]);
  const expected = Object.values(JSON.parse(fs.readFileSync(tmp)).layers);
  fs.unlinkSync(tmp);

  const node = findRawHid();
  const transport = openTransport(node);

  const via = new K3.ViaDevice(transport);
  assert.strictEqual(await via.protocolVersion(), K3.VIA_PROTOCOL);
  assert.strictEqual(await via.layerCount(), 4);
  console.log(`device: ${node}, protocol 0x${K3.VIA_PROTOCOL.toString(16)}, uptime ${(await via.uptime()).toFixed(1)} s`);

  // Keymap equals what the Python CLI reads.
  const keymap = await via.readKeymap();
  const names = keymap.map((layer) => range6().map((row) =>
    K3.LAYOUT.filter(([r]) => r === row).map(([r, c]) => kc.format(layer[r][c]))));
  assert.deepStrictEqual(names, expected);
  console.log("device: keymap identical to the Python CLI export");

  // Macro write, read back, restore.
  const { count, size } = await via.macroInfo();
  const before = await via.readMacros();
  const macros = K3.splitMacros(before, count);
  macros[15] = K3.encodeMacro("js test{100}{KC_ENT}", kc);
  await via.writeMacros(K3.joinMacros(macros));
  const after = K3.splitMacros(await via.readMacros(), count);
  assert.strictEqual(K3.decodeMacro(after[15], kc), "js test{100}{KC_ENT}");
  await via.writeMacros(before);
  assert.deepStrictEqual(Array.from(await via.readMacros()), Array.from(before));
  console.log(`device: macro write/read back/restore ok (${count} slots, ${size} bytes)`);

  // Key write, read back, restore (Win Fn layer, key "1").
  const old = await via.getKeycode(3, 1, 1);
  await via.setKeycode(3, 1, 1, kc.parse("MC_15"));
  assert.strictEqual(await via.getKeycode(3, 1, 1), kc.parse("MC_15"));
  await via.setKeycode(3, 1, 1, old);
  console.log("device: key write/read back/restore ok");

  // RGB: read, set the same values, read again.
  const rgb = await via.rgbGet();
  await via.rgbSet("brightness", rgb.brightness);
  await via.rgbSet("color", rgb.hue, rgb.sat);
  assert.deepStrictEqual(await via.rgbGet(), rgb);
  console.log(`device: rgb ${JSON.stringify(rgb)}`);

  // Per-key colour profiles, when the firmware has them.
  const info = await via.perkeyInfo();
  if (!info) {
    console.log("device: no per-key colours in this firmware");
  } else {
    assert.deepStrictEqual([info.profiles, info.colors, info.leds], [2, 16, 84]);
    const startProfile = info.active;
    const wasEnabled = await via.perkeyEnabled();
    const effectBefore = (await via.rgbGet()).effect;
    await via.perkeySelect(0);
    const palette = await via.perkeyPalette(info.colors);
    const keys = await via.perkeyKeys(info.leds);
    assert.strictEqual(keys.length, 84);
    const lit = keys.map((v, led) => (v ? led : -1)).filter((led) => led >= 0);
    console.log(`device: per-key profile 1: palette[1] = ${palette[1]}, lit LEDs ${lit.join(",")}`);

    // Edit the working copy and read it back.
    await via.perkeySetColor(5, 1, 2, 3);
    await via.perkeySetKeys(0, Array.from({ length: 84 }, (_, i) => i % 16));
    assert.deepStrictEqual((await via.perkeyPalette(info.colors))[5], [1, 2, 3]);
    assert.deepStrictEqual(await via.perkeyKeys(info.leds), Array.from({ length: 84 }, (_, i) => i % 16));
    // Not saved: selecting the profile again brings the stored one back.
    await via.perkeySelect(0);
    assert.deepStrictEqual(await via.perkeyPalette(info.colors), palette);
    assert.deepStrictEqual(await via.perkeyKeys(info.leds), keys);

    // Save survives a profile switch; then put the original back.
    await via.perkeySetKeys(83, [7]);
    await via.perkeySave();
    await via.perkeySelect(1);
    assert.strictEqual((await via.perkeyInfo()).active, 1);
    await via.perkeySelect(0);
    assert.strictEqual((await via.perkeyKeys(info.leds))[83], 7);
    await via.perkeySetKeys(0, keys);
    await via.perkeySave();
    await via.perkeySelect(0);
    assert.deepStrictEqual(await via.perkeyKeys(info.leds), keys);

    // Enable switches the RGB matrix effect, disable switches it back.
    await via.perkeySetEnabled(true);
    assert.strictEqual((await via.rgbGet()).effect, info.mode);
    await via.perkeySetEnabled(false);
    assert.notStrictEqual((await via.rgbGet()).effect, info.mode);
    if (wasEnabled) await via.perkeySetEnabled(true);
    else await via.rgbSet("effect", effectBefore);
    await via.perkeySelect(startProfile);
    console.log("device: per-key edit, reload, save, profile switch and enable/disable ok");
  }

  // A burst of queued commands keeps its order.
  const uptimes = await Promise.all(Array.from({ length: 200 }, () => via.uptime()));
  assert.ok(uptimes.every((t, i) => i === 0 || t >= uptimes[i - 1]));
  console.log("device: 200 queued requests answered in order");
  process.exit(0);
}

function range6() {
  return [0, 1, 2, 3, 4, 5];
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
