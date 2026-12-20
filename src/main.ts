import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { ColimaError, createColima } from './colima';
import { errorDetail } from './errors';
import { resolveLocale, translate } from './i18n';
import { menuTemplate } from './menu';
import { acquireSingleInstanceLock, showOrCreateWindow } from './single-instance';
import type { ColimaResult } from './types';

const colima = createColima();
const installUrl = 'https://github.com/abiosoft/colima/blob/main/docs/INSTALL.md';
let actionInProgress = false;

function createWindow(): void {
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

async function respond<T>(operation: () => Promise<T>): Promise<ColimaResult<T>> {
  try {
    return { value: await operation() };
  } catch (error) {
    if (error instanceof ColimaError) {
      return { error: { key: error.key, parameters: error.parameters } };
    }
    console.error('Unexpected Colima error:', error);
    return { error: { key: 'errorUnexpected', parameters: { detail: errorDetail(error) } } };
  }
}

function setMenu(locale: unknown): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(resolveLocale(locale))));
}

let hasLock = false;
let lockError: string | null = null;
try {
  hasLock = acquireSingleInstanceLock(app);
} catch (error) {
  lockError = errorDetail(error);
}

if (lockError !== null) {
  console.error('Unable to acquire the single-instance lock:', lockError);
  const locale = resolveLocale(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG);
  dialog.showErrorBox('Colima Desktop', translate(locale, 'errorSingleton', { detail: lockError }));
  app.exit(1);
} else if (!hasLock) {
  app.quit();
} else {
  ipcMain.handle('colima:snapshot', () => respond(() => colima.snapshot()));
  ipcMain.handle('colima:perform', (_event, action: unknown, profile: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      await colima.perform(action, profile);
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('app:open-install-guide', () => shell.openExternal(installUrl));
  ipcMain.handle('app:set-locale', (_event, locale: unknown) => setMenu(locale));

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
