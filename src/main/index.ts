// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import path from 'node:path';
import { app, dialog, net, safeStorage, shell } from 'electron';
import { ColimaError, createColima } from './services/colimaService';
import { createColimaInstaller } from './services/colimaInstaller';
import { createHubService } from './services/hubService';
import { createHubLoginService } from './services/hubLoginService';
import { createHubSessionStore, restoreHubSession } from './services/hubSessionStore';
import { createBuildService } from './services/buildService';
import { createContainerdBuildService } from './services/containerdBuildService';
import { createDesktopPreferences } from './services/desktopPreferences';
import { createQuitHandler, stopOnQuitEnabled } from './services/quitHandler';
import { createTerminalService } from './services/terminalService';
import { createContainerLogService } from './services/containerLogService';
import { errorDetail } from '../errors';
import { resolveLocale, translate } from '../i18n';
import { acquireSingleInstanceLock } from '../single-instance';
import { createWslDockerBridge } from './services/wslDockerBridge';
import { DesktopSession } from './session';
import type { SessionHost } from './session';
import { createApplicationShell } from './shell/application';
import type { ApplicationShell } from './shell/application';
import { registerIpc } from './ipc/register';

/**
 * Composition root. This file wires the process and does not implement a feature.
 *
 *   renderer --preload--> IPC registrars --> DesktopSession --> runtime port
 *                                                    |
 *                                                    +--> Colima CLI
 *
 * The session owns the selected profile. The shell owns windows and the tray.
 * IPC registrars translate between those two and never construct a runtime
 * adapter themselves. A second process stops here, before any of that is bound.
 */
const colimaDirectory = path.join(app.getPath('userData'), 'bin');
const colima = createColima({ managedExecutable: path.join(colimaDirectory, 'colima') });
const desktopPreferences = createDesktopPreferences(app.getPath('userData'));
const installer = createColimaInstaller({ directory: colimaDirectory, request: (url, init) => net.fetch(url, init) });
const hubSessions = createHubSessionStore({
  file: path.join(app.getPath('userData'), 'hub-session.bin'),
  cipher: {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (value) => safeStorage.encryptString(value),
    decrypt: (value) => safeStorage.decryptString(value)
  }
});
const hub = createHubService({ request: (url, init) => net.fetch(url, init), sessions: hubSessions });
const hubLogin = createHubLoginService({
  login: (username, secret) => hub.login(username, secret),
  logout: () => hub.logout(false),
  openBrowser: (url) => shell.openExternal(url),
  request: (url, init) => net.fetch(url, init)
});
const builds = createBuildService();
const containerdBuilds = createContainerdBuildService(path.join(app.getPath('userData'), 'containerd-builds'), colima);
const buildFiles = new Map<number, { profile: string; file: string }>();
const buildControllers = new Map<number, AbortController>();

let session: DesktopSession;
const terminals = createTerminalService(() => session.socketPath);
const containerLogs = createContainerLogService(() => session.socketPath);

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
  let shell: ApplicationShell;
  const host: SessionHost = {
    locale: () => shell.locale(),
    broadcastOperation: (operation) => shell.broadcastOperation(operation),
    broadcastChanged: () => shell.broadcastChanged(),
    updateTray: () => shell.updateTray(),
    invalidateTray: () => shell.invalidateTray(),
    reloadTray: () => shell.reloadTray(),
    reportMirrorFailure: (detail) => shell.reportMirrorFailure(detail)
  };
  session = new DesktopSession(colima, installer, host, (profile) => containerdBuilds.clear(profile),
    process.platform === 'win32' ? createWslDockerBridge() : undefined);
  const quitHandler = createQuitHandler({
    enabled: () => stopOnQuitEnabled(() => desktopPreferences.getStopOnQuit()),
    busy: () => session.actionInProgress,
    busyError: () => new ColimaError('errorBusy'),
    setBusy: (value) => {
      session.actionInProgress = value;
      session.publishOperation(value ? { action: 'quit', detail: '' } : null);
      if (value && app.isReady()) shell.showWindow();
      shell.updateTray();
    },
    stopAll: () => colima.stopAll((profile, detail) => {
      session.publishOperation({ action: 'quit', profile, detail });
    }),
    showError: (error) => {
      console.error('Unable to stop Colima instances on quit:', error);
      const detail = error instanceof ColimaError
        ? translate(shell.locale(), error.key, error.parameters) : errorDetail(error);
      dialog.showErrorBox('Colima Desktop', translate(shell.locale(), 'errorStopOnQuit', { detail }));
    },
    quit: () => app.quit()
  });
  shell = createApplicationShell({
    session,
    colima,
    quitHandler,
    terminals,
    containerLogs,
    hubLogin,
    buildFiles,
    buildControllers
  });

  let hubReady = Promise.resolve();
  registerIpc({
    session,
    rendererUrl: shell.rendererUrl,
    locale: () => shell.locale(),
    setLocale: (value) => shell.setLocale(value),
    updateTray: () => shell.updateTray(),
    refreshTray: () => shell.refreshTray(),
    colima,
    installer,
    hub,
    hubLogin,
    hubReady: () => hubReady,
    builds,
    containerdBuilds,
    preferences: desktopPreferences,
    terminals,
    containerLogs,
    quitHandler,
    buildFiles,
    buildControllers
  });

  app.on('second-instance', () => {
    if (app.isReady()) shell.showWindow();
  });
  app.whenReady().then(() => {
    hubReady = restoreHubSession(hubSessions, (username, secret) => hub.login(username, secret));
    shell.start();
  });
  app.on('before-quit', (event) => {
    if (quitHandler.handle(event)) return;
    shell.allowWindowClose();
    shell.stopTrayTimer();
    void session.release();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !shell.hasTray()) app.quit();
  });
}
