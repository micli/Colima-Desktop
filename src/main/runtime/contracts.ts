// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { ContainerConfiguration, ContainerCreateResult, ContainerCreateStage, ContainerImage, ContainerMetrics, ContainerProperties, ContainerResourceUpdateResult, ContainerSummary, HubImage, ImageHistoryEntry, ImageSummary, ImageTransferProgress, VolumeSizeReport, VolumeSnapshot } from '../../types';

/**
 * Credentials the main process already holds for a registry transfer.
 * Docker accepts this shape as dockerode's AuthConfig object. containerd only
 * reads the username and password, and never persists them in the guest.
 */
export interface RegistryAuth {
  username: string;
  password: string;
  /** Present for Docker Hub. containerd reads only the username and password. */
  serveraddress?: string;
}

/**
 * Operations both local runtimes must provide for the selected Colima profile.
 *
 * Docker implements these against that profile's socket. containerd implements
 * them with `colima nerdctl` in the profile's default namespace. Callers in the
 * main process depend on this port, not on either concrete service, so a new
 * runtime cannot silently omit an operation the interface already exposes.
 *
 * Methods take `unknown` IPC values and validate them internally. A runtime
 * that cannot perform an operation throws; it does not report a partial success.
 */
export interface ContainerRuntime {
  listContainers(): Promise<ContainerSummary[]>;
  metrics(): Promise<ContainerMetrics>;
  image(id: unknown): Promise<ContainerImage>;
  containerProperties(id: unknown): Promise<ContainerProperties>;
  containerConfiguration(id: unknown): Promise<ContainerConfiguration>;
  reconfigureContainer(id: unknown, configuration: unknown): Promise<void>;
  updateContainerResources(id: unknown, expected: unknown, changes: unknown): Promise<ContainerResourceUpdateResult>;
  listImages(): Promise<ImageSummary[]>;
  inspectImage(id: unknown): Promise<ContainerImage>;
  imageHistory(id: unknown): Promise<ImageHistoryEntry[]>;
  pullPublicHubImage(repository: unknown, tag: unknown, progress?: (detail: ImageTransferProgress) => void): Promise<void>;
  pullHubImage(repository: unknown, tag: unknown, credentials: RegistryAuth, progress?: (detail: ImageTransferProgress) => void): Promise<void>;
  createContainer(value: unknown, progress?: (stage: ContainerCreateStage, detail?: ImageTransferProgress) => void): Promise<ContainerCreateResult>;
  runImage(id: unknown, name: unknown): Promise<void>;
  tagImage(id: unknown, reference: unknown): Promise<void>;
  pushImage(target: unknown, credentials: RegistryAuth | null, progress: (detail: ImageTransferProgress) => void): Promise<void>;
  removeImage(target: unknown): Promise<void>;
  perform(action: unknown, id: unknown): Promise<void>;
}

/** Local image rows Buildx history matches by digest. Docker-only. */
export interface BuildImageRecord {
  Id: string;
  RepoTags?: string[] | null;
  RepoDigests?: string[] | null;
}

/**
 * Docker additions that have no containerd equivalent in this application.
 * Search uses the Docker daemon. Build history uses the daemon's image list.
 * `ping` is the build-engine readiness check for the selected socket.
 */
export interface DockerRuntime extends ContainerRuntime {
  ping(): Promise<void>;
  searchHub(query: unknown): Promise<HubImage[]>;
  listBuildImages(): Promise<BuildImageRecord[]>;
}

/**
 * Volume catalog for the selected runtime.
 * Clone, creation time, driver, scope, and options remain Docker-only because
 * nerdctl does not provide those fields. See DockerVolumeRuntime.
 */
export interface VolumeRuntime {
  list(): Promise<VolumeSnapshot>;
  sizes(): Promise<VolumeSizeReport>;
  create(name: unknown): Promise<void>;
  remove(name: unknown): Promise<void>;
}

export interface DockerVolumeRuntime extends VolumeRuntime {
  clone(source: unknown, destination: unknown): Promise<void>;
}

/** containerd volumes are always read from the guest's default namespace. */
export interface ContainerdVolumeRuntime extends VolumeRuntime {
  readonly namespace: string;
}
