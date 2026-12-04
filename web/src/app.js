// Page logic for the K3 configurator. Uses K3Via (via.js) and K3_TABLE
// (keycode table, embedded by tools/build_web.py).
"use strict";

const USB = { vendorId: 0x3434, productId: 0xfe04, usagePage: 0xff60, usage: 0x61 };
const kc = new K3Via.Keycodes(K3_TABLE);
const $ = (id) => document.getElementById(id);

const state = {
  via: null,
  keymap: null, // [layer][row][col]
  layer: 0,
  selected: null, // [row, col]
  macros: [], // text per slot
  macroInfo: { count: 0, size: 0 },
  rgb: null,
  perkey: null, // {info, palette, keys, brush} when the firmware has per-key colours
  pending: null, // {label, expression} while a shortcut waits for its key
  pickerLayer: 1,
};

// --- legends -------------------------------------------------------------
const LEGENDS = {
  KC_ESC: "Esc", KC_ENT: "Enter", KC_SPC: "Space", KC_BSPC: "Bksp", KC_TAB: "Tab", KC_CAPS: "Caps",
  KC_LSFT: "Shift", KC_RSFT: "Shift", KC_LCTL: "Ctrl", KC_RCTL: "Ctrl", KC_LALT: "Opt/Alt", KC_RALT: "Opt/Alt",
  KC_LGUI: "Cmd/Win", KC_RGUI: "Cmd/Win", KC_TRNS: "▽", KC_NO: "✕", KC_DEL: "Del", KC_INS: "Ins",
  KC_HOME: "Home", KC_END: "End", KC_PGUP: "PgUp", KC_PGDN: "PgDn", KC_LEFT: "←", KC_RGHT: "→",
  KC_UP: "↑", KC_DOWN: "↓", KC_GRV: "`", KC_MINS: "-", KC_EQL: "=", KC_LBRC: "[", KC_RBRC: "]",
  KC_BSLS: "\\", KC_SCLN: ";", KC_QUOT: "'", KC_COMM: ",", KC_DOT: ".", KC_SLSH: "/", KC_PSCR: "PrtSc",
  KC_MPRV: "Prev", KC_MPLY: "Play", KC_MNXT: "Next", KC_MUTE: "Mute", KC_VOLD: "Vol-", KC_VOLU: "Vol+",
  KC_BRID: "Bri-", KC_BRIU: "Bri+", KC_MCTL: "Mission", KC_LPAD: "Launch", QK_BOOT: "Boot",
  RM_TOGG: "RGB on/off", RM_NEXT: "RGB next", RM_PREV: "RGB prev", RM_VALU: "RGB +", RM_VALD: "RGB -",
  RM_HUEU: "Hue +", RM_HUED: "Hue -", RM_SATU: "Sat +", RM_SATD: "Sat -", RM_SPDU: "Speed +", RM_SPDD: "Speed -",
  PK_TOGG: "Per-key on/off", PK_NEXT: "Per-key profile",
};
const MOD_SYMBOLS = [[0x01, "Ctrl"], [0x02, "Shift"], [0x04, "Opt"], [0x08, "Cmd"]];
const MOD_SYMBOLS_WIN = [[0x01, "Ctrl"], [0x02, "Shift"], [0x04, "Alt"], [0x08, "Win"]];

// Short text for a keycode; modifier names follow macOS unless win is set.
function legend(value, win = false) {
  const name = kc.format(value);
  if (LEGENDS[name]) return LEGENDS[name];
  if (/^KC_[A-Z0-9]$/.test(name)) return name.slice(3);
  if (/^KC_F\d+$/.test(name)) return name.slice(3);
  if (/^MC_\d+$/.test(name)) return "Macro " + name.slice(3);
  if (value >= 0x0100 && value < 0x2000 && ((value >> 8) & 0x0f)) {
    const mods = (win ? MOD_SYMBOLS_WIN : MOD_SYMBOLS).filter(([bit]) => (value >> 8) & bit).map(([, text]) => text);
    return mods.join("+") + "+" + legend(value & 0xff);
  }
  const layer = /^(MO|TG|TO|TT|OSL|DF)\((\d+)\)$/.exec(name);
  if (layer) return `${layer[1]} ${K3Via.LAYER_NAMES[layer[2]] ?? layer[2]}`;
  return name.replace(/^KC_/, "");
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
  $("status").textContent = `Connected: ${device.productName}`;
  document.body.classList.add("connected");
}

async function loadAll() {
  const via = state.via;
  state.keymap = await via.readKeymap();
  state.macroInfo = await via.macroInfo();
  const buffer = await via.readMacros();
  state.macros = K3Via.splitMacros(buffer, state.macroInfo.count).map((m) => K3Via.decodeMacro(m, kc));
  state.rgb = await via.rgbGet();
  await loadPerkey();
  renderShortcuts();
  renderKeyboard();
  renderAssign();
  renderMacros();
  renderLighting();
}

async function connect() {
  const devices = await navigator.hid.requestDevice({ filters: [USB] });
  if (devices.length) await openDevice(devices[0]);
}

function onDisconnect() {
  state.via = null;
  document.body.classList.remove("connected");
  $("status").textContent = "Disconnected";
}

// --- keymap tab ----------------------------------------------------------
function renderLayerButtons() {
  $("layers").replaceChildren(...K3Via.LAYER_NAMES.map((name, index) =>
    el("button", {
      textContent: name,
      className: index === state.layer ? "active" : "",
      onclick: () => {
        state.layer = index;
        renderLayerButtons();
        renderKeyboard();
        renderAssign();
      },
    })));
}

// Draws one layer into a container; onclick(row, col) per key.
function drawKeys(container, layer, onclick, isSelected = () => false) {
  container.replaceChildren(...K3Via.LAYOUT.map(([row, col, x, w]) => {
    const value = state.keymap[layer][row][col];
    const key = el("button", {
      className: "key" + (isSelected(row, col) ? " selected" : "") + (kc.format(value) === "KC_TRNS" ? " transparent" : ""),
      textContent: legend(value),
      title: kc.format(value),
      onclick: () => onclick(row, col),
    });
    key.style.left = `calc(${x} * var(--u))`;
    key.style.top = `calc(${row} * var(--u))`;
    key.style.width = `calc(${w} * var(--u) - 4px)`;
    return key;
  }));
}

function renderKeyboard() {
  if (!state.keymap) return;
  drawKeys($("keyboard"), state.layer, (row, col) => {
    state.selected = [row, col];
    renderKeyboard();
    renderAssign();
  }, (row, col) => state.selected && state.selected[0] === row && state.selected[1] === col);
}

async function assign(expression) {
  await guarded(async () => {
    if (!state.selected) throw new Error("Select a key first.");
    const [row, col] = state.selected;
    const value = kc.parse(expression);
    await state.via.setKeycode(state.layer, row, col, value);
    state.keymap[state.layer][row][col] = value;
    renderKeyboard();
    renderAssign();
    renderShortcuts();
    toast(`Saved: ${kc.format(value)}`);
  });
}

const KEY_GROUPS = [
  ["Letters", "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => "KC_" + c)],
  ["Digits", "1234567890".split("").map((c) => "KC_" + c)],
  ["Symbols", ["KC_GRV", "KC_MINS", "KC_EQL", "KC_LBRC", "KC_RBRC", "KC_BSLS", "KC_SCLN", "KC_QUOT", "KC_COMM", "KC_DOT", "KC_SLSH"]],
  ["Editing", ["KC_ESC", "KC_TAB", "KC_CAPS", "KC_ENT", "KC_SPC", "KC_BSPC", "KC_DEL", "KC_INS", "KC_PSCR"]],
  ["Navigation", ["KC_LEFT", "KC_DOWN", "KC_UP", "KC_RGHT", "KC_HOME", "KC_END", "KC_PGUP", "KC_PGDN"]],
  ["Function keys", Array.from({ length: 12 }, (_, i) => `KC_F${i + 1}`)],
  ["Modifiers", ["KC_LCTL", "KC_LSFT", "KC_LALT", "KC_LGUI", "KC_RCTL", "KC_RSFT", "KC_RALT", "KC_RGUI"]],
  ["Media and system", ["KC_MPRV", "KC_MPLY", "KC_MNXT", "KC_MUTE", "KC_VOLD", "KC_VOLU", "KC_BRID", "KC_BRIU", "KC_MCTL", "KC_LPAD"]],
  ["Lighting", ["RM_TOGG", "RM_NEXT", "RM_PREV", "RM_VALU", "RM_VALD", "RM_HUEU", "RM_HUED", "RM_SATU", "RM_SATD", "RM_SPDU", "RM_SPDD",
    ...["PK_TOGG", "PK_NEXT"].filter((name) => kc.value.has(name))]],
  ["Layers", ["MO(1)", "MO(3)", "TG(1)", "TG(3)", "TO(0)", "TO(2)"]],
  ["Special", ["KC_TRNS", "KC_NO", "QK_BOOT"]],
];
const SHORTCUT_PRESETS = [
  ["Lock Mac", "LCTL(LGUI(KC_Q))"],
  ["Screenshot area (Mac)", "LSFT(LGUI(KC_4))"],
  ["Screenshot (Mac)", "LSFT(LGUI(KC_3))"],
  ["Spotlight", "LGUI(KC_SPC)"],
  ["Lock Windows", "LGUI(KC_L)"],
  ["Task view (Win)", "LGUI(KC_TAB)"],
];
const SHORTCUT_MODS = [["Ctrl", "LCTL"], ["Shift", "LSFT"], ["Option / Alt", "LALT"], ["Cmd / Win", "LGUI"]];

function keyButton(expression, label) {
  return el("button", {
    textContent: label ?? legend(kc.parse(expression)),
    title: expression,
    onclick: () => assign(expression),
  });
}

function renderAssign() {
  const panel = $("assign");
  if (!state.keymap || !state.selected) {
    panel.replaceChildren(el("p", { className: "hint", textContent: "Click a key to change what it does on this layer." }));
    return;
  }
  const [row, col] = state.selected;
  const current = kc.format(state.keymap[state.layer][row][col]);

  // Shortcut builder
  const checks = SHORTCUT_MODS.map(([label, func]) => {
    const box = el("input", { type: "checkbox", value: func });
    return el("label", {}, [box, " " + label]);
  });
  const keySelect = el("select", {}, KEY_GROUPS.slice(0, 6).flatMap(([, keys]) => keys)
    .map((name) => el("option", { value: name, textContent: legend(kc.parse(name)) })));
  const shortcutButton = el("button", {
    textContent: "Assign shortcut",
    onclick: () => {
      const mods = checks.map((label) => label.firstChild).filter((box) => box.checked).map((box) => box.value);
      if (!mods.length) return toast("Tick at least one modifier.", true);
      assign(mods.reduceRight((inner, func) => `${func}(${inner})`, keySelect.value));
    },
  });

  // Free-form expression
  const input = el("input", { type: "text", value: current, spellcheck: false });
  const form = el("form", { onsubmit: (event) => { event.preventDefault(); assign(input.value); } },
    [input, el("button", { textContent: "Assign" })]);

  panel.replaceChildren(
    el("h3", { textContent: `${K3Via.LAYER_NAMES[state.layer]} layer, key [${row},${col}]` }),
    el("p", {}, ["Now: ", el("code", { textContent: current })]),
    el("details", { open: true }, [
      el("summary", { textContent: "Shortcut" }),
      el("div", { className: "buttons" }, SHORTCUT_PRESETS.map(([label, expr]) => keyButton(expr, label))),
      el("div", { className: "row" }, [...checks, keySelect, shortcutButton]),
    ]),
    el("details", { open: true }, [
      el("summary", { textContent: "Macro" }),
      el("div", { className: "buttons" }, state.macros.map((text, index) =>
        Object.assign(keyButton(kc.macroKeycode(index), `M${index}` + (text ? `: ${text.slice(0, 14)}` : "")),
          { className: text ? "" : "empty" }))),
    ]),
    ...KEY_GROUPS.map(([title, keys]) => el("details", {}, [
      el("summary", { textContent: title }),
      el("div", { className: "buttons" }, keys.map((name) => keyButton(name))),
    ])),
    el("details", {}, [
      el("summary", { textContent: "Any QMK keycode" }),
      form,
      el("p", { className: "hint", textContent: "Examples: KC_F13, LCTL(LSFT(KC_ESC)), LT(1, KC_SPC), MT(0x01, KC_ESC), TG(3)" }),
    ]),
  );
}

// --- shortcuts tab -------------------------------------------------------
// Legends printed on the keycaps, in LAYOUT order.
const PHYSICAL = ["Esc", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12", "PrtSc", "Del", "Light",
  "`", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "Backspace", "PgUp",
  "Tab", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", "\\", "PgDn",
  "Caps", "A", "S", "D", "F", "G", "H", "J", "K", "L", ";", "'", "Enter", "Home",
  "Left Shift", "Z", "X", "C", "V", "B", "N", "M", ",", ".", "/", "Right Shift", "Up", "End",
  "Left Ctrl", "Left Opt/Win", "Left Cmd/Alt", "Space", "Right Cmd/Alt", "Fn", "Right Ctrl", "Left", "Down", "Right"];
const SHORTCUT_GROUPS = [
  ["Mac", [
    ["Lock screen", "LCTL(LGUI(KC_Q))"],
    ["Screenshot of an area", "LSFT(LGUI(KC_4))"],
    ["Screenshot of the screen", "LSFT(LGUI(KC_3))"],
    ["Screenshot and recording bar", "LSFT(LGUI(KC_5))"],
    ["Spotlight", "LGUI(KC_SPC)"],
    ["Emoji picker", "LCTL(LGUI(KC_SPC))"],
    ["Force quit", "LALT(LGUI(KC_ESC))"],
    ["Mission Control", "KC_MCTL"],
    ["Launchpad", "KC_LPAD"],
  ]],
  ["Windows", [
    ["Lock screen", "LGUI(KC_L)"],
    ["Task view", "LGUI(KC_TAB)"],
    ["File Explorer", "LGUI(KC_E)"],
    ["Snip an area", "LSFT(LGUI(KC_S))"],
    ["Task Manager", "LCTL(LSFT(KC_ESC))"],
  ]],
];

// Where a keycode sits on the keyboard, as text such as "Mac: Fn + L".
function placements(value) {
  const found = [];
  state.keymap.forEach((layer, index) => K3Via.LAYOUT.forEach(([row, col], led) => {
    if (layer[row][col] !== value) return;
    const base = K3Via.LAYER_NAMES[index & ~1];
    found.push({ layer: index, row, col, text: index & 1 ? `${base}: Fn + ${PHYSICAL[led]}` : `${base}: ${PHYSICAL[led]}` });
  }));
  return found;
}

function shortcutRow(label, expression, win = false) {
  const value = kc.parse(expression);
  const chips = placements(value).map((place) => el("span", { className: "chip" }, [
    place.text,
    el("button", {
      textContent: "\u2715",
      title: "Remove from this key",
      onclick: () => guarded(async () => {
        // Fn layers fall through to the base layer again; base layers get no key.
        const empty = kc.parse(place.layer & 1 ? "KC_TRNS" : "KC_NO");
        await state.via.setKeycode(place.layer, place.row, place.col, empty);
        state.keymap[place.layer][place.row][place.col] = empty;
        renderKeyboard();
        renderAssign();
        renderShortcuts();
        toast(`Removed from ${place.text}`);
      }),
    }),
  ]));
  return el("div", { className: "shortcut" }, [
    el("span", { textContent: label }),
    el("span", { className: "combo", textContent: legend(value, win), title: expression }),
    el("div", { className: "chips" }, chips.length ? chips : [el("span", { className: "hint", textContent: "not on a key" })]),
    el("button", {
      textContent: "Put on a key",
      onclick: () => {
        state.pending = { label, expression };
        renderShortcuts();
        $("shortcut-picker").scrollIntoView?.({ block: "nearest" });
      },
    }),
  ]);
}

function renderShortcuts() {
  if (!state.keymap) return;
  const known = new Set();
  const rows = [];
  for (const [title, shortcuts] of SHORTCUT_GROUPS) {
    rows.push(el("div", { className: "group-title", textContent: title }));
    for (const [label, expression] of shortcuts) {
      known.add(kc.parse(expression));
      rows.push(shortcutRow(label, expression, title === "Windows"));
    }
  }
  // Key combinations on the keyboard that are not in the lists above.
  const others = new Set();
  state.keymap.forEach((layer) => K3Via.LAYOUT.forEach(([row, col]) => {
    const value = layer[row][col];
    if (value >= 0x0100 && value < 0x2000 && ((value >> 8) & 0x0f) && !known.has(value)) others.add(value);
  }));
  if (others.size) {
    rows.push(el("div", { className: "group-title", textContent: "Other shortcuts on this keyboard" }));
    for (const value of others) rows.push(shortcutRow(legend(value), kc.format(value)));
  }
  $("shortcut-list").replaceChildren(...rows);

  const picker = $("shortcut-picker");
  picker.hidden = !state.pending;
  if (!state.pending) return;
  $("shortcut-pending").textContent = `Click the key for "${state.pending.label}"`;
  $("shortcut-layers").replaceChildren(...K3Via.LAYER_NAMES.map((name, index) =>
    el("button", {
      textContent: name,
      className: index === state.pickerLayer ? "active" : "",
      onclick: () => {
        state.pickerLayer = index;
        renderShortcuts();
      },
    })));
  drawKeys($("shortcut-keyboard"), state.pickerLayer, (row, col) => guarded(async () => {
    const { label, expression } = state.pending;
    const value = kc.parse(expression);
    await state.via.setKeycode(state.pickerLayer, row, col, value);
    state.keymap[state.pickerLayer][row][col] = value;
    state.pending = null;
    renderKeyboard();
    renderAssign();
    renderShortcuts();
    toast(`"${label}" is now on ${placements(value).at(-1).text}`);
  }));
}

function initShortcuts() {
  $("shortcut-cancel").onclick = () => {
    state.pending = null;
    renderShortcuts();
  };
  const checks = SHORTCUT_MODS.map(([label, func]) => el("label", {}, [el("input", { type: "checkbox", value: func }), " " + label]));
  const keySelect = el("select", {}, KEY_GROUPS.slice(0, 6).flatMap(([, keys]) => keys)
    .map((name) => el("option", { value: name, textContent: legend(kc.parse(name)) })));
  $("shortcut-custom").replaceChildren(...checks, keySelect, el("button", {
    textContent: "Put on a key",
    onclick: () => {
      const mods = checks.map((label) => label.firstChild).filter((box) => box.checked).map((box) => box.value);
      if (!mods.length) return toast("Tick at least one modifier.", true);
      const expression = mods.reduceRight((inner, func) => `${func}(${inner})`, keySelect.value);
      state.pending = { label: legend(kc.parse(expression)), expression };
      renderShortcuts();
    },
  }));
}

// --- macros tab ----------------------------------------------------------
function macroBytes() {
  let total = 0;
  const errors = [];
  $("macro-list").querySelectorAll("input").forEach((input, index) => {
    try {
      total += K3Via.encodeMacro(input.value, kc).length + 1;
      input.classList.remove("invalid");
    } catch (err) {
      input.classList.add("invalid");
      errors.push(`M${index}: ${err.message}`);
    }
  });
  $("macro-usage").textContent = errors.length ? errors[0] : `${total} of ${state.macroInfo.size} bytes used`;
  $("macro-usage").classList.toggle("invalid", errors.length > 0 || total > state.macroInfo.size);
  return errors.length === 0 && total <= state.macroInfo.size;
}

function renderMacros() {
  $("macro-list").replaceChildren(...state.macros.map((text, index) =>
    el("label", { className: "macro" }, [
      el("span", { textContent: `M${index}` }),
      el("input", { type: "text", value: text, spellcheck: false, oninput: macroBytes }),
    ])));
  macroBytes();
}

async function saveMacros() {
  await guarded(async () => {
    if (!macroBytes()) throw new Error("Fix the macros marked in red first.");
    const texts = Array.from($("macro-list").querySelectorAll("input"), (input) => input.value);
    await state.via.writeMacros(K3Via.joinMacros(texts.map((text) => K3Via.encodeMacro(text, kc))));
    state.macros = texts;
    renderAssign();
    toast("Macros saved and read back.");
  });
}

// --- lighting tab --------------------------------------------------------
function renderLighting() {
  if (!state.rgb) return;
  const effect = $("rgb-effect");
  effect.replaceChildren(...K3_TABLE.rgb_effects.map((name, index) =>
    el("option", { value: index, textContent: name.toLowerCase().replaceAll("_", " ") })));
  effect.value = state.rgb.effect;
  for (const name of ["brightness", "speed", "hue", "sat"]) $("rgb-" + name).value = state.rgb[name];
  updateSwatch();
}

function updateSwatch() {
  const hue = ($("rgb-hue").value / 255) * 360;
  const sat = ($("rgb-sat").value / 255) * 100;
  $("rgb-swatch").style.background = `hsl(${hue} ${sat}% ${100 - sat / 2}%)`;
}

async function rgbChanged(name) {
  await guarded(async () => {
    const via = state.via;
    if (name === "hue" || name === "sat") {
      state.rgb.hue = Number($("rgb-hue").value);
      state.rgb.sat = Number($("rgb-sat").value);
      await via.rgbSet("color", state.rgb.hue, state.rgb.sat);
      updateSwatch();
    } else {
      state.rgb[name] = Number($("rgb-" + name).value);
      await via.rgbSet(name, state.rgb[name]);
      if (name === "effect" && state.perkey) $("perkey-enabled").checked = state.rgb.effect === state.perkey.info.mode;
    }
  });
}

// --- per-key colours (lighting tab) --------------------------------------
const hex = ([r, g, b]) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
const unhex = (text) => [1, 3, 5].map((i) => parseInt(text.slice(i, i + 2), 16));

async function loadPerkey() {
  const via = state.via;
  const info = await via.perkeyInfo();
  $("perkey").hidden = !info;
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
  $("perkey-enabled").checked = await via.perkeyEnabled();
  renderPerkey();
}

function renderPerkey() {
  const pk = state.perkey;
  if (!pk) return;
  const profile = $("perkey-profile");
  profile.replaceChildren(...Array.from({ length: pk.info.profiles }, (_, i) =>
    el("option", { value: i, textContent: String(i + 1) })));
  profile.value = pk.info.active;
  $("perkey-palette").replaceChildren(...pk.palette.map((color, index) => {
    const swatch = el("button", {
      className: index === pk.brush ? "selected" : "",
      title: `Palette ${index}: ${hex(color)}`,
      onclick: () => {
        pk.brush = index;
        renderPerkey();
      },
    });
    swatch.style.background = hex(color);
    return swatch;
  }));
  $("perkey-color").value = hex(pk.palette[pk.brush]);
  $("perkey-keyboard").replaceChildren(...K3Via.LAYOUT.map(([row, col, x, w], led) => {
    const key = el("div", {
      className: "key",
      textContent: state.keymap ? legend(state.keymap[0][row][col]) : "",
      onmousedown: (event) => {
        event.preventDefault();
        paint(led);
      },
      onmouseenter: (event) => {
        if (event.buttons & 1) paint(led);
      },
    });
    key.style.left = `calc(${x} * var(--u))`;
    key.style.top = `calc(${row} * var(--u))`;
    key.style.width = `calc(${w} * var(--u) - 4px)`;
    key.style.background = hex(pk.palette[pk.keys[led]]);
    key.style.borderRadius = "6px";
    key.style.border = "1px solid var(--line)";
    return key;
  }));
}

async function paint(led) {
  const pk = state.perkey;
  if (pk.keys[led] === pk.brush) return;
  pk.keys[led] = pk.brush;
  renderPerkey();
  await guarded(() => state.via.perkeySetKeys(led, [pk.brush]));
}

async function perkeyFill(keys) {
  const pk = state.perkey;
  pk.keys = keys;
  renderPerkey();
  await guarded(() => state.via.perkeySetKeys(0, keys));
}

function initPerkey() {
  $("perkey-enabled").onchange = (event) => guarded(async () => {
    await state.via.perkeySetEnabled(event.target.checked);
    state.rgb = await state.via.rgbGet();
    renderLighting();
  });
  $("perkey-profile").onchange = (event) => guarded(async () => {
    await state.via.perkeySelect(Number(event.target.value));
    await loadPerkey();
  });
  $("perkey-color").oninput = (event) => guarded(async () => {
    const pk = state.perkey;
    pk.palette[pk.brush] = unhex(event.target.value);
    renderPerkey();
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
    for (const [layer, row, col, value] of changes) {
      await state.via.setKeycode(layer, row, col, value);
      state.keymap[layer][row][col] = value;
    }
    if (macrosDiffer) {
      const texts = doc.macros.concat(Array(state.macroInfo.count).fill("")).slice(0, state.macroInfo.count);
      await state.via.writeMacros(K3Via.joinMacros(texts.map((text) => K3Via.encodeMacro(text, kc))));
      state.macros = texts;
    }
    renderKeyboard();
    renderAssign();
    renderShortcuts();
    renderMacros();
    toast("Restored and read back.");
  });
}

// --- wiring --------------------------------------------------------------
function showTab(name) {
  document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll("main section").forEach((s) => (s.hidden = s.id !== "tab-" + name));
}

function init() {
  document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  showTab("keymap");
  renderLayerButtons();
  renderAssign();
  if (!("hid" in navigator)) {
    $("status").textContent = "WebHID is not available. Use Chrome or Edge, and open this page from a file, localhost or https.";
    $("connect").disabled = true;
    return;
  }
  $("connect").onclick = () => guarded(connect);
  $("macro-save").onclick = saveMacros;
  for (const name of ["brightness", "speed", "hue", "sat", "effect"]) {
    $("rgb-" + name).addEventListener("input", () => rgbChanged(name));
  }
  initPerkey();
  initShortcuts();
  $("rgb-save").onclick = () => guarded(async () => {
    await state.via.rgbSave();
    toast("Lighting saved as the default.");
  });
  $("backup-download").onclick = download;
  $("backup-file").onchange = (event) => event.target.files[0] && restore(event.target.files[0]);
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
