// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { contextBridge, ipcRenderer } from 'electron';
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

function openRequest(channel: 'app:open-settings' | 'app:open-about') {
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

const onOpenSettings = openRequest('app:open-settings');
const onOpenAbout = openRequest('app:open-about');

const desktop: DesktopBridge = {
  platform: process.platform,
  snapshot: () => invoke<ColimaResult<ColimaSnapshot>>('colima:snapshot'),
  components: () => invoke<ColimaResult<ComponentSnapshot>>('colima:components'),
  containerdVersion: (profile) => invoke<ColimaResult<string>>('colima:containerd-version', profile),
  perform: (...args) => invoke<ColimaResult<void>>('colima:perform', ...args),
  createProfileDefaults: () => invoke<ColimaResult<ProfileCreateDefaults>>('colima:create-defaults'),
  selectProfile: (profile) => invoke<ColimaResult<{ profile: string; socketPath: string }>>('colima:select-profile', profile),
  colimaOperation: () => invoke<ColimaOperation | null>('colima:operation'),
  onColimaOperation: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, operation: ColimaOperation | null) => listener(operation);
    ipcRenderer.on('colima:operation', handler);
    return () => ipcRenderer.removeListener('colima:operation', handler);
  },
  installColima: () => invoke<ColimaResult<ColimaInstallResult>>('colima:install'),
  onColimaInstallProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ColimaInstallProgress) => listener(progress);
    ipcRenderer.on('colima:install-progress', handler);
    return () => ipcRenderer.removeListener('colima:install-progress', handler);
  },
  listContainers: () => invoke<ColimaResult<ContainerSummary[]>>('docker:list-containers'),
  containerMetrics: () => invoke<ColimaResult<ContainerMetrics>>('docker:metrics'),
  containerImage: (id) => invoke<ColimaResult<ContainerImage>>('docker:image', id),
  containerProperties: (id) => invoke<ColimaResult<ContainerProperties>>('docker:container-properties', id),
  containerConfiguration: (id) => invoke<ColimaResult<ContainerConfiguration>>('docker:container-configuration', id),
  reconfigureContainer: (id, configuration) => invoke<ColimaResult<void>>('docker:reconfigure-container', id, configuration),
  updateContainerResources: (id, expected, changes) => invoke<ColimaResult<ContainerResourceUpdateResult>>('docker:update-container-resources', id, expected, changes),
  performContainer: (action, id) => invoke<ColimaResult<void>>('docker:perform', action, id),
  validateContainerPorts: (ports) => invoke<ColimaResult<void>>('docker:validate-container-ports', ports),
  searchHubImages: (query) => invoke<ColimaResult<HubImage[]>>('docker:search-hub-images', query),
  listHubTags: (repository, page) => invoke<ColimaResult<HubTagPage>>('hub:list-tags', repository, page),
  hubAccount: () => invoke<ColimaResult<string | null>>('hub:account'),
  startHubLogin: () => invoke<ColimaResult<void>>('hub:login-start'),
  loginHubWithToken: (username, token) => invoke<ColimaResult<string>>('hub:login-token', username, token),
  cancelHubLogin: () => invoke<ColimaResult<void>>('hub:login-cancel'),
  onHubLoginEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, event: HubLoginEvent) => listener(event);
    ipcRenderer.on('hub:login-event', handler);
    return () => ipcRenderer.removeListener('hub:login-event', handler);
  },
  hubLogout: () => invoke<ColimaResult<void>>('hub:logout'),
  listMyHubRepositories: (query, page) => invoke<ColimaResult<HubRepositoryPage>>('hub:repositories', query, page),
  listMyHubTags: (repository, page) => invoke<ColimaResult<HubTagPage>>('hub:my-tags', repository, page),
  pullMyHubImage: (repository, tag) => invoke<ColimaResult<void>>('hub:pull', repository, tag),
  onHubPullProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ImageTransferProgress) => listener(progress);
    ipcRenderer.on('hub:pull-progress', handler);
    return () => ipcRenderer.removeListener('hub:pull-progress', handler);
  },
  pullPublicHubImage: (repository, tag) => invoke<ColimaResult<void>>('docker:pull-image', repository, tag),
  onPublicHubPullProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ImageTransferProgress) => listener(progress);
    ipcRenderer.on('docker:pull-image-progress', handler);
    return () => ipcRenderer.removeListener('docker:pull-image-progress', handler);
  },
  createContainer: (options) => invoke<ColimaResult<ContainerCreateResult>>('docker:create-container', options),
  onContainerCreateProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, stage: unknown, detail?: ImageTransferProgress) => {
      if (stage === 'pulling' || stage === 'creating' || stage === 'starting') listener(stage, detail);
    };
    ipcRenderer.on('docker:create-progress', handler);
    return () => ipcRenderer.removeListener('docker:create-progress', handler);
  },
  listImages: () => invoke<ColimaResult<ImageSummary[]>>('docker:list-images'),
  inspectImage: (id) => invoke<ColimaResult<ContainerImage>>('docker:inspect-image', id),
  imageHistory: (id) => invoke<ColimaResult<ImageHistoryEntry[]>>('docker:image-history', id),
  runImage: (id, name) => invoke<ColimaResult<void>>('docker:run-image', id, name),
  tagImage: (id, reference) => invoke<ColimaResult<void>>('docker:tag-image', id, reference),
  pushImage: (target) => invoke<ColimaResult<void>>('docker:push-image', target),
  onImagePushProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ImageTransferProgress) => listener(progress);
    ipcRenderer.on('docker:push-image-progress', handler);
    return () => ipcRenderer.removeListener('docker:push-image-progress', handler);
  },
  removeImage: (target) => invoke<ColimaResult<void>>('docker:remove-image', target),
  listVolumes: () => invoke<ColimaResult<VolumeSnapshot>>('docker:list-volumes'),
  volumeSizes: () => invoke<ColimaResult<VolumeSizeReport>>('docker:volume-sizes'),
  createVolume: (name) => invoke<ColimaResult<void>>('docker:create-volume', name),
  cloneVolume: (source, destination) => invoke<ColimaResult<void>>('docker:clone-volume', source, destination),
  removeVolume: (name) => invoke<ColimaResult<void>>('docker:remove-volume', name),
  listBuildHistory: () => invoke<ColimaResult<BuildHistorySnapshot>>('builds:list'),
  checkBuildEngine: () => invoke<ColimaResult<void>>('builds:check-engine'),
  removeBuilds: (builder, ids) => invoke<ColimaResult<void>>('builds:remove', builder, ids),
  chooseDockerfile: () => invoke<ColimaResult<BuildSource | null>>('builds:choose-dockerfile'),
  chooseDirectory: () => invoke<ColimaResult<string | null>>('dialog:choose-directory'),
  runDockerfile: (mode, options) => invoke<ColimaResult<BuildOutcome>>('builds:run-dockerfile', mode, options),
  cancelDockerfile: () => invoke<ColimaResult<void>>('builds:cancel-dockerfile'),
  onBuildOutput: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, text: string) => listener(text);
    ipcRenderer.on('builds:output', handler);
    return () => ipcRenderer.removeListener('builds:output', handler);
  },
  setBuildBuilder: (name) => invoke<ColimaResult<void>>('builds:set-builder', name),
  listBuilders: () => invoke<ColimaResult<BuildBuilderSelection>>('builds:list-builders'),
  getColimaSettings: () => invoke<ColimaResult<ColimaSettings | null>>('colima:get-settings'),
  saveColimaSettings: (revision, changes) => invoke<ColimaResult<ColimaSettings>>('colima:save-settings', revision, changes),
  getLoginAtStartup: () => invoke<ColimaResult<boolean | null>>('app:get-login-at-startup'),
  setLoginAtStartup: (enabled) => invoke<ColimaResult<boolean>>('app:set-login-at-startup', enabled),
  getStopOnQuit: () => invoke<ColimaResult<boolean>>('app:get-stop-on-quit'),
  setStopOnQuit: (enabled) => invoke<ColimaResult<boolean>>('app:set-stop-on-quit', enabled),
  setLocale: (locale) => invoke<void>('app:set-locale', locale),
  setTheme: (theme) => invoke<void>('app:set-theme', theme),
  onOpenSettings,
  onOpenAbout,
  onColimaChanged: (listener) => {
    ipcRenderer.on('colima:changed', listener);
    return () => ipcRenderer.removeListener('colima:changed', listener);
  },
  openInstallGuide: () => invoke<void>('app:open-install-guide'),
  openProjectRepository: () => invoke<void>('app:open-project-repository'),
  openColimaGuide: (guide) => invoke<void>('app:open-colima-guide', guide),
  openDockerEngineDocs: () => invoke<void>('app:open-docker-engine-docs'),
  startTerminal: (id, target, size) => invoke<ColimaResult<void>>('terminal:start', id, target, size),
  writeTerminal: (id, data) => invoke<ColimaResult<void>>('terminal:write', id, data),
  resizeTerminal: (id, size) => invoke<ColimaResult<void>>('terminal:resize', id, size),
  resumeTerminal: (id) => invoke<ColimaResult<void>>('terminal:resume', id),
  closeTerminal: (id) => invoke<ColimaResult<void>>('terminal:close', id),
  onTerminalEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, message: TerminalEvent) => listener(message);
    ipcRenderer.on('terminal:event', handler);
    return () => ipcRenderer.removeListener('terminal:event', handler);
  },
  startContainerLogs: (id, containerId) => invoke<ColimaResult<void>>('logs:start', id, containerId),
  resumeContainerLogs: (id) => invoke<ColimaResult<void>>('logs:resume', id),
  previousContainerLogs: (id, cursor) => invoke<ColimaResult<ContainerLogPage>>('logs:previous', id, cursor),
  closeContainerLogs: (id) => invoke<ColimaResult<void>>('logs:close', id),
  onContainerLogEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, message: ContainerLogEvent) => listener(message);
    ipcRenderer.on('logs:event', handler);
    return () => ipcRenderer.removeListener('logs:event', handler);
  }
};

contextBridge.exposeInMainWorld('desktop', desktop);
