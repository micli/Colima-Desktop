// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');

const userInfo = os.userInfo;
os.userInfo = (options) => ({ ...userInfo(options), homedir: process.env.COLIMA_TEST_HOME });

const load = Module._load;
let observing = false;
let dockOverrides = 0;

Module._load = function (request, parent, isMain) {
  const result = load.call(this, request, parent, isMain);
  if (request === 'electron' && result.app && !observing) {
    observing = true;
    result.app.once('ready', () => {
      if (result.app.dock) {
        const setIcon = result.app.dock.setIcon;
        result.app.dock.setIcon = function (icon) {
          dockOverrides++;
          return setIcon.call(this, icon);
        };
      }
      result.app.once('browser-window-created', (_event, window) => {
        window.webContents.once('did-finish-load', () => result.app.quit());
      });
    });
    result.app.once('will-quit', () => {
      fs.writeFileSync(process.env.COLIMA_TEST_REPORT, JSON.stringify({
        executable: process.execPath,
        dockOverrides,
        brandedRuntime: process.env.COLIMA_DESKTOP_BRANDED_RUNTIME,
        appName: result.app.getName()
      }));
    });
  }
  return result;
};
