const path = require('node:path');
const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const { ColimaError, createColima } = require('./colima');
const { resolveLocale, translate } = require('./i18n');
const { menuTemplate } = require('./menu');
const { acquireSingleInstanceLock, showOrCreateWindow } = require('./single-instance');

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

async function respond(operation) {
  try {
    return { value: await operation() };
  } catch (error) {
    if (error instanceof ColimaError) {
      return { error: { key: error.key, parameters: error.parameters } };
    }
    console.error('Unexpected Colima error:', error);
    return { error: { key: 'errorUnexpected', parameters: { detail: error instanceof Error ? error.message : String(error) } } };
  }
}

function setMenu(locale) {
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(resolveLocale(locale))));
}

let hasLock;
let lockError;
try {
  hasLock = acquireSingleInstanceLock(app);
} catch (error) {
  lockError = error;
}

if (lockError) {
  console.error('Unable to acquire the single-instance lock:', lockError);
  const locale = resolveLocale(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG);
  dialog.showErrorBox('Colima Desktop', translate(locale, 'errorSingleton', { detail: lockError.message }));
  app.exit(1);
} else if (!hasLock) {
  app.quit();
} else {
  ipcMain.handle('colima:snapshot', () => respond(() => colima.snapshot()));
  ipcMain.handle('colima:perform', (_event, action, profile) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      await colima.perform(action, profile);
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('app:open-install-guide', () => shell.openExternal(installUrl));
  ipcMain.handle('app:set-locale', (_event, locale) => setMenu(locale));

  app.on('second-instance', () => {
    if (app.isReady()) showOrCreateWindow(BrowserWindow, createWindow);
  });

  app.whenReady().then(() => {
    setMenu(app.getLocale());
    showOrCreateWindow(BrowserWindow, createWindow);
    app.on('activate', () => showOrCreateWindow(BrowserWindow, createWindow));
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
