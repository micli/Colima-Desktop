const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function acquireSingleInstanceLock(app) {
  const home = os.userInfo().homedir;
  const directory = process.platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support', 'colima-desktop')
    : path.join(home, '.config', 'colima-desktop');
  const userData = app.getPath('userData');
  fs.mkdirSync(directory, { recursive: true });

  // Electron scopes its lock to userData; use one stable location even for custom profiles.
  app.setPath('userData', directory);
  try {
    return app.requestSingleInstanceLock();
  } finally {
    app.setPath('userData', userData);
  }
}

function showOrCreateWindow(BrowserWindow, createWindow) {
  const window = BrowserWindow.getAllWindows()[0];
  if (!window) {
    createWindow();
    return;
  }
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
}

module.exports = { acquireSingleInstanceLock, showOrCreateWindow };
