// Desktop shell around the configurator page (web/k3-config.html).
//
// The page is the same single file that runs in Chrome. Electron has no device
// chooser of its own, so this process answers the page's WebHID request: it
// hands over the K3's raw HID interface and nothing else. No preload script, no
// Node access in the page, no network use.
"use strict";
const { app, BrowserWindow, Menu, dialog, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// The keyboard under the QMK firmware. Same IDs as USB in web/src/app.js.
const K3 = { vendorId: 0x3434, productId: 0xfe04 };
const isK3 = (device) => Boolean(device) && device.vendorId === K3.vendorId && device.productId === K3.productId;

// Packaged: the page sits next to this file. From the repository: in web/.
const page = [path.join(__dirname, "k3-config.html"), path.join(__dirname, "..", "web", "k3-config.html")]
  .find((file) => fs.existsSync(file));
const isOurPage = (origin) => typeof origin === "string" && origin.startsWith("file://");

let win = null;

function setupHid(ses) {
  // navigator.hid.requestDevice(): the list holds what matches the page's
  // filter. Pick the K3 without asking; cancel the request when it is absent.
  ses.on("select-hid-device", (event, details, callback) => {
    event.preventDefault();
    const device = details.deviceList.find(isK3);
    if (!device && win) {
      dialog.showMessageBox(win, {
        type: "info",
        message: "Keyboard not found",
        detail: "Plug the K3 in with the cable and press Connect again. " +
          "It has to run the QMK firmware (USB ID 3434:FE04).",
      });
    }
    callback(device ? device.deviceId : undefined);
  });
  // Lets navigator.hid.getDevices() return the K3 straight away, so the page
  // connects by itself when the keyboard is already plugged in at start.
  ses.setDevicePermissionHandler((details) =>
    details.deviceType === "hid" && isOurPage(details.origin) && isK3(details.device));
  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) =>
    permission === "hid" && isOurPage(details.securityOrigin || requestingOrigin));
  ses.setPermissionRequestHandler((webContents, permission, callback) => callback(false));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    useContentSize: true,
    show: false,
    backgroundColor: "#EBEBEB",
    title: "K3 Configurator",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // Below this the 40 px minimum key size of the page no longer fits.
  win.setMinimumSize(1000, 780);
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => { win = null; });
  // The page is one local file; it never has a reason to go anywhere else.
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.loadURL(pathToFileURL(page).href);
}

// Two instances would both hold the raw HID interface, and each would receive
// the other's replies.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    if (!page) {
      dialog.showErrorBox("K3 Configurator", "k3-config.html is missing. Run tools/build_web.py first.");
      app.quit();
      return;
    }
    app.setAboutPanelOptions({
      applicationName: "K3 Configurator",
      applicationVersion: app.getVersion(),
      credits: "Configures a Keychron K3 V2 running QMK over VIA raw HID. Not a Keychron product.",
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]));
    setupHid(session.defaultSession);
    createWindow();
  });
  // One window, one job: closing it quits, which also releases the keyboard.
  app.on("window-all-closed", () => app.quit());
}
