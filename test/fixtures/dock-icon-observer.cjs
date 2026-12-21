// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const fs = require('node:fs');
const Module = require('node:module');

const load = Module._load;
let observing = false;

Module._load = function (request, parent, isMain) {
  const result = load.call(this, request, parent, isMain);
  if (request === 'electron' && result.app && !observing) {
    observing = true;
    result.app.once('ready', () => {
      if (!result.app.dock) return;
      const original = result.app.dock.setIcon;
      result.app.dock.setIcon = function (icon) {
        const actual = typeof icon === 'string' ? result.nativeImage.createFromPath(icon) : icon;
        const expected = result.nativeImage.createFromPath(process.env.COLIMA_TEST_ICON);
        const { width, height } = actual.getSize();
        const pixels = actual.toBitmap();
        const matches = !actual.isEmpty() && !expected.isEmpty() &&
          pixels.equals(expected.toBitmap());
        const transparentCorners = width > 0 && height > 0 &&
          [0, width - 1, width * (height - 1), width * height - 1]
            .every((pixel) => pixels[pixel * 4 + 3] === 0);
        fs.writeFileSync(process.env.COLIMA_TEST_DOCK_REPORT, JSON.stringify({ matches, width, height, transparentCorners }));
        return original.call(this, icon);
      };
    });
  }
  return result;
};
