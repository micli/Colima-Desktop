// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, shell, Tray } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import iconPath from '../assets/icon.png?asset';
import dockIconPath from '../assets/icon-macos.png?asset';
import trayIconPath from '../assets/brand-mark.png?asset';
import { ColimaError, createColima, validateColimaOperation } from './services/colimaService';
import { createColimaInstaller } from './services/colimaInstaller';
import { ContainerStartError, createDockerService, defaultDockerSocket, validatePortBindings } from './services/dockerService';
import { createVolumeService } from './services/volumeService';
import { createHubService } from './services/hubService';
import { createHubLoginService } from './services/hubLoginService';
import hubCredentialHelperPath from './services/hubCredentialHelper.cjs?asset';
import { BuildTargetError, createBuildService, dockerfileSource } from './services/buildService';
import { containerdShellArgs, createContainerdService } from './services/containerdService';
import { containerdLogSource } from './services/containerdLogs';
import { createContainerdBuildService } from './services/containerdBuildService';
import { createIncusService, incusShellCommand } from './services/incusService';
import { checkIncusStart, configDirectory, createSettingsService, inheritsIncusRuntime, newProfileUsesDefaultMirrors } from './services/settingsService';
import { createDesktopPreferences } from './services/desktopPreferences';
import { createQuitHandler } from './services/quitHandler';
import { createTerminalService } from './services/terminalService';
import { createContainerLogService } from './services/containerLogService';
import { errorDetail } from '../errors';
import { baseColimaRuntime, managementRuntime, usableProfileName } from '../colimaProfiles';
import type { CreatableColimaRuntime } from '../colimaProfiles';
import { defaultRegistryMirrors } from '../registryMirrors';
import { ContainerCreationError } from '../containerCreation';
import { resolveLocale, translate } from '../i18n';
import { menuTemplate } from '../menu';
import { trayMenuTemplate } from '../tray';
import type { TrayState } from '../tray';
import { acquireSingleInstanceLock, showOrCreateWindow } from '../single-instance';
import type { BuildOutcome, ColimaAction, ColimaGuide, ColimaOperation, ColimaResult, ImageTransferProgress } from '../types';

const colimaDirectory = path.join(app.getPath('userData'), 'bin');
const incusClientDirectory = path.join(app.getPath('userData'), 'incus-cli');
const incusCreationEnabled = process.platform === 'darwin' && process.env.COLIMA_DESKTOP_ENABLE_INCUS_CREATE === '1';
const colima = createColima({ managedExecutable: path.join(colimaDirectory, 'colima'), incusConfigDirectory: incusClientDirectory });
const desktopPreferences = createDesktopPreferences(app.getPath('userData'));
const installer = createColimaInstaller({ directory: colimaDirectory, request: (url, init) => net.fetch(url, init) });
let activeProfile = 'default';
let activeRuntime: CreatableColimaRuntime | null = null;
let defaultRuntime: CreatableColimaRuntime | null = null;
let activeSocket = defaultDockerSocket;
let activeIncusSocket = '';
let docker = createDockerService(activeSocket);
const hub = createHubService({ request: (url, init) => net.fetch(url, init) });
const hubLogin = createHubLoginService({
  helperPath: hubCredentialHelperPath,
  login: (username, secret) => hub.login(username, secret),
  logout: () => hub.logout(),
  openBrowser: (url) => shell.openExternal(url)
});
let volumes = createVolumeService(activeSocket);
const builds = createBuildService();
const containerdBuilds = createContainerdBuildService(path.join(app.getPath('userData'), 'containerd-builds'), colima);
const buildFiles = new Map<number, { profile: string; file: string }>();
const buildControllers = new Map<number, AbortController>();
let settings = createSettingsService({ profile: activeProfile });
const terminals = createTerminalService(() => activeSocket);
const containerLogs = createContainerLogService(() => activeSocket);
const rendererFile = path.join(__dirname, '../renderer/index.html');
const developmentRenderer = !app.isPackaged && process.env.ELECTRON_RENDERER_URL;
const rendererUrl = new URL(developmentRenderer || pathToFileURL(rendererFile)).href;
const installUrl = 'https://github.com/abiosoft/colima/blob/main/docs/INSTALL.md';
const projectRepositoryUrl = 'https://github.com/micli/Colima-Desktop';
const dockerEngineDocsUrl = 'https://docs.docker.com/reference/cli/dockerd/#daemon-configuration-file';
const colimaGuideUrls: Record<ColimaGuide, string> = {
  profiles: 'https://colima.run/docs/profiles/',
  configuration: 'https://colima.run/docs/configuration/',
  runtimes: 'https://colima.run/docs/runtimes/',
  faq: 'https://colima.run/docs/faq/'
};
let actionInProgress = false;
let colimaOperation: ColimaOperation | null = null;
let locale = resolveLocale(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG);
let tray: Tray | null = null;
let trayState: TrayState = { kind: 'loading' };
let trayRequest = 0;
let trayTimer: NodeJS.Timeout | undefined;
let mirrorsReady: Promise<void> = Promise.resolve();
let mirrorQueue: Promise<void> = Promise.resolve();
const reportedMirrorErrors = new Map<string, string>();

function requireDocker(): typeof docker {
  if (activeRuntime !== 'docker') throw new ColimaError('errorRuntimeUnsupported');
  return docker;
}

function containerd() {
  const profile = activeProfile;
  return createContainerdService((args, timeout, progress) => colima.nerdctl(profile, args, timeout, progress),
    (args, credentials, progress) => colima.nerdctlAuthenticated(profile, args, credentials, progress));
}

function resources() {
  return activeRuntime === 'containerd' ? containerd() : requireDocker();
}

function incus() {
  if (activeRuntime !== 'incus' || !activeIncusSocket) throw new ColimaError('errorRuntimeUnsupported');
  return createIncusService(activeIncusSocket);
}

function initializeProfileMirrors(profile: string): Promise<'missing' | 'unchanged' | 'configured'> {
  const pending = mirrorQueue.then(() => createSettingsService({ profile }).initializeDefaultMirrors());
  mirrorQueue = pending.then(() => undefined, () => undefined);
  return pending;
}

async function initializeListedMirrors(names: string[]): Promise<void> {
  const failures: string[] = [];
  for (const profile of new Set(['default', ...names.filter(usableProfileName)])) {
    try {
      await initializeProfileMirrors(profile);
      reportedMirrorErrors.delete(profile);
    } catch (error) {
      const detail = errorDetail(error);
      if (reportedMirrorErrors.get(profile) !== detail) failures.push(`${profile}: ${detail}`);
      reportedMirrorErrors.set(profile, detail);
    }
  }
  if (failures.length) {
    const detail = failures.join('\n');
    console.error('Unable to configure default registry mirrors:', detail);
    dialog.showErrorBox('Colima Desktop', translate(locale, 'errorDefaultMirrors', { detail }));
  }
}

async function initializeExistingMirrors(): Promise<void> {
  let names: string[] = [];
  try {
    names = (await colima.snapshot()).instances.map((instance) => instance.name);
  } catch (error) {
    if (!(error instanceof ColimaError && error.key === 'errorMissing')) {
      console.error('Unable to list Colima instances for mirror initialization:', error);
    }
  }
  await initializeListedMirrors(names);
}

const quitHandler = createQuitHandler({
  enabled: () => desktopPreferences.getStopOnQuit(),
  busy: () => actionInProgress,
  busyError: () => new ColimaError('errorBusy'),
  setBusy: (value) => {
    actionInProgress = value;
    colimaOperation = value ? { action: 'quit', detail: '' } : null;
    broadcastColimaOperation();
    if (value && app.isReady()) showOrCreateWindow(BrowserWindow, createWindow);
    updateTray();
  },
  stopAll: () => colima.stopAll((profile, detail) => {
    colimaOperation = { action: 'quit', profile, detail };
    broadcastColimaOperation();
  }),
  showError: (error) => {
    console.error('Unable to stop Colima instances on quit:', error);
    const detail = error instanceof ColimaError
      ? translate(locale, error.key, error.parameters) : errorDetail(error);
    dialog.showErrorBox('Colima Desktop', translate(locale, 'errorStopOnQuit', { detail }));
  },
  quit: () => app.quit()
});

function openWindow(section?: 'settings' | 'about'): void {
  showOrCreateWindow(BrowserWindow, createWindow);
  if (!section) return;
  const window = BrowserWindow.getAllWindows()[0];
  if (!window) return;
  const send = () => {
    if (!window.isDestroyed()) window.webContents.send(`app:open-${section}`);
  };
  if (window.webContents.isLoadingMainFrame()) window.webContents.once('did-finish-load', send);
  else send();
}

function updateTray(): void {
  if (!tray) return;
  tray.setToolTip('Colima Desktop');
  tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate(locale, trayState, actionInProgress, {
    open: () => openWindow(),
    settings: () => openWindow('settings'),
    about: () => openWindow('about'),
    perform: (action) => { void performTrayAction(action); },
    quit: () => app.quit()
  })));
}

async function refreshTray(): Promise<void> {
  const request = ++trayRequest;
  try {
    await mirrorsReady;
    const snapshot = await colima.snapshot();
    await initializeListedMirrors(snapshot.instances.map((instance) => instance.name));
    if (request === trayRequest) trayState = { kind: 'ready', snapshot };
  } catch (error) {
    if (request === trayRequest) {
      console.error('Unable to refresh tray status:', error);
      trayState = { kind: 'unavailable' };
    }
  }
  if (request === trayRequest) updateTray();
}

async function performColima(action: unknown, profile: unknown, runtime?: unknown): Promise<void> {
  if (actionInProgress) throw new ColimaError('errorBusy');
  const validated = validateColimaOperation(action, profile, runtime);
  if (validated.runtime === 'incus' && !incusCreationEnabled) throw new ColimaError('incusCreationUnavailable');
  actionInProgress = true;
  colimaOperation = { ...validated, detail: '' };
  broadcastColimaOperation();
  ++trayRequest;
  updateTray();
  try {
    await mirrorsReady;
    const progress = (detail: string) => {
      colimaOperation = { ...validated, detail };
      broadcastColimaOperation();
    };
    if (validated.action === 'create') {
      const component = await colima.component();
      if (component.status === 'error') throw new ColimaError(component.error.key, component.error.parameters);
      try {
        await installer.prepareInstance(validated.profile, validated.runtime, component.status === 'missing', (install) => {
          colimaOperation = { ...validated, detail: install.detail ?? '', install };
          broadcastColimaOperation();
        });
      } catch (error) {
        throw new ColimaError('errorPrepareRuntime', { runtime: validated.runtime, detail: errorDetail(error) });
      }
      progress('');
    }
    const instance = (await colima.snapshot()).instances.find((item) => item.name === validated.profile);
    const useIncus = validated.runtime === 'incus' || baseColimaRuntime(instance?.runtime) === 'incus';
    if (validated.action === 'create' && instance) throw new ColimaError('errorProfileExists');
    if (validated.action === 'start' && !instance) {
      if (!usableProfileName(validated.profile)) throw new ColimaError('errorInvalidProfile');
      if (await inheritsIncusRuntime(validated.profile)) {
        throw new ColimaError('errorIncus', { detail: 'This profile defaults to Incus. Create it explicitly or start it in a terminal.' });
      }
    }
    if (useIncus && (validated.action === 'create' || validated.action === 'start')) {
      if (!usableProfileName(validated.profile)) throw new ColimaError('errorInvalidProfile');
      try {
        await checkIncusStart(validated.profile, validated.action === 'create');
      } catch (error) {
        throw new ColimaError('errorIncus', { detail: errorDetail(error) });
      }
    }
    if (validated.action === 'delete') {
      if (!instance) throw new ColimaError('errorProfileMissing');
      if (instance.status !== 'Stopped' && instance.status !== 'Broken') {
        throw new ColimaError('errorProfileMustStop');
      }
    }
    let mirrors: readonly string[] = [];
    let configureAfterStart = false;
    if (!useIncus && (validated.action === 'start' || validated.runtime === 'docker')) {
      if (!usableProfileName(validated.profile)) throw new ColimaError('errorInvalidProfile');
      try {
        const status = await initializeProfileMirrors(validated.profile);
        if (status === 'missing' && await newProfileUsesDefaultMirrors({ runtime: validated.runtime })) {
          if (await colima.supportsRegistryMirrors()) mirrors = defaultRegistryMirrors;
          else configureAfterStart = true;
        }
      } catch (error) {
        if (error instanceof ColimaError) throw error;
        throw new ColimaError('errorDefaultMirrors', { detail: errorDetail(error) });
      }
    }
    await colima.perform(validated.action, validated.profile, { progress, mirrors, runtime: validated.runtime, incus: useIncus });
    if (useIncus && (validated.action === 'create' || validated.action === 'start')) {
      try {
        const directory = await configDirectory(os.homedir(), process.env, process.platform);
        await createIncusService(path.join(directory, validated.profile, 'incus.sock')).server();
      } catch (error) {
        throw new ColimaError('errorIncus', { detail: errorDetail(error) });
      }
    }
    if (validated.action === 'delete') await containerdBuilds.clear(validated.profile);
    if (configureAfterStart) {
      try {
        const status = await initializeProfileMirrors(validated.profile);
        if (status === 'missing') throw new Error('Colima did not save the instance configuration');
        if (status === 'configured') {
          await colima.perform('stop', validated.profile, { progress });
          await colima.perform('start', validated.profile, { progress });
        }
      } catch (error) {
        const detail = error instanceof ColimaError ? translate(locale, error.key, error.parameters) : errorDetail(error);
        throw new ColimaError('errorDefaultMirrorsAfterStart', { detail });
      }
    }
  } finally {
    actionInProgress = false;
    colimaOperation = null;
    broadcastColimaOperation();
    trayState = { kind: 'loading' };
    updateTray();
    void refreshTray();
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('colima:changed');
  }
}

function broadcastColimaOperation(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('colima:operation', colimaOperation);
  }
}

async function performTrayAction(action: ColimaAction): Promise<void> {
  const result = await respond(() => performColima(action, 'default'));
  if (result.error) {
    dialog.showErrorBox('Colima Desktop', translate(locale, result.error.key, result.error.parameters));
  }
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
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 18, y: 19 } } : {}),
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#2464df', symbolColor: '#ffffff', height: 58 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  window.on('close', (event) => {
    if (quitHandler.isStopping()) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  const owner = window.webContents.id;
  const closeSessions = () => {
    terminals.closeOwner(owner);
    containerLogs.closeOwner(owner);
    hubLogin.cancel(owner);
    buildFiles.delete(owner);
    buildControllers.get(owner)?.abort();
  };
  window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) closeSessions();
  });
  window.webContents.on('render-process-gone', closeSessions);
  window.webContents.once('destroyed', closeSessions);
  if (developmentRenderer) {
    void window.loadURL(rendererUrl);
  } else {
    void window.loadFile(rendererFile);
  }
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

function terminalRequest(event: IpcMainInvokeEvent, operation: (owner: number) => void | Promise<void>): Promise<ColimaResult<void>> {
  return respond(async () => {
    try {
      const frame = event.senderFrame;
      if (!frame || frame !== event.sender.mainFrame || frame.url !== rendererUrl) {
        throw new Error('Invalid terminal IPC sender');
      }
      await operation(event.sender.id);
    } catch (error) {
      throw new ColimaError('errorTerminal', { detail: errorDetail(error) });
    }
  });
}

function validateHubSender(event: IpcMainInvokeEvent): void {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || frame.url !== rendererUrl) throw new Error('Invalid Docker Hub IPC sender');
}

function buildOwner(event: IpcMainInvokeEvent): number {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || frame.url !== rendererUrl) throw new Error('Invalid build IPC sender');
  return event.sender.id;
}

function logRequest<T>(event: IpcMainInvokeEvent, operation: (owner: number) => T | Promise<T>): Promise<ColimaResult<T>> {
  return respond(async () => {
    try {
      const frame = event.senderFrame;
      if (!frame || frame !== event.sender.mainFrame || frame.url !== rendererUrl) {
        throw new Error('Invalid log IPC sender');
      }
      return await operation(event.sender.id);
    } catch (error) {
      throw new ColimaError('errorContainerLogs', { detail: errorDetail(error) });
    }
  });
}

function setMenu(value: unknown): void {
  locale = resolveLocale(value);
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(locale, { about: () => openWindow('about') })));
  updateTray();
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
  ipcMain.handle('terminal:start', (event, id: unknown, target: unknown, size: unknown) =>
    terminalRequest(event, async (owner) => {
      let command: Awaited<ReturnType<typeof colima.nerdctlCommand>> | undefined;
      if (target && typeof target === 'object' && 'kind' in target && target.kind === 'container') {
        const profile = activeProfile;
        if (!('profile' in target) || target.profile !== profile || !('containerId' in target)) throw new Error('Invalid container terminal target or selected instance changed');
        if (activeRuntime === 'containerd' || activeRuntime === 'incus') {
          const frame = event.senderFrame;
          const runtime = activeRuntime;
          if (runtime === 'incus') {
            const socket = activeIncusSocket;
            await incus().checkShell(target.containerId);
            command = await incusShellCommand(socket, path.join(incusClientDirectory, 'shell', profile), target.containerId);
          } else command = await colima.nerdctlCommand(profile, containerdShellArgs(target.containerId));
          if (event.sender.isDestroyed() || !frame || frame !== event.senderFrame || frame !== event.sender.mainFrame || frame.url !== rendererUrl) {
            throw new Error('The terminal window changed');
          }
          if (activeProfile !== profile || activeRuntime !== runtime) throw new Error('The selected instance changed');
        } else requireDocker();
      }
      terminals.start(owner, id, target, size, (message) => {
        if (!event.sender.isDestroyed()) event.sender.send('terminal:event', message);
      }, command);
    })
  );
  ipcMain.handle('terminal:write', (event, id: unknown, data: unknown) =>
    terminalRequest(event, (owner) => terminals.write(owner, id, data))
  );
  ipcMain.handle('terminal:resize', (event, id: unknown, size: unknown) =>
    terminalRequest(event, (owner) => terminals.resize(owner, id, size))
  );
  ipcMain.handle('terminal:resume', (event, id: unknown) =>
    terminalRequest(event, (owner) => terminals.resume(owner, id))
  );
  ipcMain.handle('terminal:close', (event, id: unknown) =>
    terminalRequest(event, (owner) => terminals.close(owner, id))
  );
  ipcMain.handle('logs:start', (event, id: unknown, target: unknown) =>
    logRequest(event, (owner) => {
      const source = activeRuntime === 'containerd' ? containerdLogSource(colima, activeProfile, target) : undefined;
      if (!source) requireDocker();
      return containerLogs.start(owner, id, target, (message) => {
        if (!event.sender.isDestroyed()) event.sender.send('logs:event', message);
      }, source);
    })
  );
  ipcMain.handle('logs:resume', (event, id: unknown) =>
    logRequest(event, (owner) => containerLogs.resume(owner, id))
  );
  ipcMain.handle('logs:previous', (event, id: unknown, cursor: unknown) =>
    logRequest(event, (owner) => containerLogs.previous(owner, id, cursor))
  );
  ipcMain.handle('logs:close', (event, id: unknown) =>
    logRequest(event, (owner) => containerLogs.close(owner, id))
  );
  ipcMain.handle('colima:snapshot', () => respond(async () => {
    await mirrorsReady;
    const profile = activeProfile;
    const snapshot = await colima.snapshot();
    const defaultInstance = snapshot.instances.find((item) => item.name === 'default');
    defaultRuntime = defaultInstance ? managementRuntime(defaultInstance.runtime) : null;
    if (profile === activeProfile) {
      const instance = snapshot.instances.find((item) => item.name === profile);
      activeRuntime = instance ? managementRuntime(instance.runtime) : null;
    }
    await initializeListedMirrors(snapshot.instances.map((instance) => instance.name));
    return snapshot;
  }));
  ipcMain.handle('colima:components', () => respond(async () => ({ ...await colima.components(), incusCreationEnabled })));
  function incusRequest<T>(run: (service: ReturnType<typeof createIncusService>) => Promise<T>, mutating = false): Promise<ColimaResult<T>> {
    return respond(async () => {
      if (mutating && actionInProgress) throw new ColimaError('errorBusy');
      if (mutating) actionInProgress = true;
      try {
        return await run(incus());
      } catch (error) {
        if (error instanceof ColimaError) throw error;
        throw new ColimaError('errorIncus', { detail: errorDetail(error) });
      } finally {
        if (mutating) actionInProgress = false;
      }
    });
  }
  ipcMain.handle('incus:version', (_event, profile: unknown) => incusRequest(async (service) => {
    if (profile !== activeProfile) throw new ColimaError('errorRuntimeUnsupported');
    return (await service.server()).version;
  }));
  ipcMain.handle('incus:images', () => incusRequest((service) => service.listImages()));
  ipcMain.handle('incus:import-image', (_event, kind: unknown, reference: unknown) =>
    incusRequest((service) => service.importImage(kind, reference), true));
  ipcMain.handle('incus:create-container', (_event, id: unknown, name: unknown, start: unknown) =>
    incusRequest((service) => service.createContainer(id, name, start), true));
  ipcMain.handle('incus:remove-image', (_event, id: unknown) => incusRequest((service) => service.removeImage(id), true));
  ipcMain.handle('colima:containerd-version', (_event, profile: unknown) => respond(async () => {
    if (profile !== activeProfile || activeRuntime !== 'containerd') throw new ColimaError('errorRuntimeUnsupported');
    try {
      return await colima.containerdVersion(profile);
    } catch (error) {
      const detail = error instanceof ColimaError ? translate(locale, error.key, error.parameters) : errorDetail(error);
      throw new ColimaError('errorContainerdVersion', { detail });
    }
  }));
  ipcMain.handle('colima:operation', () => colimaOperation);
  ipcMain.handle('colima:perform', (_event, action: unknown, profile: unknown, runtime: unknown) =>
    respond(() => performColima(action, profile, runtime)));
  ipcMain.handle('colima:select-profile', (_event, profile: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    if (!usableProfileName(profile)) throw new ColimaError('errorInvalidProfile');
    actionInProgress = true;
    updateTray();
    try {
      await mirrorsReady;
      const instance = profile === 'default' ? undefined : (await colima.snapshot()).instances.find((item) => item.name === profile);
      if (profile !== 'default' && !instance) throw new ColimaError('errorProfileMissing');
      const directory = await configDirectory(os.homedir(), process.env, process.platform);
      const socketPath = path.join(directory, profile, 'docker.sock');
      const nextDocker = createDockerService(socketPath);
      const nextVolumes = createVolumeService(socketPath);
      const nextSettings = createSettingsService({ profile });
      try {
        await initializeProfileMirrors(profile);
      } catch (error) {
        throw new ColimaError('errorDefaultMirrors', { detail: errorDetail(error) });
      }
      activeProfile = profile;
      activeRuntime = instance ? managementRuntime(instance.runtime) : defaultRuntime;
      activeSocket = socketPath;
      activeIncusSocket = path.join(directory, profile, 'incus.sock');
      docker = nextDocker;
      volumes = nextVolumes;
      settings = nextSettings;
      return { profile, socketPath };
    } finally {
      actionInProgress = false;
      updateTray();
    }
  }));
  ipcMain.handle('colima:install', (event) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    updateTray();
    try {
      return await installer.install((progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('colima:install-progress', progress);
      });
    } catch (error) {
      throw new ColimaError('errorInstallColima', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
      updateTray();
      void refreshTray();
    }
  }));
  ipcMain.handle('docker:list-containers', () => respond(async () => {
    try {
      return activeRuntime === 'incus' ? await incus().listContainers() : await resources().listContainers();
    } catch (error) {
      throw new ColimaError('errorDocker', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('docker:metrics', () => respond(async () => {
    try {
      return await resources().metrics();
    } catch (error) {
      throw new ColimaError('errorDockerMetrics', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('docker:image', (_event, id: unknown) => respond(async () => {
    try {
      return await resources().image(id);
    } catch (error) {
      throw new ColimaError('errorDockerImage', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('docker:container-properties', (_event, id: unknown) => respond(async () => {
    try {
      return activeRuntime === 'incus' ? await incus().containerProperties(id) : await resources().containerProperties(id);
    } catch (error) {
      throw new ColimaError('errorContainerProperties', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('docker:update-container-resources', (_event, id: unknown, expected: unknown, changes: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      return await resources().updateContainerResources(id, expected, changes);
    } catch (error) {
      throw new ColimaError('errorContainerResources', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('docker:list-images', () => respond(async () => {
    try {
      return await resources().listImages();
    } catch (error) {
      throw new ColimaError('errorDockerImages', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('docker:inspect-image', (_event, id: unknown) => respond(async () => {
    try {
      return await resources().inspectImage(id);
    } catch (error) {
      throw new ColimaError('errorDockerImage', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('docker:image-history', (_event, id: unknown) => respond(async () => {
    try {
      return await resources().imageHistory(id);
    } catch (error) {
      throw new ColimaError('errorDockerImageHistory', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('docker:search-hub-images', (_event, query: unknown) => respond(async () => {
    try {
      return activeRuntime === 'containerd' ? await hub.searchImages(query) : await requireDocker().searchHub(query);
    } catch (error) {
      if (error instanceof ContainerCreationError) throw new ColimaError(error.key);
      throw new ColimaError('errorHubSearch', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('hub:list-tags', (_event, repository: unknown, page: unknown) => respond(async () => {
    try {
      return await hub.listTags(repository, page);
    } catch (error) {
      throw new ColimaError('errorHubTags', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('hub:account', (event) => respond(async () => {
    validateHubSender(event);
    return hub.account();
  }));
  ipcMain.handle('hub:login-start', (event) => respond(async () => {
    try {
      validateHubSender(event);
      await hubLogin.start(event.sender.id, (result) => {
        if (event.sender.isDestroyed()) return;
        if (result.type === 'error') {
          event.sender.send('hub:login-event', { type: 'error', error: { key: 'errorHubLogin', parameters: { detail: result.detail } } });
        } else {
          event.sender.send('hub:login-event', result);
          if (result.type === 'complete') {
            const window = BrowserWindow.fromWebContents(event.sender);
            if (window) { window.show(); window.focus(); }
          }
        }
      });
    } catch (error) {
      throw new ColimaError('errorHubLogin', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('hub:login-cancel', (event) => respond(async () => {
    validateHubSender(event);
    hubLogin.cancel(event.sender.id);
  }));
  ipcMain.handle('hub:login-token', (event, username: unknown, token: unknown) => respond(async () => {
    try {
      validateHubSender(event);
      hubLogin.cancel(event.sender.id);
      return await hub.login(username, token);
    } catch (error) {
      throw new ColimaError('errorHubLogin', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('hub:logout', (event) => respond(async () => {
    validateHubSender(event);
    hub.logout();
  }));
  ipcMain.handle('hub:repositories', (event, query: unknown, page: unknown) => respond(async () => {
    try {
      validateHubSender(event);
      return await hub.listRepositories(query, page);
    } catch (error) {
      throw new ColimaError('errorHubRepositories', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('hub:my-tags', (event, repository: unknown, page: unknown) => respond(async () => {
    try {
      validateHubSender(event);
      return await hub.listMyTags(repository, page);
    } catch (error) {
      throw new ColimaError('errorHubTags', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('hub:pull', (event, repository: unknown, tag: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    let secret = '';
    try {
      validateHubSender(event);
      const credentials = hub.credentials(repository);
      secret = credentials.password;
      actionInProgress = true;
      await resources().pullHubImage(repository, tag, credentials, (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('hub:pull-progress', progress);
      });
    } catch (error) {
      const detail = errorDetail(error);
      throw new ColimaError('errorHubPull', { detail: secret ? detail.replaceAll(secret, '[redacted]') : detail });
    } finally {
      if (secret) actionInProgress = false;
    }
  }));
  ipcMain.handle('docker:pull-image', (event, repository: unknown, tag: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      await resources().pullPublicHubImage(repository, tag, (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('docker:pull-image-progress', progress);
      });
    } catch (error) {
      if (error instanceof ContainerCreationError) throw new ColimaError(error.key);
      throw new ColimaError('errorHubPull', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('docker:validate-container-ports', (_event, ports: unknown) => respond(async () => {
    try {
      validatePortBindings(ports);
    } catch (error) {
      if (error instanceof ContainerCreationError) throw new ColimaError(error.key);
      throw error;
    }
  }));
  ipcMain.handle('docker:create-container', (event, options: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      return await resources().createContainer(options, (stage, detail) => {
        if (!event.sender.isDestroyed()) event.sender.send('docker:create-progress', stage, detail);
      });
    } catch (error) {
      if (error instanceof ContainerCreationError) throw new ColimaError(error.key);
      if (error instanceof ContainerStartError) throw new ColimaError('errorContainerStart', { id: error.id, detail: error.detail });
      throw new ColimaError('errorCreateContainer', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('docker:run-image', (_event, id: unknown, name: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      await resources().runImage(id, name);
    } catch (error) {
      throw new ColimaError('errorDockerImageAction', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('docker:tag-image', (_event, id: unknown, reference: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      await resources().tagImage(id, reference);
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      throw new ColimaError('errorDockerImageAction', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('docker:push-image', (event, target: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    const credentials = hub.pushCredentials();
    const redact = (text: string) => credentials ? text.replaceAll(credentials.password, '[redacted]') : text;
    try {
      validateHubSender(event);
      const progress = (progress: ImageTransferProgress) => {
        if (!event.sender.isDestroyed()) event.sender.send('docker:push-image-progress', {
          ...progress, status: redact(progress.status), layer: progress.layer ? redact(progress.layer) : undefined
        });
      };
      await resources().pushImage(target, credentials, progress);
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      throw new ColimaError('errorDockerImagePush', { detail: redact(errorDetail(error)) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('docker:remove-image', (_event, target: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      await resources().removeImage(target);
    } catch (error) {
      throw new ColimaError('errorDockerImageAction', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('docker:list-volumes', () => respond(async () => {
    try {
      requireDocker();
      return await volumes.list();
    } catch (error) {
      throw new ColimaError('errorDockerVolumes', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('docker:volume-sizes', () => respond(async () => {
    try {
      requireDocker();
      return await volumes.sizes();
    } catch (error) {
      throw new ColimaError('errorVolumeSizes', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('docker:clone-volume', (_event, source: unknown, destination: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      requireDocker();
      await volumes.clone(source, destination);
    } catch (error) {
      throw new ColimaError('errorVolumeAction', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('docker:remove-volume', (_event, name: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      requireDocker();
      await volumes.remove(name);
    } catch (error) {
      throw new ColimaError('errorVolumeAction', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('docker:perform', (_event, action: unknown, id: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      if (activeRuntime === 'incus') await incus().perform(action, id);
      else await resources().perform(action, id);
    } catch (error) {
      throw new ColimaError('errorDockerAction', { name: typeof id === 'string' ? id : '?', detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('builds:list', () => respond(async () => {
    try {
      if (activeRuntime === 'containerd') return await containerdBuilds.list(activeProfile);
      return await builds.list(activeSocket, desktopPreferences.getBuildBuilder(activeProfile), requireDocker().listBuildImages);
    } catch (error) {
      throw new ColimaError('errorBuildHistory', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('builds:check-engine', () => respond(async () => {
    try {
      if (activeRuntime === 'containerd') await containerdBuilds.check(activeProfile);
      else await requireDocker().ping();
    } catch (error) {
      throw new ColimaError('errorBuildEngine', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('builds:list-builders', () => respond(async () => {
    try {
      requireDocker();
      return await builds.listBuilders(activeSocket, desktopPreferences.getBuildBuilder(activeProfile));
    } catch (error) {
      throw new ColimaError('errorBuildHistory', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('colima:get-settings', () => respond(async () => {
    try {
      await mirrorsReady;
      await initializeProfileMirrors(activeProfile);
      return await settings.load();
    } catch (error) {
      throw new ColimaError('errorSettings', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('colima:save-settings', (_event, revision: unknown, changes: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      let minimumDisk = 0;
      if (changes && typeof changes === 'object' && 'disk' in changes) {
        const instance = (await colima.snapshot()).instances.find((item) => item.name === activeProfile);
        if (instance) {
          if (typeof instance.disk !== 'number' || !Number.isFinite(instance.disk) || instance.disk <= 0) {
            throw new Error('Unable to determine the existing disk size');
          }
          minimumDisk = Math.ceil(instance.disk / 1024 ** 3);
        }
      }
      return await settings.save(revision, changes, minimumDisk);
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      throw new ColimaError('errorSettings', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('builds:remove', (_event, builder: unknown, ids: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    actionInProgress = true;
    try {
      if (activeRuntime === 'containerd') await containerdBuilds.remove(activeProfile, builder, ids);
      else {
        requireDocker();
        await builds.remove(activeSocket, desktopPreferences.getBuildBuilder(activeProfile), builder, ids);
      }
    } catch (error) {
      if (error instanceof BuildTargetError) throw new ColimaError('errorBuildTarget');
      throw new ColimaError('errorBuildAction', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('builds:choose-dockerfile', (event) => respond(async () => {
    try {
      buildOwner(event);
      const profile = activeProfile;
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window) throw new Error('Build window is unavailable');
      const result = await dialog.showOpenDialog(window, {
        title: translate(locale, 'chooseDockerfile'),
        properties: ['openFile']
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const source = await dockerfileSource(result.filePaths[0]);
      buildFiles.set(buildOwner(event), { profile, file: source.dockerfile });
      return source;
    } catch (error) {
      throw new ColimaError('errorBuildFile', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle('builds:run-dockerfile', (event, mode: unknown, options: unknown) => respond<BuildOutcome>(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    const owner = buildOwner(event);
    const source = buildFiles.get(owner);
    if (!source || source.profile !== activeProfile || (mode !== 'check' && mode !== 'build')) throw new ColimaError('buildFileRequired');
    const controller = new AbortController();
    buildControllers.set(owner, controller);
    actionInProgress = true;
    try {
      const output = (text: string) => {
        if (!controller.signal.aborted && !event.sender.isDestroyed()) event.sender.send('builds:output', text);
      };
      if (activeRuntime === 'containerd') {
        if (mode !== 'build') throw new ColimaError('errorRuntimeUnsupported');
        await containerdBuilds.run(activeProfile, source.file, options, controller.signal, output);
      } else {
        requireDocker();
        await builds.runDockerfile(mode, source.file, options, activeSocket, desktopPreferences.getBuildBuilder(activeProfile), controller.signal, output);
      }
      return 'completed';
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      if (controller.signal.aborted) return 'canceled';
      if (error instanceof BuildTargetError) throw new ColimaError('errorBuildTarget');
      throw new ColimaError(mode === 'check' ? 'errorBuildCheck' : 'errorBuildRun', { detail: errorDetail(error) });
    } finally {
      buildControllers.delete(owner);
      actionInProgress = false;
    }
  }));
  ipcMain.handle('builds:cancel-dockerfile', (event) => respond(async () => {
    buildControllers.get(buildOwner(event))?.abort();
  }));
  ipcMain.handle('builds:set-builder', (event, name: unknown) => respond(async () => {
    if (actionInProgress) throw new ColimaError('errorBusy');
    buildOwner(event);
    actionInProgress = true;
    try {
      requireDocker();
      const preferred = await builds.validatePreference(activeSocket, name);
      desktopPreferences.setBuildBuilder(activeProfile, preferred);
    } catch (error) {
      if (error instanceof BuildTargetError) throw new ColimaError('errorBuildTarget');
      throw new ColimaError('errorBuildAction', { detail: errorDetail(error) });
    } finally {
      actionInProgress = false;
    }
  }));
  ipcMain.handle('app:open-install-guide', () => shell.openExternal(installUrl));
  ipcMain.handle('app:open-project-repository', () => shell.openExternal(projectRepositoryUrl));
  ipcMain.handle('app:open-colima-guide', (_event, guide: unknown) => {
    if (guide !== 'profiles' && guide !== 'configuration' && guide !== 'runtimes' && guide !== 'faq') {
      throw new Error('Unsupported Colima guide');
    }
    return shell.openExternal(colimaGuideUrls[guide]);
  });
  ipcMain.handle('app:open-docker-engine-docs', () => shell.openExternal(dockerEngineDocsUrl));
  ipcMain.handle('app:set-locale', (_event, locale: unknown) => setMenu(locale));
  ipcMain.handle('app:get-login-at-startup', () => respond(async () =>
    process.platform === 'darwin' && app.isPackaged ? app.getLoginItemSettings().openAtLogin : null
  ));
  ipcMain.handle('app:set-login-at-startup', (_event, enabled: unknown) => respond(async () => {
    if (process.platform !== 'darwin' || !app.isPackaged || typeof enabled !== 'boolean') {
      throw new Error('Login startup is unavailable');
    }
    app.setLoginItemSettings({ openAtLogin: enabled });
    const actual = app.getLoginItemSettings().openAtLogin;
    if (actual !== enabled) throw new Error('The system did not apply the login startup setting');
    return actual;
  }));
  ipcMain.handle('app:get-stop-on-quit', () => respond(async () => desktopPreferences.getStopOnQuit()));
  ipcMain.handle('app:set-stop-on-quit', (_event, enabled: unknown) => respond(async () => {
    if (quitHandler.isStopping()) throw new ColimaError('errorBusy');
    return desktopPreferences.setStopOnQuit(enabled);
  }));
  ipcMain.handle('app:set-theme', (_event, theme: unknown) => {
    if (theme !== 'system' && theme !== 'light' && theme !== 'dark') throw new Error('Invalid theme');
    nativeTheme.themeSource = theme;
  });

  app.on('second-instance', () => {
    if (app.isReady()) showOrCreateWindow(BrowserWindow, createWindow);
  });

  app.whenReady().then(() => {
    setMenu(app.getLocale());
    mirrorsReady = initializeExistingMirrors();
    try {
      const image = nativeImage.createFromPath(trayIconPath).resize({ width: 22, height: 22 });
      if (image.isEmpty()) throw new Error(`Unable to load tray icon: ${trayIconPath}`);
      if (process.platform === 'darwin') image.setTemplateImage(true);
      tray = new Tray(image);
      updateTray();
      void refreshTray();
      trayTimer = setInterval(() => { if (!actionInProgress) void refreshTray(); }, 30_000);
    } catch (error) {
      console.error('Unable to create tray:', error);
      dialog.showErrorBox('Colima Desktop', translate(locale, 'errorUnexpected', { detail: errorDetail(error) }));
    }
    showOrCreateWindow(BrowserWindow, createWindow);
    app.on('activate', () => showOrCreateWindow(BrowserWindow, createWindow));
  });

  app.on('before-quit', (event) => {
    if (quitHandler.handle(event)) return;
    if (trayTimer) clearInterval(trayTimer);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !tray) app.quit();
  });
}
