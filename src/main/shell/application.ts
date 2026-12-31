// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, Menu, nativeImage, Tray } from 'electron';
import iconPath from '../../assets/icon.png?asset';
import dockIconPath from '../../assets/icon-macos.png?asset';
import trayIconPath from '../../assets/brand-mark.png?asset';
import { ipcChannels } from '../../ipcChannels';
import { resolveLocale, translate } from '../../i18n';
import type { Locale } from '../../i18n';
import { menuTemplate } from '../../menu';
import { trayMenuTemplate } from '../../tray';
import type { TrayState } from '../../tray';
import { showOrCreateWindow, windowCloseAction } from '../../single-instance';
import { errorDetail } from '../../errors';
import type { ColimaAction, ColimaOperation, ColimaSnapshot } from '../../types';
import type { DesktopSession } from '../session';
import { respond } from '../ipc/result';

interface ShellServices {
  session: DesktopSession;
  colima: { snapshot(): Promise<ColimaSnapshot> };
  quitHandler: { isStopping(): boolean };
  terminals: { closeOwner(owner: number): void };
  containerLogs: { closeOwner(owner: number): void };
  hubLogin: { cancel(owner: number): void };
  buildFiles: Map<number, { profile: string; file: string }>;
  buildControllers: Map<number, AbortController>;
  performTrayAction(action: ColimaAction): Promise<void>;
}

/**
 * Window, menu, and tray. This module owns how the app is shown. It does not
 * decide which Colima profile is selected; it reads that from DesktopSession.
 * Tray status and stop follow that profile, and stay disabled while an
 * exclusive operation is running.
 *
 * A tray refresh captures a request number. Starting or finishing a Colima
 * action invalidates that number so a slow snapshot cannot paint over the
 * busy or loading menu.
 */
export function createApplicationShell(services: ShellServices) {
  const rendererFile = path.join(__dirname, '../renderer/index.html');
  const developmentRenderer = !app.isPackaged && process.env.ELECTRON_RENDERER_URL;
  const rendererUrl = new URL(developmentRenderer || pathToFileURL(rendererFile)).href;
  let locale = resolveLocale(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG);
  let tray: Tray | null = null;
  let trayState: TrayState = { kind: 'loading' };
  let trayRequest = 0;
  let trayTimer: NodeJS.Timeout | undefined;
  let closeAllowed = false;

  function broadcastOperation(operation: ColimaOperation | null): void {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(ipcChannels.colimaOperation, operation);
    }
  }

  function broadcastChanged(): void {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(ipcChannels.colimaChanged);
  }

  function openWindow(section?: 'settings' | 'about'): void {
    showOrCreateWindow(BrowserWindow, createWindow);
    if (!section) return;
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) return;
    const channel = section === 'settings' ? ipcChannels.openSettings : ipcChannels.openAbout;
    const send = () => {
      if (!window.isDestroyed()) window.webContents.send(channel);
    };
    if (window.webContents.isLoadingMainFrame()) window.webContents.once('did-finish-load', send);
    else send();
  }

  function updateTray(): void {
    if (!tray) return;
    tray.setToolTip('Colima Desktop');
    tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate(locale, trayState, services.session.actionInProgress, {
      open: () => openWindow(),
      settings: () => openWindow('settings'),
      about: () => openWindow('about'),
      perform: (action) => { void services.performTrayAction(action); },
      quit: () => app.quit()
    }, services.session.profile)));
  }

  async function refreshTray(): Promise<void> {
    const request = ++trayRequest;
    try {
      await services.session.mirrorsReady;
      const snapshot = await services.colima.snapshot();
      await services.session.initializeListedMirrors(snapshot.instances.map((instance) => instance.name));
      if (request === trayRequest) trayState = { kind: 'ready', snapshot };
    } catch (error) {
      if (request === trayRequest) {
        console.error('Unable to refresh tray status:', error);
        trayState = { kind: 'unavailable' };
      }
    }
    if (request === trayRequest) updateTray();
  }

  function createWindow(): void {
    const icon = nativeImage.createFromPath(iconPath);
    const dockIcon = process.platform === 'darwin' ? nativeImage.createFromPath(dockIconPath) : null;
    const invalidIconPath = icon.isEmpty() ? iconPath : dockIcon?.isEmpty() ? dockIconPath : null;
    if (invalidIconPath) {
      const detail = `Unable to load application icon: ${invalidIconPath}`;
      console.error(detail);
      dialog.showErrorBox('Colima Desktop', translate(resolveLocale(app.getLocale()), 'errorUnexpected', { detail }));
      app.exit(1);
      return;
    }
    if (dockIcon && !app.isPackaged && process.env.COLIMA_DESKTOP_BRANDED_RUNTIME !== '1') {
      app.dock?.setIcon(dockIcon);
    }
    app.setAboutPanelOptions({ iconPath });

    const window = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 1024,
      minHeight: 680,
      backgroundColor: '#f7f8fb',
      title: 'Colima Desktop',
      icon,
      ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 18, y: 19 } } : {}),
      ...(process.platform === 'win32' ? { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#2464df', symbolColor: '#ffffff', height: 58 } } : {}),
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });

    window.on('close', (event) => {
      const action = windowCloseAction(closeAllowed, services.quitHandler.isStopping(), tray !== null);
      if (action === 'close') return;
      event.preventDefault();
      if (action === 'hide') window.hide();
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    const owner = window.webContents.id;
    // Sessions are owned by the webContents that opened them. Navigation or a
    // crashed renderer must not leave a PTY, log stream, or build running.
    const closeSessions = () => {
      services.terminals.closeOwner(owner);
      services.containerLogs.closeOwner(owner);
      services.hubLogin.cancel(owner);
      services.buildFiles.delete(owner);
      services.buildControllers.get(owner)?.abort();
    };
    window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) closeSessions();
    });
    window.webContents.on('render-process-gone', closeSessions);
    window.webContents.once('destroyed', closeSessions);
    if (developmentRenderer) void window.loadURL(rendererUrl);
    else void window.loadFile(rendererFile);
  }

  function showWindow(): void {
    showOrCreateWindow(BrowserWindow, createWindow);
  }

  function setLocale(value: unknown): void {
    locale = resolveLocale(value);
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(locale, { about: () => openWindow('about') })));
    updateTray();
  }

  return {
    rendererUrl,
    locale: () => locale,
    setLocale,
    broadcastOperation,
    broadcastChanged,
    updateTray,
    invalidateTray: () => { trayRequest += 1; },
    reloadTray: () => {
      trayState = { kind: 'loading' };
      updateTray();
      void refreshTray();
    },
    refreshTray,
    reportMirrorFailure: (detail: string) => {
      dialog.showErrorBox('Colima Desktop', translate(locale, 'errorDefaultMirrors', { detail }));
    },
    openWindow,
    showWindow,
    start() {
      setLocale(app.getLocale());
      services.session.primeMirrors();
      try {
        const image = nativeImage.createFromPath(trayIconPath).resize({ width: 22, height: 22 });
        if (image.isEmpty()) throw new Error(`Unable to load tray icon: ${trayIconPath}`);
        if (process.platform === 'darwin') image.setTemplateImage(true);
        tray = new Tray(image);
        updateTray();
        void refreshTray();
        trayTimer = setInterval(() => { if (!services.session.actionInProgress) void refreshTray(); }, 30_000);
      } catch (error) {
        console.error('Unable to create tray:', error);
        dialog.showErrorBox('Colima Desktop', translate(locale, 'errorUnexpected', { detail: errorDetail(error) }));
      }
      showWindow();
      app.on('activate', () => showWindow());
    },
    stopTrayTimer() {
      if (trayTimer) clearInterval(trayTimer);
    },
    hasTray: () => tray !== null,
    allowWindowClose() { closeAllowed = true; }
  };
}

export type ApplicationShell = ReturnType<typeof createApplicationShell>;

/** Tray actions report a localized dialog instead of an IPC result. */
export function performTrayAction(session: DesktopSession, shell: ApplicationShell, action: ColimaAction): Promise<void> {
  return respond(() => session.perform(action, session.profile)).then((result) => {
    if (result.error) {
      dialog.showErrorBox('Colima Desktop', translate(shell.locale(), result.error.key, result.error.parameters));
    }
  });
}
