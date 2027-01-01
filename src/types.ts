// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Shared contracts for both processes. DesktopBridge is what the renderer may
// call. ColimaResult is the only success/failure shape that crosses IPC:
// expected failures carry a translation key instead of a raw exception.
import type { Locale, TranslationKey, TranslationParameters } from './i18n';
import type { ColimaCreateResources, CreatableColimaRuntime } from './colimaProfiles';

export interface LocalizedMessage {
  key: TranslationKey;
  parameters: TranslationParameters;
}

export interface ColimaInstance {
  name: string;
  status?: unknown;
  arch?: unknown;
  cpus?: unknown;
  memory?: unknown;
  disk?: unknown;
  runtime?: unknown;
}

export interface ColimaSnapshot {
  instances: ColimaInstance[];
  version: string;
}

export type ColimaGuide = 'profiles' | 'configuration' | 'runtimes' | 'faq';

export type ComponentStatus =
  | { status: 'installed'; version: string }
  | { status: 'missing' }
  | { status: 'error'; error: LocalizedMessage };

export interface ComponentSnapshot {
  colima: ComponentStatus;
  buildx: ComponentStatus;
}

export interface ColimaInstallResult {
  version: string;
  buildxVersion: string;
  buildxExisting: boolean;
}

export type ColimaInstallStage = 'checking' | 'dependencies' | 'colima' | 'buildx' | 'verifying';
export interface ColimaInstallProgress {
  stage: ColimaInstallStage;
  detail?: string;
  current?: number;
  total?: number;
}

export interface ContainerSummary {
  id: string;
  name: string;
  image: string | null;
  imageId: string;
  imageAliases: string[];
  state: string;
  status: string;
  namespace: string | null;
  project: string | null;
  startedAt: string | null;
  ports: {
    ip?: string;
    privatePort: number;
    publicPort?: number;
    protocol: string;
  }[];
}

export interface ContainerMetrics {
  cpus: number;
  memoryTotal: number;
  containers: Record<string, { cpu: number | null; memory: number | null }>;
}

export interface ContainerImage {
  id: string;
  tags: string[];
  created: string;
  os: string;
  architecture: string;
  size: number;
}

export interface ContainerResources {
  cpuShares: number;
  memoryBytes: number;
  memorySwapBytes: number;
}

export interface ContainerProperties {
  image: string;
  imageId: string;
  networkMode: string;
  publishAllPorts: boolean;
  networks: { name: string; addresses: string[] }[];
  ports: { port: string; bindings: { hostIp: string; hostPort: string }[] }[];
  mounts: { type: string; name: string | null; source: string; destination: string; readOnly: boolean }[];
  environment: string[];
  entrypoint: string[];
  command: string[];
  workingDirectory: string;
  resources: ContainerResources | null;
}

export type ContainerResourceChanges = Partial<Pick<ContainerResources, 'cpuShares' | 'memoryBytes'>>;
export type ContainerResourceUpdateResult =
  | { status: 'verified'; resources: ContainerResources; unapplied: (keyof ContainerResourceChanges)[]; warnings: string[] }
  | { status: 'unverified'; detail: string; warnings: string[] };

export interface ImageSummary {
  id: string;
  reference: string | null;
  created: number;
  size: number;
  inUse: boolean;
}

export interface ImageHistoryEntry {
  created: number;
  createdBy: string;
  size: number;
}

export interface ImageTarget {
  id: string;
  reference: string | null;
}

export interface HubImage {
  name: string;
  description: string;
  official: boolean;
  stars: number | null;
}

export interface HubTag {
  name: string;
  lastUpdated: string | null;
}

export interface HubTagPage {
  tags: HubTag[];
  total: number;
  hasMore: boolean;
  latestAvailable: boolean | null;
}

export interface HubRepository {
  name: string;
  description: string;
  private: boolean;
}

export interface HubRepositoryPage {
  repositories: HubRepository[];
  total: number;
  hasMore: boolean;
}

export type HubLoginEvent =
  | { type: 'code'; code: string }
  | { type: 'complete'; account: string }
  | { type: 'error'; error: LocalizedMessage };

export interface ContainerCreateRequest {
  image: { source: 'local'; id: string } | { source: 'hub'; repository: string; tag: string };
  name: string;
  start: boolean;
  ports: { hostIp: string; hostPort: number | null; containerPort: number; protocol: 'tcp' | 'udp' }[];
  environment: string[];
  mounts: { type: 'volume' | 'bind'; source: string; target: string; readOnly: boolean }[];
  command: string[];
}

export type ContainerCreateStage = 'pulling' | 'creating' | 'starting';
export interface ImageTransferProgress {
  status: string;
  layer?: string;
  current?: number;
  total?: number;
}

export type ColimaOperation =
  | { action: ColimaAction; profile: string; detail: string; install?: ColimaInstallProgress }
  | { action: 'quit'; profile?: string; detail: string };

export interface ContainerCreateResult {
  id: string;
  started: boolean;
}

export interface ContainerConfiguration extends Omit<ContainerCreateRequest, 'image'> {
  image: string;
  imageId: string;
  revision: string;
  networkMode: string;
  publishAllPorts: boolean;
  exposedPorts: string[];
  entrypoint: string[];
  workingDirectory: string;
}

export interface VolumeContainerRef {
  containerId: string;
  containerName: string;
  state: string;
  destination: string;
  readOnly: boolean;
}

export interface VolumeSummary {
  name: string;
  driver: string | null;
  created: string | null;
  inUse: boolean;
  active: boolean;
  anonymous: boolean;
  labels: Record<string, string>;
  mountpoint: string | null;
  scope: string | null;
  options: Record<string, string> | null;
  containers: VolumeContainerRef[];
}

export interface BindMountSummary {
  containerId: string;
  containerName: string;
  containerState: string;
  source: string;
  destination: string;
  readOnly: boolean;
}

export interface VolumeSnapshot {
  runtime: 'docker' | 'containerd';
  volumes: VolumeSummary[];
  bindMounts: BindMountSummary[];
  warnings: string[];
}

export interface VolumeSizeReport {
  available: boolean;
  sizes: Record<string, number | null>;
}

export interface BuildRecord {
  id: string;
  name: string;
  imageReferences: string[];
  status: string;
  createdAt: string;
  duration: string;
  builder: string;
  author: string;
}

export interface BuildBuilder {
  name: string;
  driver: string;
  selected: boolean;
}

export interface BuildBuilderSelection {
  builders: BuildBuilder[];
  selectedBuilder: string | null;
  preferredBuilder: string | null;
}

export interface BuildHistorySnapshot extends BuildBuilderSelection {
  builds: BuildRecord[];
  historyError?: LocalizedMessage;
  imageDetailsError?: string;
}

export type BuildArchitecture = 'amd64' | 'arm64';
export type BuildMode = 'check' | 'build';
export type BuildOutcome = 'completed' | 'canceled';
export const buildLogLimit = 128 * 1024;

export interface BuildSource {
  dockerfile: string;
  context: string;
}

export interface BuildArgument {
  name: string;
  value: string;
}

export interface BuildOptions {
  builder: string;
  architecture: BuildArchitecture;
  image: string;
  tag: string;
  buildArgs: BuildArgument[];
}

export type DesktopTheme = 'system' | 'light' | 'dark';
export type ModelRunner = 'docker' | 'ramalama';

export interface ColimaSettings {
  revision: number;
  runtime: string;
  modelRunner: ModelRunner | null;
  cpu: number;
  memory: number;
  disk: number;
  kubernetes: boolean;
  docker: string;
  registryMirrors: string[] | null;
  mounts: string;
  dns: string[];
  hostCpus: number;
  hostMemory: number;
}

export interface ColimaSettingsChanges {
  cpu?: number;
  memory?: number;
  disk?: number;
  kubernetes?: boolean;
  docker?: string;
  registryMirrors?: string[];
  mounts?: string;
  dns?: string[];
  modelRunner?: ModelRunner;
}

export interface ProfileCreateDefaults extends ColimaCreateResources {
  hostCpus: number;
  hostMemory: number;
}

export type ColimaAction = 'start' | 'stop' | 'create' | 'delete';
export type ColimaOperationArgs =
  | [action: 'create', profile: string, runtime: CreatableColimaRuntime, resources?: ColimaCreateResources]
  | [action: Exclude<ColimaAction, 'create'>, profile: string];
export type ContainerAction = 'start' | 'stop' | 'restart' | 'pause' | 'unpause' | 'remove';

export const terminalSessionLimit = 12;

export type TerminalTarget = { kind: 'local' } | { kind: 'container'; containerId: string; profile: string };
export type TerminalSize = { cols: number; rows: number };
export type TerminalEvent =
  | { id: number; type: 'output'; data: string }
  | { id: number; type: 'exit'; exitCode: number; signal?: number };

export interface ContainerLogCursor {
  timestamp: string;
  boundaryCount: number;
}

export interface ContainerLogPage {
  text: string;
  cursor: ContainerLogCursor | null;
  hasMore: boolean;
}

export type ContainerLogEvent =
  | { id: number; type: 'data'; data: string }
  | { id: number; type: 'end' }
  | { id: number; type: 'error'; detail: string };

export type ColimaResult<T> =
  | { value: T; error?: never }
  | { value?: never; error: LocalizedMessage };

export interface DesktopBridge {
  platform: string;
  snapshot(): Promise<ColimaResult<ColimaSnapshot>>;
  components(): Promise<ColimaResult<ComponentSnapshot>>;
  containerdVersion(profile: string): Promise<ColimaResult<string>>;
  perform(...args: ColimaOperationArgs): Promise<ColimaResult<void>>;
  createProfileDefaults(): Promise<ColimaResult<ProfileCreateDefaults>>;
  selectProfile(profile: string): Promise<ColimaResult<{ profile: string; socketPath: string }>>;
  colimaOperation(): Promise<ColimaOperation | null>;
  onColimaOperation(listener: (operation: ColimaOperation | null) => void): () => void;
  installColima(): Promise<ColimaResult<ColimaInstallResult>>;
  onColimaInstallProgress(listener: (progress: ColimaInstallProgress) => void): () => void;
  listContainers(): Promise<ColimaResult<ContainerSummary[]>>;
  containerMetrics(): Promise<ColimaResult<ContainerMetrics>>;
  containerImage(id: string): Promise<ColimaResult<ContainerImage>>;
  containerProperties(id: string): Promise<ColimaResult<ContainerProperties>>;
  containerConfiguration(id: string): Promise<ColimaResult<ContainerConfiguration>>;
  reconfigureContainer(id: string, configuration: ContainerConfiguration): Promise<ColimaResult<void>>;
  updateContainerResources(id: string, expected: ContainerResources, changes: ContainerResourceChanges): Promise<ColimaResult<ContainerResourceUpdateResult>>;
  performContainer(action: ContainerAction, id: string): Promise<ColimaResult<void>>;
  validateContainerPorts(ports: ContainerCreateRequest['ports']): Promise<ColimaResult<void>>;
  searchHubImages(query: string): Promise<ColimaResult<HubImage[]>>;
  listHubTags(repository: string, page: number): Promise<ColimaResult<HubTagPage>>;
  hubAccount(): Promise<ColimaResult<string | null>>;
  startHubLogin(): Promise<ColimaResult<void>>;
  loginHubWithToken(username: string, token: string): Promise<ColimaResult<string>>;
  cancelHubLogin(): Promise<ColimaResult<void>>;
  onHubLoginEvent(listener: (event: HubLoginEvent) => void): () => void;
  hubLogout(): Promise<ColimaResult<void>>;
  listMyHubRepositories(query: string, page: number): Promise<ColimaResult<HubRepositoryPage>>;
  listMyHubTags(repository: string, page: number): Promise<ColimaResult<HubTagPage>>;
  pullMyHubImage(repository: string, tag: string): Promise<ColimaResult<void>>;
  onHubPullProgress(listener: (progress: ImageTransferProgress) => void): () => void;
  pullPublicHubImage(repository: string, tag: string): Promise<ColimaResult<void>>;
  onPublicHubPullProgress(listener: (progress: ImageTransferProgress) => void): () => void;
  createContainer(options: ContainerCreateRequest): Promise<ColimaResult<ContainerCreateResult>>;
  onContainerCreateProgress(listener: (stage: ContainerCreateStage, detail?: ImageTransferProgress) => void): () => void;
  listImages(): Promise<ColimaResult<ImageSummary[]>>;
  inspectImage(id: string): Promise<ColimaResult<ContainerImage>>;
  imageHistory(id: string): Promise<ColimaResult<ImageHistoryEntry[]>>;
  runImage(id: string, name: string): Promise<ColimaResult<void>>;
  tagImage(id: string, reference: string): Promise<ColimaResult<void>>;
  pushImage(target: ImageTarget): Promise<ColimaResult<void>>;
  onImagePushProgress(listener: (progress: ImageTransferProgress) => void): () => void;
  removeImage(target: ImageTarget): Promise<ColimaResult<void>>;
  listVolumes(): Promise<ColimaResult<VolumeSnapshot>>;
  volumeSizes(): Promise<ColimaResult<VolumeSizeReport>>;
  createVolume(name: string): Promise<ColimaResult<void>>;
  cloneVolume(source: string, destination: string): Promise<ColimaResult<void>>;
  removeVolume(name: string): Promise<ColimaResult<void>>;
  listBuildHistory(): Promise<ColimaResult<BuildHistorySnapshot>>;
  checkBuildEngine(): Promise<ColimaResult<void>>;
  removeBuilds(builder: string, ids: string[]): Promise<ColimaResult<void>>;
  chooseDockerfile(): Promise<ColimaResult<BuildSource | null>>;
  chooseDirectory(): Promise<ColimaResult<string | null>>;
  runDockerfile(mode: BuildMode, options: BuildOptions): Promise<ColimaResult<BuildOutcome>>;
  cancelDockerfile(): Promise<ColimaResult<void>>;
  onBuildOutput(listener: (text: string) => void): () => void;
  setBuildBuilder(name: string | null): Promise<ColimaResult<void>>;
  listBuilders(): Promise<ColimaResult<BuildBuilderSelection>>;
  getColimaSettings(): Promise<ColimaResult<ColimaSettings | null>>;
  saveColimaSettings(revision: number, changes: ColimaSettingsChanges): Promise<ColimaResult<ColimaSettings>>;
  getLoginAtStartup(): Promise<ColimaResult<boolean | null>>;
  setLoginAtStartup(enabled: boolean): Promise<ColimaResult<boolean>>;
  getStopOnQuit(): Promise<ColimaResult<boolean>>;
  setStopOnQuit(enabled: boolean): Promise<ColimaResult<boolean>>;
  setLocale(locale: Locale): Promise<void>;
  setTheme(theme: DesktopTheme): Promise<void>;
  onOpenSettings(listener: () => void): () => void;
  onOpenAbout(listener: () => void): () => void;
  onColimaChanged(listener: () => void): () => void;
  openInstallGuide(): Promise<void>;
  openProjectRepository(): Promise<void>;
  openUserManual(language: 'en' | 'zh-CN'): Promise<void>;
  openColimaGuide(guide: ColimaGuide): Promise<void>;
  openDockerEngineDocs(): Promise<void>;
  startTerminal(id: number, target: TerminalTarget, size: TerminalSize): Promise<ColimaResult<void>>;
  writeTerminal(id: number, data: string): Promise<ColimaResult<void>>;
  resizeTerminal(id: number, size: TerminalSize): Promise<ColimaResult<void>>;
  resumeTerminal(id: number): Promise<ColimaResult<void>>;
  closeTerminal(id: number): Promise<ColimaResult<void>>;
  onTerminalEvent(listener: (event: TerminalEvent) => void): () => void;
  startContainerLogs(id: number, containerId: string): Promise<ColimaResult<void>>;
  resumeContainerLogs(id: number): Promise<ColimaResult<void>>;
  previousContainerLogs(id: number, cursor: ContainerLogCursor): Promise<ColimaResult<ContainerLogPage>>;
  closeContainerLogs(id: number): Promise<ColimaResult<void>>;
  onContainerLogEvent(listener: (event: ContainerLogEvent) => void): () => void;
}
