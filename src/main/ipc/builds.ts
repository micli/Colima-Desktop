// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { BrowserWindow, dialog, ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { ipcChannels } from '../../ipcChannels';
import { ColimaError } from '../services/colimaService';
import { BuildTargetError, dockerfileSource } from '../services/buildService';
import { errorDetail } from '../../errors';
import { translate } from '../../i18n';
import type { Locale } from '../../i18n';
import type { BuildOutcome } from '../../types';
import type { DesktopSession } from '../session';
import { respond } from './result';
import { requireAppSender } from './sender';

interface BuildIpc {
  session: DesktopSession;
  rendererUrl: string;
  locale(): Locale;
  builds: {
    list(socket: string, preferred: string | null, loadImages: () => Promise<import('../runtime/contracts').BuildImageRecord[]>): Promise<unknown>;
    listBuilders(socket: string, preferred: string | null): Promise<unknown>;
    remove(socket: string, preferred: string | null, builder: unknown, ids: unknown): Promise<void>;
    runDockerfile(mode: unknown, file: string, options: unknown, socket: string, preferred: string | null, signal: AbortSignal, output: (text: string) => void): Promise<void>;
    validatePreference(socket: string, name: unknown): Promise<string | null>;
  };
  containerdBuilds: {
    list(profile: string): Promise<unknown>;
    check(profile: string): Promise<void>;
    remove(profile: string, builder: unknown, ids: unknown): Promise<void>;
    run(profile: string, file: string, options: unknown, signal: AbortSignal, output: (text: string) => void): Promise<void>;
  };
  preferences: {
    getBuildBuilder(profile: string): string | null;
    setBuildBuilder(profile: string, name: string | null): void;
  };
  buildFiles: Map<number, { profile: string; file: string }>;
  buildControllers: Map<number, AbortController>;
}

/**
 * Build IPC. Docker profiles use an explicit Buildx builder for the selected
 * socket. containerd profiles use the guest BuildKit and a local history file.
 * The chosen Dockerfile is remembered per window and discarded if the profile
 * changes before the build starts.
 */
export function registerBuildIpc(deps: BuildIpc): void {
  const { session, builds, containerdBuilds, preferences, buildFiles, buildControllers, rendererUrl } = deps;
  const owner = (event: IpcMainInvokeEvent) => requireAppSender(event, rendererUrl, 'Invalid build IPC sender');

  ipcMain.handle(ipcChannels.buildsList, () => respond(async () => {
    try {
      if (session.runtime === 'containerd') return await containerdBuilds.list(session.profile);
      return await builds.list(session.socketPath, preferences.getBuildBuilder(session.profile), session.requireDocker().listBuildImages);
    } catch (error) {
      throw new ColimaError('errorBuildHistory', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.buildsCheckEngine, () => respond(async () => {
    try {
      if (session.runtime === 'containerd') await containerdBuilds.check(session.profile);
      else await session.requireDocker().ping();
    } catch (error) {
      throw new ColimaError('errorBuildEngine', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.buildsListBuilders, () => respond(async () => {
    try {
      session.requireDocker();
      return await builds.listBuilders(session.socketPath, preferences.getBuildBuilder(session.profile));
    } catch (error) {
      throw new ColimaError('errorBuildHistory', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.buildsRemove, (_event, builder: unknown, ids: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      if (session.runtime === 'containerd') await containerdBuilds.remove(session.profile, builder, ids);
      else {
        session.requireDocker();
        await builds.remove(session.socketPath, preferences.getBuildBuilder(session.profile), builder, ids);
      }
    } catch (error) {
      if (error instanceof BuildTargetError) throw new ColimaError('errorBuildTarget');
      throw new ColimaError('errorBuildAction', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.chooseDockerfile, (event) => respond(async () => {
    try {
      owner(event);
      const profile = session.profile;
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window) throw new Error('Build window is unavailable');
      const result = await dialog.showOpenDialog(window, {
        title: translate(deps.locale(), 'chooseDockerfile'),
        properties: ['openFile']
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const source = await dockerfileSource(result.filePaths[0]);
      buildFiles.set(owner(event), { profile, file: source.dockerfile });
      return source;
    } catch (error) {
      throw new ColimaError('errorBuildFile', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.runDockerfile, (event, mode: unknown, options: unknown) => respond<BuildOutcome>(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    const windowOwner = owner(event);
    const source = buildFiles.get(windowOwner);
    if (!source || source.profile !== session.profile || (mode !== 'check' && mode !== 'build')) throw new ColimaError('buildFileRequired');
    const controller = new AbortController();
    buildControllers.set(windowOwner, controller);
    session.actionInProgress = true;
    try {
      const output = (text: string) => {
        if (!controller.signal.aborted && !event.sender.isDestroyed()) event.sender.send(ipcChannels.buildOutput, text);
      };
      if (session.runtime === 'containerd') {
        if (mode !== 'build') throw new ColimaError('errorRuntimeUnsupported');
        await containerdBuilds.run(session.profile, source.file, options, controller.signal, output);
      } else {
        session.requireDocker();
        await builds.runDockerfile(mode, source.file, options, session.socketPath, preferences.getBuildBuilder(session.profile), controller.signal, output);
      }
      return 'completed';
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      if (controller.signal.aborted) return 'canceled';
      if (error instanceof BuildTargetError) throw new ColimaError('errorBuildTarget');
      throw new ColimaError(mode === 'check' ? 'errorBuildCheck' : 'errorBuildRun', { detail: errorDetail(error) });
    } finally {
      buildControllers.delete(windowOwner);
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.cancelDockerfile, (event) => respond(async () => {
    buildControllers.get(owner(event))?.abort();
  }));
  ipcMain.handle(ipcChannels.setBuildBuilder, (event, name: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    owner(event);
    session.actionInProgress = true;
    try {
      session.requireDocker();
      const preferred = await builds.validatePreference(session.socketPath, name);
      preferences.setBuildBuilder(session.profile, preferred);
    } catch (error) {
      if (error instanceof BuildTargetError) throw new ColimaError('errorBuildTarget');
      throw new ColimaError('errorBuildAction', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
}
