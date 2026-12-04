// Page logic for the K3 configurator. Uses K3Via (via.js), K3_TABLE (keycode
// table) and K3_DEFAULT_KEYMAP (firmware defaults), embedded by tools/build_web.py.
//
// Layout: the keyboard stays on top in every tab. Choices in the bottom panel
// go to the selected key; with no key selected the next key clicked gets them.
"use strict";

const USB = { vendorId: 0x3434, productId: 0xfe04, usagePage: 0xff60, usage: 0x61 };
const kc = new K3Via.Keycodes(K3_TABLE);
const $ = (id) => document.getElementById(id);

const state = {
  via: null,
  keymap: null, // [layer][row][col]
  layer: 0,
  selected: null, // [row, col]
  pending: null, // {label, value} while a choice waits for its key
  tab: "keymap",
  keyCat: 0,
  shortcutCat: 0,
  lightView: "effect", // "effect" or "perkey"
  builder: { mods: ["LCTL", "LGUI"], key: "KC_Q" }, // own shortcut being put together
  macros: [], // text per slot, as stored on the keyboard
  macroDraft: [], // text per slot, as edited
  macroIndex: 0,
  macroInfo: { count: 0, size: 0 },
  rgb: null,
  perkey: null, // {info, palette, keys, brush} when the firmware has per-key colours
};

// Firmware default keymap as [layer][row][col].
const DEFAULTS = K3_DEFAULT_KEYMAP.map((rows) => {
  const layer = Array.from({ length: K3Via.ROWS }, () => []);
  rows.forEach((names, row) => K3Via.LAYOUT.filter(([r]) => r === row)
    .forEach(([r, c], i) => (layer[r][c] = kc.parse(names[i]))));
  return layer;
});

// --- names ---------------------------------------------------------------
// Legends printed on the keycaps, in LAYOUT order.
const PHYSICAL = ["Esc", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "PrtSc", "Del", "Light",
  "`", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "Backspace", "PgUp",
  "Tab", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", "\\", "PgDn",
  "Caps", "A", "S", "D", "F", "G", "H", "J", "K", "L", ";", "'", "Enter", "Home",
  "Left Shift", "Z", "X", "C", "V", "B", "N", "M", ",", ".", "/", "Right Shift", "Up", "End",
  "Left Ctrl", "Left Opt/Win", "Left Cmd/Alt", "Space", "Right Cmd/Alt", "Fn", "Right Ctrl", "Left", "Down", "Right"];
const LED = new Map(K3Via.LAYOUT.map(([row, col], led) => [row * K3Via.COLS + col, led]));
const physical = (row, col) => PHYSICAL[LED.get(row * K3Via.COLS + col)];

// keycode name -> [keycap text, description, keycap text when there is room]
const KEYS = {
  KC_ESC: ["Esc", "Escape"], KC_TAB: ["Tab", "Tab"], KC_CAPS: ["Caps", "Caps Lock"], KC_ENT: ["Enter", "Enter"],
  KC_SPC: ["Space", "Space bar"], KC_BSPC: ["Bksp", "Backspace", "Backspace"], KC_DEL: ["Del", "Delete"],
  KC_INS: ["Ins", "Insert"], KC_PSCR: ["PrtSc", "Print Screen"], KC_HOME: ["Home", "Home"], KC_END: ["End", "End"],
  KC_PGUP: ["PgUp", "Page Up"], KC_PGDN: ["PgDn", "Page Down"],
  KC_LEFT: ["←", "Arrow left"], KC_RGHT: ["→", "Arrow right"], KC_UP: ["↑", "Arrow up"], KC_DOWN: ["↓", "Arrow down"],
  KC_MPRV: ["Prev", "Previous track"], KC_MPLY: ["Play", "Play or pause"], KC_MNXT: ["Next", "Next track"],
  KC_MUTE: ["Mute", "Mute"], KC_VOLD: ["Vol-", "Volume down"], KC_VOLU: ["Vol+", "Volume up"],
  KC_BRID: ["Bri-", "Screen brightness down"], KC_BRIU: ["Bri+", "Screen brightness up"],
  KC_MCTL: ["MCtl", "Mission Control"], KC_LPAD: ["LPad", "Launchpad"],
  QK_BOOT: ["Boot", "Starts the bootloader for flashing", "Bootloader"],
  RM_TOGG: ["Light", "Lighting on or off"], RM_NEXT: ["Mode+", "Next lighting effect"], RM_PREV: ["Mode-", "Previous lighting effect"],
  RM_VALU: ["RGB+", "Lighting brighter"], RM_VALD: ["RGB-", "Lighting dimmer"], RM_HUEU: ["Hue+", "Lighting hue up"],
  RM_HUED: ["Hue-", "Lighting hue down"], RM_SATU: ["Sat+", "Lighting saturation up"], RM_SATD: ["Sat-", "Lighting saturation down"],
  RM_SPDU: ["Spd+", "Lighting effect faster"], RM_SPDD: ["Spd-", "Lighting effect slower"],
  PK_TOGG: ["Color", "Colour per key on or off"], PK_NEXT: ["Prof+", "Next colour profile"],
};
const SYMBOLS = { KC_GRV: "`", KC_MINS: "-", KC_EQL: "=", KC_LBRC: "[", KC_RBRC: "]", KC_BSLS: "\\", KC_SCLN: ";",
  KC_QUOT: "'", KC_COMM: ",", KC_DOT: ".", KC_SLSH: "/" };
// function name, modifier bit, name on macOS, name on Windows
const MODS = [["LCTL", 0x01, "Ctrl", "Ctrl"], ["LSFT", 0x02, "Shift", "Shift"], ["LALT", 0x04, "Opt", "Alt"], ["LGUI", 0x08, "Cmd", "Win"]];
const MOD_KEYS = { KC_LCTL: 0, KC_RCTL: 0, KC_LSFT: 1, KC_RSFT: 1, KC_LALT: 2, KC_RALT: 2, KC_LGUI: 3, KC_RGUI: 3 };
const LAYER_KEY = /^(MO|TG|TO|TT|OSL|DF)\((\d+)\)$/;
const LAYER_VERBS = { MO: "Hold", TG: "Toggle", TO: "Go to", TT: "Tap toggle", OSL: "One shot", DF: "Default" };

// Ready-made shortcuts: [label, expression, keycap text]
const SHORTCUT_GROUPS = [
  ["Mac", [
    ["Lock screen", "LCTL(LGUI(KC_Q))", "Lock"],
    ["Screenshot of an area", "LSFT(LGUI(KC_4))", "Snip"],
    ["Screenshot of the screen", "LSFT(LGUI(KC_3))", "Shot"],
    ["Screenshot and recording bar", "LSFT(LGUI(KC_5))", "Rec"],
    ["Spotlight", "LGUI(KC_SPC)", "Spot"],
    ["Emoji picker", "LCTL(LGUI(KC_SPC))", "Emoji"],
    ["Force quit", "LALT(LGUI(KC_ESC))", "Quit"],
    ["Mission Control", "KC_MCTL", "MCtl"],
    ["Launchpad", "KC_LPAD", "LPad"],
  ]],
  ["Windows", [
    ["Lock screen", "LGUI(KC_L)", "Lock"],
    ["Task view", "LGUI(KC_TAB)", "Tasks"],
    ["File Explorer", "LGUI(KC_E)", "Files"],
    ["Snip an area", "LSFT(LGUI(KC_S))", "Snip"],
    ["Task Manager", "LCTL(LSFT(KC_ESC))", "TaskM"],
  ]],
];
const KNOWN = new Map(SHORTCUT_GROUPS.flatMap(([os, list]) =>
  list.map(([label, expression, text]) => [kc.parse(expression), { label, os, text }])));

const isCombo = (value) => value >= 0x0100 && value < 0x2000 && ((value >> 8) & 0x0f) !== 0;
const layerName = (index) => K3Via.LAYER_NAMES[index] ?? `layer ${index}`;

// A key combination as text, such as "Ctrl+Cmd+Q".
function comboText(value, win) {
  const mods = MODS.filter(([, bit]) => (value >> 8) & bit).map(([, , mac, windows]) => (win ? windows : mac));
  return [...mods, cap(value & 0xff, win ? 2 : 0, true)].join("+");
}

// Keycap text for a keycode. Modifier names follow the layer: macOS on the
// Mac layers, Windows on the Win layers.
function cap(value, layer = state.layer, roomy = false) {
  const name = kc.format(value);
  const win = layer >= 2;
  if (name === "KC_TRNS" || name === "KC_NO") return "";
  if (name in MOD_KEYS) return MODS[MOD_KEYS[name]][win ? 3 : 2];
  if (KEYS[name]) return (roomy && KEYS[name][2]) || KEYS[name][0];
  if (SYMBOLS[name]) return SYMBOLS[name];
  if (/^KC_([A-Z0-9]|F\d+)$/.test(name)) return name.slice(3);
  if (/^MC_\d+$/.test(name)) return "M" + name.slice(3);
  if (KNOWN.has(value)) return KNOWN.get(value).text;
  if (isCombo(value)) return comboText(value, win);
  const hop = LAYER_KEY.exec(name);
  if (hop) return hop[1] === "MO" && Number(hop[2]) === (layer | 1) ? "Fn" : `${LAYER_VERBS[hop[1]]} ${layerName(hop[2])}`;
  return name.replace(/^KC_/, "");
}

// One line that says what a keycode does.
function describe(value, layer = state.layer) {
  const name = kc.format(value);
  const win = layer >= 2;
  if (name === "KC_TRNS") return "Same as the layer below";
  if (name === "KC_NO") return "Does nothing";
  if (/^KC_[A-Z]$/.test(name)) return `Types the letter ${name.slice(3)}`;
  if (/^KC_\d$/.test(name)) return `Types ${name.slice(3)}`;
  if (SYMBOLS[name]) return `Types ${SYMBOLS[name]}`;
  if (name in MOD_KEYS) return `${name[3] === "L" ? "Left" : "Right"} ${MODS[MOD_KEYS[name]][win ? 3 : 2]}`;
  if (KEYS[name]) return KEYS[name][1];
  if (/^KC_F\d+$/.test(name)) return `Function key ${name.slice(3)}`;
  if (/^MC_\d+$/.test(name)) return `Runs macro M${name.slice(3)}`;
  if (KNOWN.has(value)) return KNOWN.get(value).label;
  if (isCombo(value)) return `Presses ${comboText(value, win)}`;
  const hop = LAYER_KEY.exec(name);
  if (hop && hop[1] === "MO") return `Hold for the ${layerName(hop[2])} layer`;
  if (hop && hop[1] === "TG") return `Turns the ${layerName(hop[2])} layer on or off`;
  if (hop && hop[1] === "TO") return `Switches to the ${layerName(hop[2])} layer`;
  if (hop) return `${LAYER_VERBS[hop[1]]} ${layerName(hop[2])}`;
  return name;
}

// Where a key sits, such as "Mac: Fn + L".
function placeText(layer, row, col) {
  const base = layerName(layer & ~1);
  return layer & 1 ? `${base}: Fn + ${physical(row, col)}` : `${base}: ${physical(row, col)}`;
}

// The selected key as a target for a button label, or null.
function targetText() {
  if (!state.selected || !state.keymap) return null;
  const name = physical(...state.selected);
  return state.layer & 1 ? `Fn + ${name}` : name;
}

// --- small helpers -------------------------------------------------------
function el(tag, props = {}, children = []) {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of [].concat(children)) node.append(child);
  return node;
}

let toastTimer;
function toast(text, isError = false) {
  const box = $("toast");
  box.textContent = text;
  box.className = isError ? "show error" : "show";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (box.className = ""), isError ? 8000 : 2500);
}

async function guarded(action) {
  try {
    await action();
  } catch (err) {
    console.error(err);
    toast(err.message || String(err), true);
  }
}

const paintMode = () => state.tab === "lighting" && state.lightView === "perkey" && state.perkey !== null;

// --- connection ----------------------------------------------------------
async function openDevice(device) {
  if (!device.opened) await device.open();
  const transport = { onReport: null, send: (report) => device.sendReport(0, report) };
  device.addEventListener("inputreport", (event) => {
    const view = event.data;
    if (transport.onReport) transport.onReport(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  });
  const via = new K3Via.ViaDevice(transport);
  const version = await via.protocolVersion();
  if (version !== K3Via.VIA_PROTOCOL) {
    throw new Error(`Keyboard speaks VIA protocol ${version}; this page needs ${K3Via.VIA_PROTOCOL}.`);
  }
  state.via = via;
  await loadAll();
  $("status").textContent = device.productName;
  document.body.classList.add("connected");
}

async function loadAll() {
  const via = state.via;
  state.keymap = await via.readKeymap();
  state.macroInfo = await via.macroInfo();
  const buffer = await via.readMacros();
  state.macros = K3Via.splitMacros(buffer, state.macroInfo.count).map((m) => K3Via.decodeMacro(m, kc));
  state.macroDraft = state.macros.slice();
  state.rgb = await via.rgbGet();
  await loadPerkey();
  render();
}

async function connect() {
  const devices = await navigator.hid.requestDevice({ filters: [USB] });
  if (devices.length) await openDevice(devices[0]);
}

function onDisconnect() {
  Object.assign(state, { via: null, keymap: null, selected: null, pending: null, rgb: null, perkey: null });
  document.body.classList.remove("connected");
  $("status").textContent = "Disconnected";
  render();
}

// --- keyboard ------------------------------------------------------------
const hex = ([r, g, b]) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
const unhex = (text) => [1, 3, 5].map((i) => parseInt(text.slice(i, i + 2), 16));

function paintKey(node, led) {
  const [r, g, b] = state.perkey.palette[state.perkey.keys[led]];
  node.style.background = hex([r, g, b]);
  node.style.color = 0.299 * r + 0.587 * g + 0.114 * b > 140 ? "#111111" : "#ffffff";
}

function renderKeyboard() {
  const board = $("keyboard");
  const painting = paintMode();
  board.className = "keys" + (painting ? " paint" : "") + (state.pending ? " pending" : "");
  board.replaceChildren(...K3Via.LAYOUT.map(([row, col, x, w], led) => {
    const key = el("button", { className: "key" });
    key.dataset.row = row;
    key.dataset.col = col;
    key.style.left = `calc(${x} * var(--u))`;
    key.style.top = `calc(${row} * var(--u))`;
    key.style.width = `calc(${w} * var(--u) - 4px)`;
    const label = (value, layer) => {
      key.textContent = cap(value, layer, w >= 2);
      if (key.textContent.length > 6 * w) key.classList.add("long");
    };
    if (!state.keymap) {
      label(DEFAULTS[0][row][col], 0);
      key.disabled = true;
    } else if (painting) {
      label(state.keymap[0][row][col], 0);
      paintKey(key, led);
      key.onmousedown = (event) => {
        event.preventDefault();
        paint(led);
      };
      key.onmouseenter = (event) => {
        if (event.buttons & 1) paint(led);
      };
    } else {
      const value = state.keymap[state.layer][row][col];
      const through = kc.format(value) === "KC_TRNS" && (state.layer & 1) === 1;
      // A key the Fn layer leaves alone shows, faintly, what the layer below does.
      label(through ? state.keymap[state.layer - 1][row][col] : value, state.layer);
      if (through) key.classList.add("through");
      if (state.selected && state.selected[0] === row && state.selected[1] === col) key.classList.add("selected");
      key.dataset.code = kc.format(value);
      key.title = `${describe(value)} (${kc.format(value)})`;
      key.onclick = () => clickKey(row, col);
    }
    return key;
  }));
}

function clickKey(row, col) {
  if (state.pending) {
    const { value } = state.pending;
    state.pending = null;
    state.selected = [row, col];
    return assignValue(value);
  }
  const same = state.selected && state.selected[0] === row && state.selected[1] === col;
  state.selected = same ? null : [row, col];
  if (!same) loadBuilder(state.keymap[state.layer][row][col]);
  render();
}

async function setKey(layer, row, col, value) {
  await state.via.setKeycode(layer, row, col, value);
  state.keymap[layer][row][col] = value;
}

async function assignValue(value) {
  await guarded(async () => {
    if (!state.selected) throw new Error("Select a key first.");
    const [row, col] = state.selected;
    await setKey(state.layer, row, col, value);
    toast(`${placeText(state.layer, row, col)}: ${describe(value)}`);
  });
  render();
}

// Puts a choice on the selected key, or arms it for the next key clicked.
function place(label, value) {
  if (state.selected) return assignValue(value);
  state.pending = { label, value };
  render();
}

function renderUnder() {
  const painting = paintMode();
  $("board-actions").replaceChildren(...(painting || !state.keymap ? [] : [
    el("button", { className: "pill", textContent: "Reset this layer", onclick: () => guarded(resetLayer) }),
  ]));
  if (painting) {
    const { profiles, active } = state.perkey.info;
    $("layers").replaceChildren(...Array.from({ length: profiles }, (_, index) => el("button", {
      className: index === active ? "on" : "",
      textContent: `Profile ${index + 1}`,
      onclick: () => guarded(async () => {
        await state.via.perkeySelect(index);
        await loadPerkey();
        render();
      }),
    })));
  } else {
    $("layers").replaceChildren(...K3Via.LAYER_NAMES.map((name, index) => el("button", {
      className: index === state.layer ? "on" : "",
      textContent: name,
      onclick: () => {
        state.layer = index;
        render();
      },
    })));
  }
}

async function resetLayer() {
  const layer = state.layer;
  const changed = K3Via.LAYOUT.filter(([row, col]) => state.keymap[layer][row][col] !== DEFAULTS[layer][row][col]);
  if (!changed.length) return toast(`The ${layerName(layer)} layer already has the firmware defaults.`);
  if (!confirm(`Put ${changed.length} key(s) on the ${layerName(layer)} layer back to the firmware defaults?`)) return;
  for (const [row, col] of changed) await setKey(layer, row, col, DEFAULTS[layer][row][col]);
  render();
  toast(`${layerName(layer)} layer reset.`);
}

// --- card next to the keyboard -------------------------------------------
function renderSide() {
  const body = $("side-body");
  const head = (title, text) => el("div", {}, [el("h2", { textContent: title }), el("p", { textContent: text })]);
  if (!state.keymap) return body.replaceChildren();
  if (paintMode()) {
    const pk = state.perkey;
    const swatch = el("div", { className: "swatch-big" });
    swatch.style.background = hex(pk.palette[pk.brush]);
    return body.replaceChildren(
      head("Colour per key", `Profile ${pk.info.active + 1}, colour ${pk.brush + 1} of ${pk.palette.length}`),
      swatch,
      el("p", { className: "hint", textContent: "Click or drag over the keys to paint them with this colour." }));
  }
  if (state.pending) {
    return body.replaceChildren(
      head("Click a key", `"${state.pending.label}" goes on the key you click. Pick the layer under the keyboard first.`),
      el("button", {
        className: "soft",
        textContent: "Cancel",
        onclick: () => {
          state.pending = null;
          render();
        },
      }));
  }
  if (!state.selected) {
    return body.replaceChildren(head("Selected key", "Click a key on the keyboard to change what it does on this layer."));
  }

  const [row, col] = state.selected;
  const layer = state.layer;
  const value = state.keymap[layer][row][col];
  const through = kc.format(value) === "KC_TRNS" && (layer & 1) === 1;
  const text = cap(through ? state.keymap[layer - 1][row][col] : value, layer);
  const other = layer ^ 1;
  const otherValue = state.keymap[other][row][col];
  const otherEmpty = kc.format(otherValue) === "KC_TRNS";
  const standard = DEFAULTS[layer][row][col];
  body.replaceChildren(
    head("Selected key", `${layerName(layer)} layer, key ${physical(row, col)}`),
    el("div", { className: "keyrow" }, [
      el("div", { className: "keycap" + (text.length > 3 ? " long" : "") + (through ? " through" : ""), textContent: text }),
      el("div", {}, [el("strong", { textContent: describe(value, layer) }), el("code", { textContent: kc.format(value) })]),
    ]),
    el("div", { className: "rule" }),
    el("button", {
      className: "other",
      title: `Show the ${layerName(other)} layer`,
      onclick: () => {
        state.layer = other;
        render();
      },
    }, [
      el("span", { className: "caption", textContent: layer & 1 ? "Without Fn" : "With Fn" }),
      el("span", {}, [
        el("strong", { textContent: otherEmpty ? "Same as without Fn" : describe(otherValue, other) }),
        ...(isCombo(otherValue) ? [el("span", { className: "combo", textContent: comboText(otherValue, other >= 2) })] : []),
      ]),
    ]),
    el("button", {
      className: "soft",
      textContent: "Restore default",
      title: `Firmware default: ${kc.format(standard)}`,
      disabled: value === standard,
      onclick: () => assignValue(standard),
    }));
}

// --- keys tab ------------------------------------------------------------
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => "KC_" + c);
const DIGITS = "1234567890".split("").map((c) => "KC_" + c);
const EDITING = ["KC_ESC", "KC_TAB", "KC_CAPS", "KC_ENT", "KC_SPC", "KC_BSPC", "KC_DEL", "KC_INS", "KC_PSCR"];
const NAVIGATION = ["KC_LEFT", "KC_DOWN", "KC_UP", "KC_RGHT", "KC_HOME", "KC_END", "KC_PGUP", "KC_PGDN"];
const FKEYS = Array.from({ length: 24 }, (_, i) => `KC_F${i + 1}`).filter((name) => kc.value.has(name));
// Keys the shortcut builder can combine with modifiers.
const BUILDER_KEYS = [...LETTERS, ...DIGITS, ...Object.keys(SYMBOLS), ...EDITING, ...NAVIGATION, ...FKEYS];

// One choice for the selected key. It is black while the selected key has it.
function chip(expression, label, extra = "") {
  const value = kc.parse(expression);
  const current = state.selected && state.keymap ? state.keymap[state.layer][state.selected[0]][state.selected[1]] : null;
  return el("button", {
    className: "chip" + (value === current ? " on" : "") + extra,
    textContent: label ?? cap(value, state.layer, true),
    title: `${describe(value)} (${expression})`,
    onclick: () => place(describe(value), value),
  });
}

const section = (title, chips) => [el("div", { className: "caption", textContent: title }), el("div", { className: "chips" }, chips)];

// Category name and a function that builds its content.
const KEY_CATS = [
  ["Basic", () => [
    ...section("Basic keys", [...LETTERS, ...DIGITS, ...EDITING].map((name) => chip(name))),
    ...section("Symbols", Object.keys(SYMBOLS).map((name) => chip(name))),
    ...section("Navigation", NAVIGATION.map((name) => chip(name))),
    ...section("Modifiers", ["KC_LCTL", "KC_LSFT", "KC_LALT", "KC_LGUI", "KC_RCTL", "KC_RSFT", "KC_RALT", "KC_RGUI"]
      .map((name) => chip(name, `${name[3]} ${cap(kc.parse(name))}`))),
  ]],
  ["Function", () => [
    ...section("Function keys", FKEYS.slice(0, 12).map((name) => chip(name))),
    ...section("Extra function keys, free to use for shortcuts in apps", FKEYS.slice(12).map((name) => chip(name))),
  ]],
  ["Media", () => section("Media and system", ["KC_MPRV", "KC_MPLY", "KC_MNXT", "KC_MUTE", "KC_VOLD", "KC_VOLU", "KC_BRID", "KC_BRIU",
    "KC_MCTL", "KC_LPAD"].map((name) => chip(name)))],
  ["Lighting", () => section("Lighting", ["RM_TOGG", "RM_NEXT", "RM_PREV", "RM_VALU", "RM_VALD", "RM_HUEU", "RM_HUED", "RM_SATU",
    "RM_SATD", "RM_SPDU", "RM_SPDD", "PK_TOGG", "PK_NEXT"].filter((name) => kc.value.has(name)).map((name) => chip(name)))],
  ["Layers", () => section("Layers", [["MO(1)", "Hold Mac Fn"], ["MO(3)", "Hold Win Fn"], ["TG(1)", "Toggle Mac Fn"],
    ["TG(3)", "Toggle Win Fn"], ["TO(0)", "Go to Mac"], ["TO(2)", "Go to Win"]].map(([name, label]) => chip(name, label)))],
  ["Macros", () => [
    ...section("Macros", state.macros.map((text, index) =>
      Object.assign(chip(kc.macroKeycode(index), `M${index}`, text ? "" : " empty"), { title: text || "Empty macro" }))),
    el("p", { className: "hint", textContent: "Write the macros in the Macros tab. Slots drawn in grey are empty." }),
  ]],
  ["Special", () => {
    const current = state.selected && state.keymap ? kc.format(state.keymap[state.layer][state.selected[0]][state.selected[1]]) : "";
    const input = el("input", { type: "text", className: "field", value: current, spellcheck: false, placeholder: "KC_F13" });
    return [
      ...section("Special", [["KC_TRNS", "Layer below"], ["KC_NO", "Nothing"], ["QK_BOOT", "Bootloader"]]
        .map(([name, label]) => chip(name, label))),
      el("div", { className: "caption", textContent: "Any QMK keycode" }),
      el("form", {
        className: "row",
        onsubmit: (event) => {
          event.preventDefault();
          guarded(async () => {
            const value = kc.parse(input.value);
            place(input.value, value);
          });
        },
      }, [input, el("button", { className: "soft", textContent: "Put on key" })]),
      el("p", { className: "hint", textContent: "Examples: KC_F13, LCTL(LSFT(KC_ESC)), LT(1, KC_SPC), MT(0x01, KC_ESC), TG(3)" }),
    ];
  }],
];

function renderKeysTab() {
  $("key-cats").replaceChildren(...KEY_CATS.map(([title], index) => el("button", {
    className: index === state.keyCat ? "on" : "",
    textContent: title,
    onclick: () => {
      state.keyCat = index;
      renderKeysTab();
    },
  })));
  $("key-choices").replaceChildren(...KEY_CATS[state.keyCat][1]());
}

// --- own shortcut builder (keys and shortcuts tabs) ----------------------
function builderExpression() {
  const mods = MODS.map(([func]) => func).filter((func) => state.builder.mods.includes(func));
  return mods.length ? mods.reduceRight((inner, func) => `${func}(${inner})`, state.builder.key) : null;
}

// Shows a key's combination in the builder, so it can be changed from there.
function loadBuilder(value) {
  const key = kc.format(value & 0xff);
  if (!isCombo(value) || (value >> 8) & 0x10 || !BUILDER_KEYS.includes(key)) return;
  state.builder = { mods: MODS.filter(([, bit]) => (value >> 8) & bit).map(([func]) => func), key };
}

function builderNodes() {
  const win = state.layer >= 2;
  const expression = builderExpression();
  const value = expression ? kc.parse(expression) : null;
  const known = value === null ? null : KNOWN.get(value);
  const target = targetText();
  const select = el("select", {
    onchange: () => {
      state.builder.key = select.value;
      renderBuilders();
    },
  }, BUILDER_KEYS.map((name) => el("option", { value: name, textContent: cap(kc.parse(name), state.layer, true) })));
  select.value = state.builder.key;
  return [
    el("div", { className: "caption", textContent: "Your own shortcut" }),
    el("div", { className: "mods" }, MODS.map(([func, , mac, windows]) => el("button", {
      className: state.builder.mods.includes(func) ? "on" : "",
      textContent: win ? windows : mac,
      onclick: () => {
        const mods = state.builder.mods;
        state.builder.mods = mods.includes(func) ? mods.filter((m) => m !== func) : [...mods, func];
        renderBuilders();
      },
    }))),
    el("label", { className: "pluskey" }, ["plus key", select]),
    el("div", { className: "result" }, [
      el("strong", { textContent: value === null ? "–" : comboText(value, win) }),
      el("span", { textContent: value === null ? "Choose at least one of Ctrl, Shift and the others."
        : known ? `${known.label} on ${known.os === "Mac" ? "macOS" : "Windows"}` : "Sent as one key press." }),
    ]),
    el("div", { className: "fill" }),
    el("button", {
      className: "primary",
      textContent: target ? `Put on ${target}` : "Put on a key",
      disabled: value === null,
      onclick: () => place(comboText(value, win), value),
    }),
  ];
}

function renderBuilders() {
  $("key-builder").replaceChildren(...builderNodes());
  $("shortcut-builder").replaceChildren(...builderNodes());
}

// --- shortcuts tab -------------------------------------------------------
// Every place a keycode sits on the keyboard.
function placements(value) {
  const found = [];
  (state.keymap || []).forEach((layer, index) => K3Via.LAYOUT.forEach(([row, col]) => {
    if (layer[row][col] === value) found.push({ layer: index, row, col, text: placeText(index, row, col) });
  }));
  return found;
}

function shortcutRow(label, value, win) {
  const places = placements(value).map((spot) => el("span", { className: "place" }, [
    spot.text,
    el("button", {
      textContent: "×",
      title: "Remove from this key",
      onclick: () => guarded(async () => {
        // Back to the firmware default; when that is this shortcut, to an empty key.
        const standard = DEFAULTS[spot.layer][spot.row][spot.col];
        const empty = standard !== value ? standard : kc.parse(spot.layer & 1 ? "KC_TRNS" : "KC_NO");
        await setKey(spot.layer, spot.row, spot.col, empty);
        render();
        toast(`Removed from ${spot.text}`);
      }),
    }),
  ]));
  const target = targetText();
  return el("div", { className: "shortcut" }, [
    el("strong", { textContent: label }),
    el("span", { className: "combo", textContent: isCombo(value) ? comboText(value, win) : cap(value), title: kc.format(value) }),
    el("div", { className: "places" }, places.length ? places : [el("span", { className: "hint", textContent: "not on a key" })]),
    el("button", { className: "soft", textContent: target ? `Put on ${target}` : "Put on a key", onclick: () => place(label, value) }),
  ]);
}

function renderShortcuts() {
  // Key combinations on the keyboard that are not in the ready-made lists.
  const others = new Set();
  (state.keymap || []).forEach((layer) => K3Via.LAYOUT.forEach(([row, col]) => {
    if (isCombo(layer[row][col]) && !KNOWN.has(layer[row][col])) others.add(layer[row][col]);
  }));
  const groups = SHORTCUT_GROUPS.map(([title, list]) =>
    [title, list.map(([label, expression]) => shortcutRow(label, kc.parse(expression), title === "Windows"))]);
  if (others.size) groups.push(["Your own", [...others].map((value) => shortcutRow(comboText(value, false), value, false))]);
  if (state.shortcutCat >= groups.length) state.shortcutCat = 0;
  $("shortcut-cats").replaceChildren(...groups.map(([title], index) => el("button", {
    className: index === state.shortcutCat ? "on" : "",
    textContent: title,
    onclick: () => {
      state.shortcutCat = index;
      renderShortcuts();
    },
  })));
  const [title, rows] = groups[state.shortcutCat];
  $("shortcut-list").replaceChildren(
    el("div", { className: "caption", textContent: title === "Your own" ? "Your own shortcuts on this keyboard" : `Ready-made for ${title}` }),
    ...rows);
}

// --- macros tab ----------------------------------------------------------
function macroCheck() {
  let total = 0;
  const errors = new Map();
  state.macroDraft.forEach((text, index) => {
    try {
      total += K3Via.encodeMacro(text, kc).length + 1;
    } catch (err) {
      errors.set(index, err.message);
    }
  });
  return { total, errors, ok: errors.size === 0 && total <= state.macroInfo.size };
}

function renderMacros() {
  const check = macroCheck();
  const index = state.macroIndex;
  $("macro-list").replaceChildren(...state.macroDraft.map((text, i) => el("button", {
    className: (i === index ? "on" : "") + (check.errors.has(i) ? " invalid" : ""),
    onclick: () => {
      state.macroIndex = i;
      renderMacros();
    },
  }, [`M${i}`, el("span", { textContent: text })])));
  const draft = state.macroDraft[index] ?? "";
  $("macro-title").textContent = `Macro M${index}` + (draft !== (state.macros[index] ?? "") ? ", not saved yet" : "");
  const box = $("macro-text");
  if (box.value !== draft) box.value = draft;
  box.classList.toggle("invalid", check.errors.has(index));
  $("macro-bytes").textContent = `${check.total} / ${state.macroInfo.size}`;
  const [failed, reason] = [...check.errors][0] ?? [];
  $("macro-usage").textContent = reason ? `M${failed}: ${reason}`
    : check.total > state.macroInfo.size ? "bytes: too much for the keyboard's memory" : "bytes used by all macros";
  $("macro-usage").classList.toggle("invalid", !check.ok);
  const target = targetText();
  $("macro-put").textContent = target ? `Put M${index} on ${target}` : `Put M${index} on a key`;
}

async function saveMacros() {
  await guarded(async () => {
    if (!macroCheck().ok) throw new Error("Fix the macros marked in red first.");
    await state.via.writeMacros(K3Via.joinMacros(state.macroDraft.map((text) => K3Via.encodeMacro(text, kc))));
    state.macros = state.macroDraft.slice();
    render();
    toast("Macros saved and read back.");
  });
}

// --- lighting tab --------------------------------------------------------
function renderLighting() {
  if (!state.rgb) return;
  const pk = state.perkey;
  if (!pk) state.lightView = "effect";
  $("light-cats").replaceChildren(...[["effect", "Effect"], ...(pk ? [["perkey", "Colour per key"]] : [])]
    .map(([view, label]) => el("button", {
      className: view === state.lightView ? "on" : "",
      textContent: label,
      onclick: () => {
        state.lightView = view;
        render();
      },
    })));
  const perkeyView = state.lightView === "perkey";
  $("light-effect").hidden = $("light-effect-side").hidden = perkeyView;
  $("light-perkey").hidden = $("light-perkey-side").hidden = !perkeyView;

  $("rgb-effects").replaceChildren(...K3_TABLE.rgb_effects.map((name, index) => el("button", {
    className: "chip" + (index === state.rgb.effect ? " on" : ""),
    textContent: name === "NONE" ? "Off" : name.replace(/^CUSTOM_/, "").replaceAll("_", " "),
    onclick: () => guarded(async () => {
      state.rgb.effect = index;
      await state.via.rgbSet("effect", index);
      render();
    }),
  })));
  for (const name of ["brightness", "speed", "hue", "sat"]) $("rgb-" + name).value = state.rgb[name];
  updateSwatch();
  if (!pk) return;

  $("perkey-enabled").checked = state.rgb.effect === pk.info.mode;
  $("perkey-palette").replaceChildren(...pk.palette.map((color, index) => {
    const swatch = el("button", {
      className: index === pk.brush ? "on" : "",
      title: `Colour ${index + 1}: ${hex(color)}`,
      onclick: () => {
        pk.brush = index;
        render();
      },
    });
    swatch.style.background = hex(color);
    return swatch;
  }));
  $("perkey-color").value = hex(pk.palette[pk.brush]);
}

function updateSwatch() {
  const hue = ($("rgb-hue").value / 255) * 360;
  const sat = ($("rgb-sat").value / 255) * 100;
  $("rgb-swatch").style.background = `hsl(${hue} ${sat}% ${100 - sat / 2}%)`;
}

async function rgbChanged(name) {
  await guarded(async () => {
    if (name === "hue" || name === "sat") {
      state.rgb.hue = Number($("rgb-hue").value);
      state.rgb.sat = Number($("rgb-sat").value);
      await state.via.rgbSet("color", state.rgb.hue, state.rgb.sat);
      updateSwatch();
    } else {
      state.rgb[name] = Number($("rgb-" + name).value);
      await state.via.rgbSet(name, state.rgb[name]);
    }
  });
}

// --- per-key colours (lighting tab, painted on the keyboard on top) ------
async function loadPerkey() {
  const via = state.via;
  const info = await via.perkeyInfo();
  if (!info) {
    state.perkey = null;
    return;
  }
  state.perkey = {
    info,
    palette: await via.perkeyPalette(info.colors),
    keys: await via.perkeyKeys(info.leds),
    brush: state.perkey ? state.perkey.brush : 1,
  };
}

async function paint(led) {
  const pk = state.perkey;
  if (pk.keys[led] === pk.brush) return;
  pk.keys[led] = pk.brush;
  paintKey($("keyboard").children[led], led);
  await guarded(() => state.via.perkeySetKeys(led, [pk.brush]));
}

async function perkeyFill(keys) {
  state.perkey.keys = keys;
  render();
  await guarded(() => state.via.perkeySetKeys(0, keys));
}

function initPerkey() {
  $("perkey-enabled").onchange = (event) => guarded(async () => {
    await state.via.perkeySetEnabled(event.target.checked);
    state.rgb = await state.via.rgbGet();
    render();
  });
  $("perkey-color").oninput = (event) => guarded(async () => {
    const pk = state.perkey;
    pk.palette[pk.brush] = unhex(event.target.value);
    render();
    await state.via.perkeySetColor(pk.brush, ...pk.palette[pk.brush]);
  });
  $("perkey-fill").onclick = () => perkeyFill(Array(state.perkey.info.leds).fill(state.perkey.brush));
  $("perkey-game").onclick = () => {
    // W A S D and all four arrows in the selected colour, everything else palette entry 0.
    const lit = [[2, 2], [3, 1], [3, 2], [3, 3], [4, 14], [5, 13], [5, 14], [5, 15]];
    perkeyFill(K3Via.LAYOUT.map(([row, col]) =>
      lit.some(([r, c]) => r === row && c === col) ? state.perkey.brush : 0));
  };
  $("perkey-save").onclick = () => guarded(async () => {
    await state.via.perkeySave();
    toast(`Profile ${state.perkey.info.active + 1} saved.`);
  });
}

// --- backup tab ----------------------------------------------------------
function backupDocument() {
  const layers = {};
  state.keymap.forEach((layer, index) => {
    layers[K3Via.LAYER_NAMES[index]] = Array.from({ length: K3Via.ROWS }, (_, row) =>
      K3Via.LAYOUT.filter(([r]) => r === row).map(([r, c]) => kc.format(layer[r][c])));
  });
  return { keyboard: "keychron/k3 optical ansi", via_protocol: K3Via.VIA_PROTOCOL, layers, macros: state.macros };
}

function download() {
  const blob = new Blob([JSON.stringify(backupDocument(), null, 1)], { type: "application/json" });
  const link = el("a", { href: URL.createObjectURL(blob), download: "k3-keymap.json" });
  link.click();
  URL.revokeObjectURL(link.href);
}

async function restore(file) {
  await guarded(async () => {
    const doc = JSON.parse(await file.text());
    const layers = Object.values(doc.layers);
    if (layers.length !== state.keymap.length) throw new Error("The file has a different number of layers.");
    const changes = [];
    layers.forEach((rows, layer) => rows.forEach((names, row) => {
      const keys = K3Via.LAYOUT.filter(([r]) => r === row);
      if (names.length !== keys.length) throw new Error(`Layer ${layer} row ${row} has the wrong number of keys.`);
      names.forEach((name, i) => {
        const value = kc.parse(name);
        const col = keys[i][1];
        if (value !== state.keymap[layer][row][col]) changes.push([layer, row, col, value]);
      });
    }));
    const macrosDiffer = Array.isArray(doc.macros) && JSON.stringify(doc.macros) !== JSON.stringify(state.macros);
    if (!changes.length && !macrosDiffer) return toast("The keyboard already matches this file.");
    if (!confirm(`Write ${changes.length} key(s)${macrosDiffer ? " and the macros" : ""} to the keyboard?`)) return;
    for (const [layer, row, col, value] of changes) await setKey(layer, row, col, value);
    if (macrosDiffer) {
      const texts = doc.macros.concat(Array(state.macroInfo.count).fill("")).slice(0, state.macroInfo.count);
      await state.via.writeMacros(K3Via.joinMacros(texts.map((text) => K3Via.encodeMacro(text, kc))));
      state.macros = texts;
      state.macroDraft = texts.slice();
    }
    render();
    toast("Restored and read back.");
  });
}

// --- wiring --------------------------------------------------------------
function render() {
  $("os").textContent = state.layer >= 2 ? "WIN" : "MAC";
  renderKeyboard();
  renderUnder();
  renderSide();
  renderKeysTab();
  renderShortcuts();
  renderBuilders();
  renderMacros();
  renderLighting();
}

function showTab(name) {
  state.tab = name;
  if (name === "lighting") state.pending = null; // the keyboard may turn into the colour canvas there
  const buttons = Array.from(document.querySelectorAll("nav button"));
  buttons.forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll(".panel > section").forEach((s) => (s.hidden = s.id !== "tab-" + name));
  // The first tab joins the panel's corner; the others leave it rounded.
  document.querySelector(".panel").classList.toggle("first", buttons[0].dataset.tab === name);
  render();
}

function init() {
  document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  showTab("keymap");
  if (!("hid" in navigator)) {
    $("connect-hint").textContent = "WebHID is not available here. Use Chrome or Edge, and open this page from a file, localhost or https.";
    $("connect").disabled = true;
    return;
  }
  $("connect").onclick = () => guarded(connect);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.pending) {
      state.pending = null;
      render();
    }
  });
  $("macro-text").oninput = (event) => {
    state.macroDraft[state.macroIndex] = event.target.value;
    renderMacros();
  };
  $("macro-put").onclick = () => place(`Macro M${state.macroIndex}`, kc.parse(kc.macroKeycode(state.macroIndex)));
  $("macro-save").onclick = saveMacros;
  for (const name of ["brightness", "speed", "hue", "sat"]) {
    $("rgb-" + name).addEventListener("input", () => rgbChanged(name));
  }
  initPerkey();
  $("rgb-save").onclick = () => guarded(async () => {
    await state.via.rgbSave();
    toast("Lighting saved as the default.");
  });
  $("backup-download").onclick = download;
  $("backup-file").onchange = (event) => {
    if (event.target.files[0]) restore(event.target.files[0]);
    event.target.value = "";
  };
  $("backup-reset").onclick = () => guarded(async () => {
    if (!confirm("Reset all four layers to the firmware defaults?")) return;
    await state.via.resetKeymap();
    await loadAll();
    toast("Keymap reset.");
  });
  $("backup-clear-macros").onclick = () => guarded(async () => {
    if (!confirm("Delete all macros?")) return;
    await state.via.clearMacros();
    await loadAll();
    toast("Macros cleared.");
  });
  navigator.hid.addEventListener("disconnect", onDisconnect);
  // Reconnect without a prompt when the keyboard was allowed before.
  guarded(async () => {
    const devices = await navigator.hid.getDevices();
    const known = devices.find((d) => d.vendorId === USB.vendorId && d.productId === USB.productId &&
      d.collections.some((c) => c.usagePage === USB.usagePage && c.usage === USB.usage));
    if (known) await openDevice(known);
  });
}

init();
