// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// The only Node surface the renderer receives. Every method is a named channel
// from ipcChannels; the renderer cannot require Electron or choose a channel.
import { contextBridge, ipcRenderer } from 'electron';
import { ipcChannels } from '../ipcChannels';
import type { BuildBuilderSelection, BuildHistorySnapshot, BuildOutcome, BuildSource, ColimaInstallProgress, ColimaInstallResult, ColimaOperation, ColimaResult, ColimaSettings, ColimaSnapshot, ComponentSnapshot, ContainerConfiguration, ContainerCreateResult, ContainerImage, ContainerLogEvent, ContainerLogPage, ContainerMetrics, ContainerProperties, ContainerResourceUpdateResult, ContainerSummary, DesktopBridge, HubImage, HubLoginEvent, HubRepositoryPage, HubTagPage, ImageHistoryEntry, ImageSummary, ImageTransferProgress, ProfileCreateDefaults, TerminalEvent, VolumeSizeReport, VolumeSnapshot } from '../types';

export type { ColimaAction, ColimaInstallResult, ColimaResult, ColimaSnapshot, ContainerSummary, DesktopBridge } from '../types';

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(detail.replace(/^Error invoking remote method '[^']+': Error: /, ''));
  }
}

function openRequest(channel: typeof ipcChannels.openSettings | typeof ipcChannels.openAbout) {
  let pending = false;
  let listener: (() => void) | null = null;
  ipcRenderer.on(channel, () => {
    if (listener) listener();
    else pending = true;
  });
  return (next: () => void) => {
    listener = next;
    if (pending) {
      pending = false;
      next();
    }
    return () => { if (listener === next) listener = null; };
  };
}

const onOpenSettings = openRequest(ipcChannels.openSettings);
const onOpenAbout = openRequest(ipcChannels.openAbout);

const desktop: DesktopBridge = {
  platform: process.platform,
  snapshot: () => invoke<ColimaResult<ColimaSnapshot>>(ipcChannels.colimaSnapshot),
  components: () => invoke<ColimaResult<ComponentSnapshot>>(ipcChannels.colimaComponents),
  containerdVersion: (profile) => invoke<ColimaResult<string>>(ipcChannels.colimaContainerdVersion, profile),
  perform: (...args) => invoke<ColimaResult<void>>(ipcChannels.colimaPerform, ...args),
  createProfileDefaults: () => invoke<ColimaResult<ProfileCreateDefaults>>(ipcChannels.colimaCreateDefaults),
  selectProfile: (profile) => invoke<ColimaResult<{ profile: string; socketPath: string }>>(ipcChannels.colimaSelectProfile, profile),
  colimaOperation: () => invoke<ColimaOperation | null>(ipcChannels.colimaOperation),
  onColimaOperation: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, operation: ColimaOperation | null) => listener(operation);
    ipcRenderer.on(ipcChannels.colimaOperation, handler);
    return () => ipcRenderer.removeListener(ipcChannels.colimaOperation, handler);
  },
  installColima: () => invoke<ColimaResult<ColimaInstallResult>>(ipcChannels.colimaInstall),
  onColimaInstallProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ColimaInstallProgress) => listener(progress);
    ipcRenderer.on(ipcChannels.colimaInstallProgress, handler);
    return () => ipcRenderer.removeListener(ipcChannels.colimaInstallProgress, handler);
  },
  listContainers: () => invoke<ColimaResult<ContainerSummary[]>>(ipcChannels.listContainers),
  containerMetrics: () => invoke<ColimaResult<ContainerMetrics>>(ipcChannels.containerMetrics),
  containerImage: (id) => invoke<ColimaResult<ContainerImage>>(ipcChannels.containerImage, id),
  containerProperties: (id) => invoke<ColimaResult<ContainerProperties>>(ipcChannels.containerProperties, id),
  containerConfiguration: (id) => invoke<ColimaResult<ContainerConfiguration>>(ipcChannels.containerConfiguration, id),
  reconfigureContainer: (id, configuration) => invoke<ColimaResult<void>>(ipcChannels.reconfigureContainer, id, configuration),
  updateContainerResources: (id, expected, changes) => invoke<ColimaResult<ContainerResourceUpdateResult>>(ipcChannels.updateContainerResources, id, expected, changes),
  performContainer: (action, id) => invoke<ColimaResult<void>>(ipcChannels.performContainer, action, id),
  validateContainerPorts: (ports) => invoke<ColimaResult<void>>(ipcChannels.validateContainerPorts, ports),
  searchHubImages: (query) => invoke<ColimaResult<HubImage[]>>(ipcChannels.searchHubImages, query),
  listHubTags: (repository, page) => invoke<ColimaResult<HubTagPage>>(ipcChannels.hubListTags, repository, page),
  hubAccount: () => invoke<ColimaResult<string | null>>(ipcChannels.hubAccount),
  startHubLogin: () => invoke<ColimaResult<void>>(ipcChannels.hubLoginStart),
  loginHubWithToken: (username, token) => invoke<ColimaResult<string>>(ipcChannels.hubLoginToken, username, token),
  cancelHubLogin: () => invoke<ColimaResult<void>>(ipcChannels.hubLoginCancel),
  onHubLoginEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, event: HubLoginEvent) => listener(event);
    ipcRenderer.on(ipcChannels.hubLoginEvent, handler);
    return () => ipcRenderer.removeListener(ipcChannels.hubLoginEvent, handler);
  },
  hubLogout: () => invoke<ColimaResult<void>>(ipcChannels.hubLogout),
  listMyHubRepositories: (query, page) => invoke<ColimaResult<HubRepositoryPage>>(ipcChannels.hubRepositories, query, page),
  listMyHubTags: (repository, page) => invoke<ColimaResult<HubTagPage>>(ipcChannels.hubMyTags, repository, page),
  pullMyHubImage: (repository, tag) => invoke<ColimaResult<void>>(ipcChannels.hubPull, repository, tag),
  onHubPullProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ImageTransferProgress) => listener(progress);
    ipcRenderer.on(ipcChannels.hubPullProgress, handler);
    return () => ipcRenderer.removeListener(ipcChannels.hubPullProgress, handler);
  },
  pullPublicHubImage: (repository, tag) => invoke<ColimaResult<void>>(ipcChannels.pullImage, repository, tag),
  onPublicHubPullProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ImageTransferProgress) => listener(progress);
    ipcRenderer.on(ipcChannels.pullImageProgress, handler);
    return () => ipcRenderer.removeListener(ipcChannels.pullImageProgress, handler);
  },
  createContainer: (options) => invoke<ColimaResult<ContainerCreateResult>>(ipcChannels.createContainer, options),
  onContainerCreateProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, stage: unknown, detail?: ImageTransferProgress) => {
      if (stage === 'pulling' || stage === 'creating' || stage === 'starting') listener(stage, detail);
    };
    ipcRenderer.on(ipcChannels.createProgress, handler);
    return () => ipcRenderer.removeListener(ipcChannels.createProgress, handler);
  },
  listImages: () => invoke<ColimaResult<ImageSummary[]>>(ipcChannels.listImages),
  inspectImage: (id) => invoke<ColimaResult<ContainerImage>>(ipcChannels.inspectImage, id),
  imageHistory: (id) => invoke<ColimaResult<ImageHistoryEntry[]>>(ipcChannels.imageHistory, id),
  runImage: (id, name) => invoke<ColimaResult<void>>(ipcChannels.runImage, id, name),
  tagImage: (id, reference) => invoke<ColimaResult<void>>(ipcChannels.tagImage, id, reference),
  pushImage: (target) => invoke<ColimaResult<void>>(ipcChannels.pushImage, target),
  onImagePushProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ImageTransferProgress) => listener(progress);
    ipcRenderer.on(ipcChannels.pushImageProgress, handler);
    return () => ipcRenderer.removeListener(ipcChannels.pushImageProgress, handler);
  },
  removeImage: (target) => invoke<ColimaResult<void>>(ipcChannels.removeImage, target),
  listVolumes: () => invoke<ColimaResult<VolumeSnapshot>>(ipcChannels.listVolumes),
  volumeSizes: () => invoke<ColimaResult<VolumeSizeReport>>(ipcChannels.volumeSizes),
  createVolume: (name) => invoke<ColimaResult<void>>(ipcChannels.createVolume, name),
  cloneVolume: (source, destination) => invoke<ColimaResult<void>>(ipcChannels.cloneVolume, source, destination),
  removeVolume: (name) => invoke<ColimaResult<void>>(ipcChannels.removeVolume, name),
  listBuildHistory: () => invoke<ColimaResult<BuildHistorySnapshot>>(ipcChannels.buildsList),
  checkBuildEngine: () => invoke<ColimaResult<void>>(ipcChannels.buildsCheckEngine),
  removeBuilds: (builder, ids) => invoke<ColimaResult<void>>(ipcChannels.buildsRemove, builder, ids),
  chooseDockerfile: () => invoke<ColimaResult<BuildSource | null>>(ipcChannels.chooseDockerfile),
  chooseDirectory: () => invoke<ColimaResult<string | null>>(ipcChannels.chooseDirectory),
  runDockerfile: (mode, options) => invoke<ColimaResult<BuildOutcome>>(ipcChannels.runDockerfile, mode, options),
  cancelDockerfile: () => invoke<ColimaResult<void>>(ipcChannels.cancelDockerfile),
  onBuildOutput: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, text: string) => listener(text);
    ipcRenderer.on(ipcChannels.buildOutput, handler);
    return () => ipcRenderer.removeListener(ipcChannels.buildOutput, handler);
  },
  setBuildBuilder: (name) => invoke<ColimaResult<void>>(ipcChannels.setBuildBuilder, name),
  listBuilders: () => invoke<ColimaResult<BuildBuilderSelection>>(ipcChannels.buildsListBuilders),
  getColimaSettings: () => invoke<ColimaResult<ColimaSettings | null>>(ipcChannels.colimaGetSettings),
  saveColimaSettings: (revision, changes) => invoke<ColimaResult<ColimaSettings>>(ipcChannels.colimaSaveSettings, revision, changes),
  getLoginAtStartup: () => invoke<ColimaResult<boolean | null>>(ipcChannels.getLoginAtStartup),
  setLoginAtStartup: (enabled) => invoke<ColimaResult<boolean>>(ipcChannels.setLoginAtStartup, enabled),
  getStopOnQuit: () => invoke<ColimaResult<boolean>>(ipcChannels.getStopOnQuit),
  setStopOnQuit: (enabled) => invoke<ColimaResult<boolean>>(ipcChannels.setStopOnQuit, enabled),
  setLocale: (locale) => invoke<void>(ipcChannels.setLocale, locale),
  setTheme: (theme) => invoke<void>(ipcChannels.setTheme, theme),
  onOpenSettings,
  onOpenAbout,
  onColimaChanged: (listener) => {
    ipcRenderer.on(ipcChannels.colimaChanged, listener);
    return () => ipcRenderer.removeListener(ipcChannels.colimaChanged, listener);
  },
  openInstallGuide: () => invoke<void>(ipcChannels.openInstallGuide),
  openProjectRepository: () => invoke<void>(ipcChannels.openProjectRepository),
  openUserManual: (language) => invoke<void>(ipcChannels.openUserManual, language),
  openColimaGuide: (guide) => invoke<void>(ipcChannels.openColimaGuide, guide),
  openDockerEngineDocs: () => invoke<void>(ipcChannels.openDockerEngineDocs),
  startTerminal: (id, target, size) => invoke<ColimaResult<void>>(ipcChannels.terminalStart, id, target, size),
  writeTerminal: (id, data) => invoke<ColimaResult<void>>(ipcChannels.terminalWrite, id, data),
  resizeTerminal: (id, size) => invoke<ColimaResult<void>>(ipcChannels.terminalResize, id, size),
  resumeTerminal: (id) => invoke<ColimaResult<void>>(ipcChannels.terminalResume, id),
  closeTerminal: (id) => invoke<ColimaResult<void>>(ipcChannels.terminalClose, id),
  onTerminalEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, message: TerminalEvent) => listener(message);
    ipcRenderer.on(ipcChannels.terminalEvent, handler);
    return () => ipcRenderer.removeListener(ipcChannels.terminalEvent, handler);
  },
  startContainerLogs: (id, containerId) => invoke<ColimaResult<void>>(ipcChannels.logsStart, id, containerId),
  resumeContainerLogs: (id) => invoke<ColimaResult<void>>(ipcChannels.logsResume, id),
  previousContainerLogs: (id, cursor) => invoke<ColimaResult<ContainerLogPage>>(ipcChannels.logsPrevious, id, cursor),
  closeContainerLogs: (id) => invoke<ColimaResult<void>>(ipcChannels.logsClose, id),
  onContainerLogEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, message: ContainerLogEvent) => listener(message);
    ipcRenderer.on(ipcChannels.logsEvent, handler);
    return () => ipcRenderer.removeListener(ipcChannels.logsEvent, handler);
  }
};

contextBridge.exposeInMainWorld('desktop', desktop);
