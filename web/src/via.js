// VIA protocol 13 for the Keychron K3 optical ANSI (SonixQMK sn32_develop).
//
// Pure logic, no DOM: keycode names, macro text format and the VIA command
// layer over an abstract transport. The page backs the transport with WebHID;
// tools/test_web_via.js backs it with /dev/hidraw to test against the keyboard.
"use strict";

const VIA_PROTOCOL = 0x000d;
const ROWS = 6;
const COLS = 16;
const CHUNK = 28; // payload bytes per buffer command
// A write that makes the firmware consolidate its emulated EEPROM is answered
// only after the flash erase, measured at 1.8 s on this keyboard.
const REPLY_TIMEOUT_MS = 5000;
const LAYER_NAMES = ["Mac", "Mac Fn", "Win", "Win Fn"];

// Physical layout (LAYOUT_75_ansi): [matrix row, matrix col, x, width] in key units.
const LAYOUT = [
  ...range(16).map((c) => [0, c, c, 1]),
  ...range(13).map((c) => [1, c, c, 1]), [1, 13, 13, 2], [1, 15, 15, 1],
  [2, 0, 0, 1.5], ...range(12).map((i) => [2, i + 1, i + 1.5, 1]), [2, 13, 13.5, 1.5], [2, 15, 15, 1],
  [3, 0, 0, 1.75], ...range(11).map((i) => [3, i + 1, i + 1.75, 1]), [3, 13, 12.75, 2.25], [3, 15, 15, 1],
  [4, 0, 0, 2.25], ...range(10).map((i) => [4, i + 2, i + 2.25, 1]), [4, 13, 12.25, 1.75], [4, 14, 14, 1], [4, 15, 15, 1],
  [5, 0, 0, 1.25], [5, 1, 1.25, 1.25], [5, 2, 2.5, 1.25], [5, 6, 3.75, 6.25],
  ...range(6).map((i) => [5, i + 10, i + 10, 1]),
];

// VIA command ids (quantum/via.h).
const CMD = {
  GET_PROTOCOL_VERSION: 0x01, GET_KEYBOARD_VALUE: 0x02, GET_KEYCODE: 0x04, SET_KEYCODE: 0x05,
  KEYMAP_RESET: 0x06, CUSTOM_SET: 0x07, CUSTOM_GET: 0x08, CUSTOM_SAVE: 0x09,
  MACRO_GET_COUNT: 0x0c, MACRO_GET_BUFFER_SIZE: 0x0d, MACRO_GET_BUFFER: 0x0e, MACRO_SET_BUFFER: 0x0f,
  MACRO_RESET: 0x10, GET_LAYER_COUNT: 0x11, KEYMAP_GET_BUFFER: 0x12, UNHANDLED: 0xff,
};
const RGB_MATRIX_CHANNEL = 3;
const RGB_VALUE = { brightness: 1, effect: 2, speed: 3, color: 4 };
const SS = { PREFIX: 1, TAP: 1, DOWN: 2, UP: 3, DELAY: 4 }; // send_string codes
const MOD_FUNCS = { LCTL: 0x01, LSFT: 0x02, LALT: 0x04, LGUI: 0x08, RCTL: 0x11, RSFT: 0x12, RALT: 0x14, RGUI: 0x18 };
const PREFERRED = ["QK_BOOT", "KC_LGUI", "KC_RGUI", "KC_RALT", "KC_LCTL", "KC_RCTL", "KC_LALT", "KC_LSFT", "KC_RSFT", "KC_NO", "KC_TRNS",
  "PK_TOGG", "PK_NEXT"];
// Per-key colour profiles of the custom keymap: VIA custom channel 0.
const PERKEY = { CHANNEL: 0, INFO: 1, PALETTE: 2, KEYS: 3, ENABLE: 4, CHUNK: 24 };

function range(n) {
  return Array.from({ length: n }, (_, i) => i);
}

class Keycodes {
  // table: {keycodes: {name: value}, aliases: {alias: name}} from tools/keycodes-develop.json
  constructor(table) {
    this.value = new Map(Object.entries(table.keycodes));
    for (const [alias, target] of Object.entries(table.aliases || {})) this.value.set(alias, table.keycodes[target]);
    const q = (name) => this.value.get(name);
    // Shortest name wins for display; QK_ range markers are not key names.
    this.name = new Map();
    for (const [name, value] of this.value) {
      const isRange = name.startsWith("QK_") && (name.endsWith("_MAX") || this.value.has(name + "_MAX"));
      if (isRange || name === "SAFE_RANGE" || name.startsWith("_") || name.startsWith("X")) continue;
      const best = this.name.get(value);
      if (best === undefined || name.length < best.length || (name.length === best.length && name < best)) {
        this.name.set(value, name);
      }
    }
    for (const name of PREFERRED) if (this.value.has(name)) this.name.set(q(name), name);
    this.qkMods = q("QK_MODS");
    this.qkLayerTap = q("QK_LAYER_TAP");
    this.qkModTap = q("QK_MOD_TAP");
    this.layerFuncs = {
      MO: q("QK_MOMENTARY"), DF: q("QK_DEF_LAYER"), TG: q("QK_TOGGLE_LAYER"),
      OSL: q("QK_ONE_SHOT_LAYER"), TT: q("QK_LAYER_TAP_TOGGLE"), TO: q("QK_TO"),
    };
    this.macroBase = q("QK_MACRO_0");
  }

  macroKeycode(index) {
    return this.format(this.macroBase + index);
  }

  parse(text) {
    text = text.trim();
    if (/^0[xX][0-9a-fA-F]{1,4}$/.test(text)) return parseInt(text, 16);
    if (this.value.has(text)) return this.value.get(text);
    const match = /^(\w+)\((.*)\)$/.exec(text);
    if (!match) throw new Error(`unknown keycode: ${text}`);
    const func = match[1];
    const args = splitArgs(match[2]);
    if (func in this.layerFuncs && args.length === 1) return this.layerFuncs[func] | (toInt(args[0]) & 0x1f);
    if (func === "LT" && args.length === 2) return this.qkLayerTap | ((toInt(args[0]) & 0xf) << 8) | this.basic(args[1]);
    if (func === "MT" && args.length === 2) return this.qkModTap | ((toInt(args[0]) & 0x1f) << 8) | this.basic(args[1]);
    if (func in MOD_FUNCS && args.length === 1) {
      const inner = this.parse(args[0]);
      if (inner >= 0x2000) throw new Error(`${func}() needs a basic or modified keycode: ${text}`);
      return inner | (MOD_FUNCS[func] << 8);
    }
    throw new Error(`unknown keycode: ${text}`);
  }

  basic(text) {
    const value = this.parse(text);
    if (value > 0xff) throw new Error(`not a basic keycode: ${text}`);
    return value;
  }

  format(value) {
    if (this.name.has(value)) return this.name.get(value);
    if (value >= this.qkMods && value < 0x2000 && ((value >> 8) & 0x0f)) {
      let text = this.format(value & 0xff);
      const mods = value >> 8;
      const side = mods & 0x10 ? "R" : "L";
      for (const [bit, name] of [[0x08, "GUI"], [0x04, "ALT"], [0x02, "SFT"], [0x01, "CTL"]]) {
        if (mods & bit) text = `${side}${name}(${text})`;
      }
      return text;
    }
    if (value >= this.qkLayerTap && value < this.qkLayerTap + 0x1000) {
      return `LT(${(value >> 8) & 0xf}, ${this.format(value & 0xff)})`;
    }
    if (value >= this.qkModTap && value < this.qkModTap + 0x2000) {
      return `MT(0x${((value >> 8) & 0x1f).toString(16).toUpperCase().padStart(2, "0")}, ${this.format(value & 0xff)})`;
    }
    for (const [func, base] of Object.entries(this.layerFuncs)) {
      if ((value & ~0x1f) === base) return `${func}(${value & 0x1f})`;
    }
    return `0x${value.toString(16).toUpperCase().padStart(4, "0")}`;
  }
}

function toInt(text) {
  const value = Number(text.trim());
  if (!Number.isInteger(value)) throw new Error(`not a number: ${text}`);
  return value;
}

function splitArgs(args) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const ch of args) {
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    current += ch;
  }
  parts.push(current.trim());
  return parts;
}

// Macro text: plain ASCII is typed as is; {KC_ENT} taps a key, {+KC_LSFT}
// presses and {-KC_LSFT} releases it, {250} waits 250 ms, {{ and }} are
// literal braces.
function encodeMacro(text, keycodes) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (text.startsWith("{{", i) || text.startsWith("}}", i)) {
      out.push(ch.charCodeAt(0));
      i += 2;
    } else if (ch === "{") {
      const end = text.indexOf("}", i);
      if (end < 0) throw new Error("missing } in macro");
      const token = text.slice(i + 1, end);
      i = end + 1;
      if (/^\d+$/.test(token)) {
        out.push(SS.PREFIX, SS.DELAY, ...Array.from(token, (d) => d.charCodeAt(0)), "|".charCodeAt(0));
        continue;
      }
      const code = token[0] === "+" ? SS.DOWN : token[0] === "-" ? SS.UP : SS.TAP;
      const value = keycodes.parse(token.replace(/^[+-]/, ""));
      if (value <= 0 || value > 0xff) throw new Error(`macros take basic keycodes only: ${token}`);
      out.push(SS.PREFIX, code, value);
    } else {
      const code = ch.charCodeAt(0);
      if (code < 0x20 || code >= 0x7f) throw new Error(`not printable ASCII: ${JSON.stringify(ch)}`);
      out.push(code);
      i += 1;
    }
  }
  return Uint8Array.from(out);
}

function decodeMacro(data, keycodes) {
  const marks = { [SS.TAP]: "", [SS.DOWN]: "+", [SS.UP]: "-" };
  let text = "";
  let i = 0;
  while (i < data.length) {
    const byte = data[i];
    if (byte === SS.PREFIX && i + 1 < data.length) {
      const code = data[i + 1];
      if (code === SS.DELAY) {
        let end = data.indexOf("|".charCodeAt(0), i);
        if (end < 0) end = data.length;
        text += "{" + String.fromCharCode(...data.slice(i + 2, end)) + "}";
        i = end + 1;
      } else {
        text += "{" + (marks[code] ?? "?") + keycodes.format(data[i + 2]) + "}";
        i += 3;
      }
    } else {
      const ch = String.fromCharCode(byte);
      text += ch === "{" ? "{{" : ch === "}" ? "}}" : ch;
      i += 1;
    }
  }
  return text;
}

function splitMacros(buffer, count) {
  const macros = [];
  let start = 0;
  for (let i = 0; i < buffer.length && macros.length < count; i++) {
    if (buffer[i] === 0) {
      macros.push(buffer.slice(start, i));
      start = i + 1;
    }
  }
  while (macros.length < count) macros.push(new Uint8Array(0));
  return macros;
}

function joinMacros(macros) {
  const out = [];
  for (const macro of macros) out.push(...macro, 0);
  return Uint8Array.from(out);
}

// transport: {send(Uint8Array(32)) -> Promise, onReport: callback(Uint8Array)}
class ViaDevice {
  constructor(transport) {
    this.transport = transport;
    this.pending = null;
    this.queue = Promise.resolve();
    transport.onReport = (data) => {
      const pending = this.pending;
      if (!pending) return;
      this.pending = null;
      clearTimeout(pending.timer);
      pending.resolve(data);
    };
  }

  // One request at a time; every reply must echo the command id.
  command(...payload) {
    const run = async () => {
      const report = new Uint8Array(32);
      report.set(payload);
      const reply = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending = null;
          reject(new Error(`no reply to VIA command 0x${payload[0].toString(16)}`));
        }, REPLY_TIMEOUT_MS);
        this.pending = { resolve, timer };
        Promise.resolve(this.transport.send(report)).catch((err) => {
          clearTimeout(timer);
          this.pending = null;
          reject(err);
        });
      });
      if (reply[0] === CMD.UNHANDLED) throw new Error(`firmware does not handle VIA command 0x${payload[0].toString(16)}`);
      if (reply[0] !== payload[0]) throw new Error(`reply 0x${reply[0].toString(16)} does not match command 0x${payload[0].toString(16)}`);
      return reply;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }

  async protocolVersion() {
    const reply = await this.command(CMD.GET_PROTOCOL_VERSION);
    return (reply[1] << 8) | reply[2];
  }

  async uptime() {
    const reply = await this.command(CMD.GET_KEYBOARD_VALUE, 0x01);
    return (((reply[2] << 24) | (reply[3] << 16) | (reply[4] << 8) | reply[5]) >>> 0) / 1000;
  }

  async layerCount() {
    return (await this.command(CMD.GET_LAYER_COUNT))[1];
  }

  async getKeycode(layer, row, col) {
    const reply = await this.command(CMD.GET_KEYCODE, layer, row, col);
    return (reply[4] << 8) | reply[5];
  }

  async setKeycode(layer, row, col, value) {
    await this.command(CMD.SET_KEYCODE, layer, row, col, value >> 8, value & 0xff);
    if ((await this.getKeycode(layer, row, col)) !== value) throw new Error(`read-back mismatch at layer ${layer} [${row},${col}]`);
  }

  async readBuffer(command, total) {
    const data = new Uint8Array(total);
    for (let offset = 0; offset < total; offset += CHUNK) {
      const size = Math.min(CHUNK, total - offset);
      const reply = await this.command(command, offset >> 8, offset & 0xff, size);
      data.set(reply.slice(4, 4 + size), offset);
    }
    return data;
  }

  // All layers as [layer][row][col] keycodes.
  async readKeymap() {
    const layers = await this.layerCount();
    const data = await this.readBuffer(CMD.KEYMAP_GET_BUFFER, layers * ROWS * COLS * 2);
    return range(layers).map((layer) =>
      range(ROWS).map((row) =>
        range(COLS).map((col) => {
          const i = ((layer * ROWS + row) * COLS + col) * 2;
          return (data[i] << 8) | data[i + 1];
        })));
  }

  async macroInfo() {
    const size = await this.command(CMD.MACRO_GET_BUFFER_SIZE);
    const count = (await this.command(CMD.MACRO_GET_COUNT))[1];
    return { count, size: (size[1] << 8) | size[2] };
  }

  async readMacros() {
    return this.readBuffer(CMD.MACRO_GET_BUFFER, (await this.macroInfo()).size);
  }

  async writeMacros(data) {
    const { size } = await this.macroInfo();
    if (data.length > size) throw new Error(`macros need ${data.length} bytes, the buffer is ${size}`);
    const wanted = new Uint8Array(size);
    wanted.set(data);
    const old = await this.readMacros();
    const last = size - 1;
    // Same order as the VIA app: a non-zero last byte marks the buffer as
    // being written, which stops the firmware from playing macros meanwhile.
    await this.command(CMD.MACRO_SET_BUFFER, last >> 8, last & 0xff, 1, 0xff);
    for (let offset = 0; offset < last; offset += CHUNK) {
      const chunk = wanted.slice(offset, Math.min(offset + CHUNK, last));
      if (chunk.some((byte, i) => byte !== old[offset + i])) {
        await this.command(CMD.MACRO_SET_BUFFER, offset >> 8, offset & 0xff, chunk.length, ...chunk);
      }
    }
    await this.command(CMD.MACRO_SET_BUFFER, last >> 8, last & 0xff, 1, 0x00);
    const now = await this.readMacros();
    if (now.some((byte, i) => byte !== wanted[i])) throw new Error("macro buffer read-back mismatch");
  }

  async rgbGet() {
    const values = {};
    for (const [name, id] of Object.entries(RGB_VALUE)) {
      const reply = await this.command(CMD.CUSTOM_GET, RGB_MATRIX_CHANNEL, id);
      if (name === "color") {
        values.hue = reply[3];
        values.sat = reply[4];
      } else {
        values[name] = reply[3];
      }
    }
    return values;
  }

  // Applies to the running keyboard at once; rgbSave() makes it permanent.
  async rgbSet(name, ...data) {
    await this.command(CMD.CUSTOM_SET, RGB_MATRIX_CHANNEL, RGB_VALUE[name], ...data);
  }

  async rgbSave() {
    await this.command(CMD.CUSTOM_SAVE, RGB_MATRIX_CHANNEL);
  }

  // --- per-key colour profiles (custom keymap only) ---

  // {active, profiles, colors, leds, mode}, or null when the firmware has no per-key colours.
  async perkeyInfo() {
    let reply;
    try {
      reply = await this.command(CMD.CUSTOM_GET, PERKEY.CHANNEL, PERKEY.INFO);
    } catch (err) {
      if (/does not handle/.test(err.message)) return null;
      throw err;
    }
    return { active: reply[3], profiles: reply[4], colors: reply[5], leds: reply[6], mode: reply[7] };
  }

  // Loads a stored profile into the working copy; unsaved changes are dropped.
  async perkeySelect(profile) {
    await this.command(CMD.CUSTOM_SET, PERKEY.CHANNEL, PERKEY.INFO, profile);
  }

  async perkeyPalette(colors) {
    const palette = [];
    for (let index = 0; index < colors; index++) {
      const reply = await this.command(CMD.CUSTOM_GET, PERKEY.CHANNEL, PERKEY.PALETTE, index);
      palette.push([reply[4], reply[5], reply[6]]);
    }
    return palette;
  }

  async perkeySetColor(index, r, g, b) {
    await this.command(CMD.CUSTOM_SET, PERKEY.CHANNEL, PERKEY.PALETTE, index, r, g, b);
  }

  // Palette index per LED; LED order is the order of LAYOUT.
  async perkeyKeys(leds) {
    const keys = [];
    for (let offset = 0; offset < leds; offset += PERKEY.CHUNK) {
      const count = Math.min(PERKEY.CHUNK, leds - offset);
      const reply = await this.command(CMD.CUSTOM_GET, PERKEY.CHANNEL, PERKEY.KEYS, offset, count);
      keys.push(...reply.slice(5, 5 + count));
    }
    return keys;
  }

  async perkeySetKeys(offset, values) {
    for (let i = 0; i < values.length; i += PERKEY.CHUNK) {
      const chunk = values.slice(i, i + PERKEY.CHUNK);
      await this.command(CMD.CUSTOM_SET, PERKEY.CHANNEL, PERKEY.KEYS, offset + i, chunk.length, ...chunk);
    }
  }

  async perkeyEnabled() {
    return (await this.command(CMD.CUSTOM_GET, PERKEY.CHANNEL, PERKEY.ENABLE))[3] !== 0;
  }

  async perkeySetEnabled(on) {
    await this.command(CMD.CUSTOM_SET, PERKEY.CHANNEL, PERKEY.ENABLE, on ? 1 : 0);
  }

  // Writes the working copy to the active profile's slot in the keyboard.
  async perkeySave() {
    await this.command(CMD.CUSTOM_SAVE, PERKEY.CHANNEL);
  }

  async resetKeymap() {
    await this.command(CMD.KEYMAP_RESET);
  }

  async clearMacros() {
    await this.command(CMD.MACRO_RESET);
  }
}

const K3Via = {
  VIA_PROTOCOL, ROWS, COLS, LAYER_NAMES, LAYOUT, Keycodes, ViaDevice,
  encodeMacro, decodeMacro, splitMacros, joinMacros,
};
if (typeof module !== "undefined") module.exports = K3Via;
