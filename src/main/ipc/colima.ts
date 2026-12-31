// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { ipcMain } from 'electron';
import { ipcChannels } from '../../ipcChannels';
import { ColimaError } from '../services/colimaService';
import { profileCreateDefaults } from '../services/settingsService';
import { errorDetail } from '../../errors';
import { translate } from '../../i18n';
import type { ColimaInstallProgress, ColimaInstallResult, ColimaSnapshot, ComponentSnapshot } from '../../types';
import type { Locale } from '../../i18n';
import type { DesktopSession } from '../session';
import { respond } from './result';

/**
 * Instance lifecycle IPC. These handlers change or describe Colima profiles.
 * Resource handlers never call Colima directly; they ask the session for the
 * runtime that belongs to the profile selected here.
 */
export function registerColimaIpc(deps: {
  session: DesktopSession;
  colima: {
    snapshot(): Promise<ColimaSnapshot>;
    components(): Promise<ComponentSnapshot>;
    containerdVersion(profile: unknown): Promise<string>;
  };
  installer: { install(progress: (progress: ColimaInstallProgress) => void): Promise<ColimaInstallResult> };
  locale(): Locale;
  updateTray(): void;
  refreshTray(): Promise<void>;
}): void {
  const { session, colima, installer } = deps;
  ipcMain.handle(ipcChannels.colimaSnapshot, () => respond(async () => {
    await session.mirrorsReady;
    const profile = session.profile;
    const snapshot = await colima.snapshot();
    session.observeSnapshot(profile, snapshot);
    await session.initializeListedMirrors(snapshot.instances.map((instance) => instance.name));
    return snapshot;
  }));
  ipcMain.handle(ipcChannels.colimaComponents, () => respond(() => colima.components()));
  ipcMain.handle(ipcChannels.colimaContainerdVersion, (_event, profile: unknown) => respond(async () => {
    if (profile !== session.profile || session.runtime !== 'containerd') throw new ColimaError('errorRuntimeUnsupported');
    try {
      return await colima.containerdVersion(profile);
    } catch (error) {
      const detail = error instanceof ColimaError ? translate(deps.locale(), error.key, error.parameters) : errorDetail(error);
      throw new ColimaError('errorContainerdVersion', { detail });
    }
  }));
  ipcMain.handle(ipcChannels.colimaOperation, () => session.colimaOperation);
  ipcMain.handle(ipcChannels.colimaPerform, (_event, action: unknown, profile: unknown, runtime: unknown, resources: unknown) =>
    respond(() => session.perform(action, profile, runtime, resources)));
  ipcMain.handle(ipcChannels.colimaCreateDefaults, () => respond(() => profileCreateDefaults()));
  ipcMain.handle(ipcChannels.colimaSelectProfile, (_event, profile: unknown) => respond(() => session.selectProfile(profile)));
  ipcMain.handle(ipcChannels.colimaGetSettings, () => respond(async () => {
    try {
      await session.mirrorsReady;
      await session.initializeProfileMirrors(session.profile);
      return await session.settings.load();
    } catch (error) {
      throw new ColimaError('errorSettings', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.colimaSaveSettings, (_event, revision: unknown, changes: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      let minimumDisk = 0;
      if (changes && typeof changes === 'object' && 'disk' in changes) {
        const instance = (await colima.snapshot()).instances.find((item) => item.name === session.profile);
        if (instance) {
          if (typeof instance.disk !== 'number' || !Number.isFinite(instance.disk) || instance.disk <= 0) {
            throw new Error('Unable to determine the existing disk size');
          }
          minimumDisk = Math.ceil(instance.disk / 1024 ** 3);
        }
      }
      return await session.settings.save(revision, changes, minimumDisk);
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      throw new ColimaError('errorSettings', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.colimaInstall, (event) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    deps.updateTray();
    try {
      return await installer.install((progress) => {
        if (!event.sender.isDestroyed()) event.sender.send(ipcChannels.colimaInstallProgress, progress);
      });
    } catch (error) {
      throw new ColimaError('errorInstallColima', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
      deps.updateTray();
      void deps.refreshTray();
    }
  }));
}
