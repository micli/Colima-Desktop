// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import path from 'node:path';
import os from 'node:os';
import { ColimaError, createColima, validateColimaOperation } from './services/colimaService';
import { createColimaInstaller } from './services/colimaInstaller';
import { createDockerService, defaultDockerSocket } from './services/dockerService';
import { createVolumeService } from './services/volumeService';
import { createContainerdVolumeService } from './services/containerdVolumeService';
import { createContainerdService } from './services/containerdService';
import { configDirectory, createSettingsService, inheritsIncusRuntime, newProfileUsesDefaultMirrors } from './services/settingsService';
import type { DockerBridge } from '../dockerEndpoint';
import { errorDetail } from '../errors';
import { isIncusRuntime, managementRuntime, usableProfileName } from '../colimaProfiles';
import type { CreatableColimaRuntime } from '../colimaProfiles';
import { defaultRegistryMirrors } from '../registryMirrors';
import { translate } from '../i18n';
import type { Locale } from '../i18n';
import type { ColimaOperation, ColimaSnapshot } from '../types';
import type { ContainerRuntime, DockerRuntime, DockerVolumeRuntime, VolumeRuntime } from './runtime/contracts';

type ColimaClient = ReturnType<typeof createColima>;
type ColimaInstaller = ReturnType<typeof createColimaInstaller>;

/**
 * UI callbacks the session needs without importing BrowserWindow or dialogs.
 * The composition root fills these in after the shell exists. The session never
 * decides how a tray icon or error box is drawn.
 */
export interface SessionHost {
  locale(): Locale;
  broadcastOperation(operation: ColimaOperation | null): void;
  broadcastChanged(): void;
  updateTray(): void;
  /** Drops an in-flight tray snapshot so it cannot replace the busy menu. */
  invalidateTray(): void;
  /** Shows the loading tray immediately, then loads a fresh snapshot. */
  reloadTray(): void;
  reportMirrorFailure(detail: string): void;
}

/**
 * The selected Colima profile and the services bound to it.
 *
 * This is the main process's unit of work. Switching profiles replaces the
 * Docker, volume, and settings services together. Existing terminal and log
 * sessions do not read this object again; they keep the socket captured when
 * they were opened. Containerd services are created per call so they always
 * see the profile that was current when the request started.
 *
 * `actionInProgress` is the exclusive gate shared with the quit handler. IPC
 * handlers set it around a mutation and clear it in `finally`, including when
 * the mutation never started. Do not clear it from a second request.
 */
export class DesktopSession {
  profile = 'default';
  runtime: CreatableColimaRuntime | null = null;
  defaultRuntime: CreatableColimaRuntime | null = null;
  socketPath = defaultDockerSocket;
  actionInProgress = false;
  colimaOperation: ColimaOperation | null = null;
  /** Completed until the app is ready and asks to prime existing profiles. */
  mirrorsReady: Promise<void> = Promise.resolve();

  private dockerService = createDockerService(this.socketPath);
  private volumeService = createVolumeService(this.socketPath);
  private settingsService = createSettingsService({ profile: this.profile });
  private mirrorQueue: Promise<void> = Promise.resolve();
  private readonly reportedMirrorErrors = new Map<string, string>();

  private dockerBridgeClose: (() => Promise<void>) | null = null;

  constructor(
    private readonly colima: ColimaClient,
    private readonly installer: ColimaInstaller,
    private readonly host: SessionHost,
    private readonly onProfileDeleted: (profile: string) => Promise<void>,
    private readonly dockerBridge?: DockerBridge
  ) {}

  /** Closes a Windows Docker bridge. Unix sessions have nothing to release. */
  async release(): Promise<void> {
    const close = this.dockerBridgeClose;
    this.dockerBridgeClose = null;
    await close?.();
  }

  private async attachDocker(profile: string): Promise<string> {
    const directory = await configDirectory(os.homedir(), process.env, process.platform);
    let socketPath = path.join(directory, profile, 'docker.sock');
    if (!this.dockerBridge) return socketPath;
    let connected: Awaited<ReturnType<DockerBridge['connect']>>;
    try {
      connected = await this.dockerBridge.connect(profile);
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      throw new ColimaError('errorCommand', { detail: errorDetail(error) });
    }
    if (!connected) {
      const previous = this.dockerBridgeClose;
      this.dockerBridgeClose = null;
      await previous?.();
      return socketPath;
    }
    const previous = this.dockerBridgeClose;
    this.dockerBridgeClose = connected.close;
    socketPath = connected.socketPath;
    await previous?.();
    return socketPath;
  }

  /** Docker socket client for the selected profile. Replaced when the profile or its bridge changes. */
  get docker(): DockerRuntime {
    return this.dockerService;
  }

  /**
   * Docker volume service for the selected socket. Clone uses this after
   * requireDocker(); list/create/remove go through volumeCatalog() instead.
   */
  get dockerVolumes(): DockerVolumeRuntime {
    return this.volumeService;
  }

  get settings(): ReturnType<typeof createSettingsService> {
    return this.settingsService;
  }

  requireDocker(): DockerRuntime {
    if (this.runtime !== 'docker') throw new ColimaError('errorRuntimeUnsupported');
    return this.dockerService;
  }

  /** Catalog for the runtime that is selected now. containerd catalogs are not cached. */
  volumeCatalog(): VolumeRuntime {
    if (this.runtime === 'containerd') {
      const profile = this.profile;
      return createContainerdVolumeService((args, timeout) => this.colima.nerdctl(profile, args, timeout));
    }
    if (this.runtime !== 'docker') throw new ColimaError('errorRuntimeUnsupported');
    return this.volumeService;
  }

  /** Resource port for the runtime that is selected now. */
  resources(): ContainerRuntime {
    return this.runtime === 'containerd' ? this.containerd() : this.requireDocker();
  }

  /**
   * Binds nerdctl to the profile captured at call time. A later profile switch
   * must not retarget a transfer that has already started.
   */
  private containerd(): ContainerRuntime {
    const profile = this.profile;
    return createContainerdService(
      (args, timeout, progress) => this.colima.nerdctl(profile, args, timeout, progress),
      (args, credentials, progress) => this.colima.nerdctlAuthenticated(profile, args, credentials, progress)
    );
  }

  /**
   * Serializes mirror writes. Colima keeps one config file per profile, and
   * two overlapping initializations could otherwise drop each other's edits.
   */
  initializeProfileMirrors(profile: string): Promise<'missing' | 'unchanged' | 'configured'> {
    const pending = this.mirrorQueue.then(() => createSettingsService({ profile }).initializeDefaultMirrors());
    this.mirrorQueue = pending.then(() => undefined, () => undefined);
    return pending;
  }

  async initializeListedMirrors(names: string[]): Promise<void> {
    const failures: string[] = [];
    for (const profile of new Set(['default', ...names.filter(usableProfileName)])) {
      try {
        await this.initializeProfileMirrors(profile);
        this.reportedMirrorErrors.delete(profile);
      } catch (error) {
        const detail = errorDetail(error);
        if (this.reportedMirrorErrors.get(profile) !== detail) failures.push(`${profile}: ${detail}`);
        this.reportedMirrorErrors.set(profile, detail);
      }
    }
    if (failures.length) {
      const detail = failures.join('\n');
      console.error('Unable to configure default registry mirrors:', detail);
      this.host.reportMirrorFailure(detail);
    }
  }

  primeMirrors(): void {
    this.mirrorsReady = this.initializeExistingMirrors();
  }

  private async initializeExistingMirrors(): Promise<void> {
    let names: string[] = [];
    try {
      names = (await this.colima.snapshot()).instances.map((instance) => instance.name);
    } catch (error) {
      if (!(error instanceof ColimaError && error.key === 'errorMissing')) {
        console.error('Unable to list Colima instances for mirror initialization:', error);
      }
    }
    await this.initializeListedMirrors(names);
  }

  /**
   * Updates the cached runtime after a snapshot. The profile is the one captured
   * before the snapshot request; a switch that landed during the request wins.
   */
  observeSnapshot(profile: string, snapshot: ColimaSnapshot): void {
    const defaultInstance = snapshot.instances.find((item) => item.name === 'default');
    this.defaultRuntime = defaultInstance ? managementRuntime(defaultInstance.runtime) : null;
    if (profile === this.profile) {
      const instance = snapshot.instances.find((item) => item.name === profile);
      this.runtime = instance ? managementRuntime(instance.runtime) : null;
    }
  }

  publishOperation(operation: ColimaOperation | null): void {
    this.colimaOperation = operation;
    this.host.broadcastOperation(operation);
  }

  /**
   * Creates, starts, stops, or deletes one profile. The caller has already
   * rejected a second exclusive action. Mirror setup stays inside this method
   * because a new Docker profile may need a stop/start before the daemon sees it.
   */
  async perform(action: unknown, profile: unknown, runtime?: unknown, resources?: unknown): Promise<void> {
    if (this.actionInProgress) throw new ColimaError('errorBusy');
    const validated = validateColimaOperation(action, profile, runtime, resources);
    this.actionInProgress = true;
    this.publishOperation({ ...validated, detail: '' });
    this.host.invalidateTray();
    this.host.updateTray();
    try {
      await this.mirrorsReady;
      const progress = (detail: string) => {
        this.publishOperation({ ...validated, detail });
      };
      if (validated.action === 'create') {
        const component = await this.colima.component();
        if (component.status === 'error') throw new ColimaError(component.error.key, component.error.parameters);
        try {
          await this.installer.prepareInstance(validated.profile, validated.runtime, component.status === 'missing', (install) => {
            this.publishOperation({ ...validated, detail: install.detail ?? '', install });
          });
        } catch (error) {
          throw new ColimaError('errorPrepareRuntime', { runtime: validated.runtime, detail: errorDetail(error) });
        }
        progress('');
      }
      const instance = (await this.colima.snapshot()).instances.find((item) => item.name === validated.profile);
      if (validated.action === 'create' && instance) throw new ColimaError('errorProfileExists');
      if (validated.action === 'start' && !instance) {
        if (!usableProfileName(validated.profile)) throw new ColimaError('errorInvalidProfile');
        if (await inheritsIncusRuntime(validated.profile)) throw new ColimaError('errorRuntimeUnsupported');
      }
      if (validated.action === 'start' && isIncusRuntime(instance?.runtime)) throw new ColimaError('errorRuntimeUnsupported');
      if (validated.action === 'delete') {
        if (!instance) throw new ColimaError('errorProfileMissing');
        if (instance.status !== 'Stopped' && instance.status !== 'Broken') {
          throw new ColimaError('errorProfileMustStop');
        }
      }
      let mirrors: readonly string[] = [];
      let configureAfterStart = false;
      if (validated.action === 'start' || validated.runtime === 'docker') {
        if (!usableProfileName(validated.profile)) throw new ColimaError('errorInvalidProfile');
        try {
          const status = await this.initializeProfileMirrors(validated.profile);
          if (status === 'missing' && await newProfileUsesDefaultMirrors({ runtime: validated.runtime })) {
            if (await this.colima.supportsRegistryMirrors()) mirrors = defaultRegistryMirrors;
            else configureAfterStart = true;
          }
        } catch (error) {
          if (error instanceof ColimaError) throw error;
          throw new ColimaError('errorDefaultMirrors', { detail: errorDetail(error) });
        }
      }
      await this.colima.perform(validated.action, validated.profile, {
        progress, mirrors, runtime: validated.runtime, resources: validated.resources
      });
      if ((validated.action === 'start' || validated.action === 'create') && validated.profile === this.profile) {
        const socketPath = await this.attachDocker(validated.profile);
        this.socketPath = socketPath;
        this.dockerService = createDockerService(socketPath);
        this.volumeService = createVolumeService(socketPath);
      }
      if (validated.action === 'delete') await this.onProfileDeleted(validated.profile);
      if (configureAfterStart) {
        try {
          const status = await this.initializeProfileMirrors(validated.profile);
          if (status === 'missing') throw new Error('Colima did not save the instance configuration');
          if (status === 'configured') {
            await this.colima.perform('stop', validated.profile, { progress });
            await this.colima.perform('start', validated.profile, { progress });
          }
        } catch (error) {
          const detail = error instanceof ColimaError
            ? translate(this.host.locale(), error.key, error.parameters) : errorDetail(error);
          throw new ColimaError('errorDefaultMirrorsAfterStart', { detail });
        }
      }
    } finally {
      this.actionInProgress = false;
      this.publishOperation(null);
      this.host.reloadTray();
      this.host.broadcastChanged();
    }
  }

  /**
   * Points resource services at another local profile. The previous socket is
   * left to any terminal or log session that already captured it.
   */
  async selectProfile(profile: unknown): Promise<{ profile: string; socketPath: string }> {
    if (this.actionInProgress) throw new ColimaError('errorBusy');
    if (!usableProfileName(profile)) throw new ColimaError('errorInvalidProfile');
    this.actionInProgress = true;
    this.host.updateTray();
    try {
      await this.mirrorsReady;
      const instance = profile === 'default' ? undefined : (await this.colima.snapshot()).instances.find((item) => item.name === profile);
      if (profile !== 'default' && !instance) throw new ColimaError('errorProfileMissing');
      try {
        await this.initializeProfileMirrors(profile);
      } catch (error) {
        throw new ColimaError('errorDefaultMirrors', { detail: errorDetail(error) });
      }
      const socketPath = await this.attachDocker(profile);
      const nextDocker = createDockerService(socketPath);
      const nextVolumes = createVolumeService(socketPath);
      const nextSettings = createSettingsService({ profile });
      this.profile = profile;
      this.runtime = instance ? managementRuntime(instance.runtime) : this.defaultRuntime;
      this.socketPath = socketPath;
      this.dockerService = nextDocker;
      this.volumeService = nextVolumes;
      this.settingsService = nextSettings;
      return { profile, socketPath };
    } finally {
      this.actionInProgress = false;
      this.host.updateTray();
    }
  }
}

