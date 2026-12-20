const path = require('node:path');
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { createColima } = require('./colima');

const colima = createColima();
const installUrl = 'https://github.com/abiosoft/colima/blob/main/docs/INSTALL.md';
let actionInProgress = false;

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#f7f8fb',
    title: 'Colima Desktop',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 18, y: 19 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.loadFile(path.join(__dirname, 'index.html'));
}

ipcMain.handle('colima:snapshot', () => colima.snapshot());
ipcMain.handle('colima:perform', async (_event, action, profile) => {
  if (actionInProgress) throw new Error('已有实例操作正在进行，请稍候。');
  actionInProgress = true;
  try {
    await colima.perform(action, profile);
  } finally {
    actionInProgress = false;
  }
});
ipcMain.handle('app:open-install-guide', () => shell.openExternal(installUrl));

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
