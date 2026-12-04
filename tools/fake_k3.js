// A simulated K3 for the page tests: answers the VIA commands that web/src/via.js
// sends, from memory. It lets the page be exercised and rendered with no
// keyboard attached.
//
// It follows the firmware where the page depends on it (keymap, macros, RGB
// matrix channel, the per-key colour channel of the custom keymap). It is not
// the firmware: timing, EEPROM wear levelling and the real macro buffer size
// are not modelled, so a pass here says nothing about the keyboard itself.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const root = path.dirname(__dirname);
const K3 = require(path.join(root, "web", "src", "via.js"));

const LAYERS = 4;
const MACROS = 16;
const MACRO_BYTES = 300; // assumed; the real size is whatever the firmware reports
const PERKEY = { profiles: 2, colors: 16, leds: 84, mode: 23 }; // mode: index of CUSTOM_PER_KEY

function createFakeK3(keymapFile = path.join(root, "keymap", "current.json")) {
  const table = JSON.parse(fs.readFileSync(path.join(root, "tools", "keycodes-develop.json")));
  const kc = new K3.Keycodes(table);
  const load = (file) => {
    const doc = JSON.parse(fs.readFileSync(file));
    const keymap = new Uint16Array(LAYERS * K3.ROWS * K3.COLS);
    Object.values(doc.layers).forEach((rows, layer) => rows.forEach((names, row) => {
      K3.LAYOUT.filter(([r]) => r === row).forEach(([r, c], i) => {
        keymap[(layer * K3.ROWS + r) * K3.COLS + c] = kc.parse(names[i]);
      });
    }));
    return { keymap, macros: doc.macros || [] };
  };
  const defaults = load(path.join(root, "keymap", "develop-default.json")).keymap;
  const start = load(keymapFile);
  const keymap = Uint16Array.from(start.keymap);
  const macros = new Uint8Array(MACRO_BYTES);
  macros.set(K3.joinMacros(start.macros.slice(0, MACROS).map((text) => K3.encodeMacro(text, kc))));

  const rgb = { brightness: 160, effect: 1, speed: 128, hue: 0, sat: 255 };
  let effectBeforePerkey = rgb.effect;
  const blank = () => ({
    palette: [[0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255], [255, 0, 255], [255, 255, 255],
      [255, 128, 0], [128, 0, 255], [0, 128, 255], [255, 0, 128], [128, 255, 0], [64, 64, 64], [128, 128, 128], [255, 200, 150]],
    keys: Array(PERKEY.leds).fill(0),
  });
  const copy = (p) => ({ palette: p.palette.map((c) => c.slice()), keys: p.keys.slice() });
  const stored = [blank(), blank()];
  // Profile 1 as the user set it up: red under W A S D and the arrows.
  for (const led of [33, 47, 48, 49, 72, 81, 82, 83]) stored[0].keys[led] = 1;
  let active = 0;
  let working = copy(stored[0]);

  // Takes one 32-byte report, returns the 32-byte reply.
  function handle(report) {
    const q = Uint8Array.from(report).subarray(-32);
    const r = Uint8Array.from(q);
    const offset = (q[1] << 8) | q[2];
    switch (q[0]) {
      case 0x01: // protocol version
        r[1] = K3.VIA_PROTOCOL >> 8;
        r[2] = K3.VIA_PROTOCOL & 0xff;
        break;
      case 0x02: // keyboard value: uptime and the rest read as zero
        r.fill(0, 2);
        break;
      case 0x04: { // get keycode
        const value = keymap[(q[1] * K3.ROWS + q[2]) * K3.COLS + q[3]];
        r[4] = value >> 8;
        r[5] = value & 0xff;
        break;
      }
      case 0x05: // set keycode
        keymap[(q[1] * K3.ROWS + q[2]) * K3.COLS + q[3]] = (q[4] << 8) | q[5];
        break;
      case 0x06: // keymap reset
        keymap.set(defaults);
        break;
      case 0x07: // custom set
      case 0x08: // custom get
      case 0x09: // custom save
        if (!custom(q, r)) r[0] = 0xff;
        break;
      case 0x0c:
        r[1] = MACROS;
        break;
      case 0x0d:
        r[1] = MACRO_BYTES >> 8;
        r[2] = MACRO_BYTES & 0xff;
        break;
      case 0x0e: // macro get buffer
        r.set(macros.subarray(offset, offset + q[3]), 4);
        break;
      case 0x0f: // macro set buffer
        macros.set(q.subarray(4, 4 + q[3]), offset);
        break;
      case 0x10:
        macros.fill(0);
        break;
      case 0x11:
        r[1] = LAYERS;
        break;
      case 0x12: // keymap get buffer, big-endian keycodes
        for (let i = 0; i < q[3]; i++) {
          const value = keymap[(offset + i) >> 1];
          r[4 + i] = (offset + i) & 1 ? value & 0xff : value >> 8;
        }
        break;
      default:
        r[0] = 0xff;
    }
    return r;
  }

  // Channel 3: RGB matrix. Channel 0: per-key colours of the custom keymap.
  function custom(q, r) {
    const [command, channel, id] = q;
    const set = command === 0x07;
    if (command === 0x09) return channel === 3 || (channel === 0 && ((stored[active] = copy(working)), true));
    if (channel === 3) {
      if (id === 1 || id === 2 || id === 3) {
        const name = { 1: "brightness", 2: "effect", 3: "speed" }[id];
        if (set) rgb[name] = q[3];
        else r[3] = rgb[name];
      } else if (id === 4) {
        if (set) [rgb.hue, rgb.sat] = [q[3], q[4]];
        else [r[3], r[4]] = [rgb.hue, rgb.sat];
      } else {
        return false;
      }
      return true;
    }
    if (channel !== 0) return false;
    if (id === 1) { // info, or select a profile
      if (set) {
        active = q[3] % PERKEY.profiles;
        working = copy(stored[active]);
      } else {
        r.set([active, PERKEY.profiles, PERKEY.colors, PERKEY.leds, PERKEY.mode], 3);
      }
    } else if (id === 2) { // palette entry
      if (set) working.palette[q[3]] = [q[4], q[5], q[6]];
      else r.set(working.palette[q[3]], 4);
    } else if (id === 3) { // palette index per LED
      if (set) working.keys.splice(q[3], q[4], ...q.subarray(5, 5 + q[4]));
      else r.set(working.keys.slice(q[3], q[3] + q[4]), 5);
    } else if (id === 4) { // effect on or off
      if (!set) {
        r[3] = rgb.effect === PERKEY.mode ? 1 : 0;
      } else if (q[3] && rgb.effect !== PERKEY.mode) {
        effectBeforePerkey = rgb.effect;
        rgb.effect = PERKEY.mode;
      } else if (!q[3] && rgb.effect === PERKEY.mode) {
        rgb.effect = effectBeforePerkey;
      }
    } else {
      return false;
    }
    return true;
  }

  return { handle, productName: "Keychron K3 Optical ANSI (simulated)" };
}

module.exports = { createFakeK3 };
