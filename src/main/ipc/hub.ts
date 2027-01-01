// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { BrowserWindow, ipcMain } from 'electron';
import { ipcChannels } from '../../ipcChannels';
import { ColimaError } from '../services/colimaService';
import { errorDetail } from '../../errors';
import type { HubLoginEvent } from '../../types';
import type { DesktopSession } from '../session';
import type { RegistryAuth } from '../runtime/contracts';
import { respond } from './result';
import { requireAppSender } from './sender';

interface HubIpc {
  session: DesktopSession;
  rendererUrl: string;
  hub: {
    listTags(repository: unknown, page: unknown): Promise<unknown>;
    account(): string | null;
    login(username: unknown, token: unknown): Promise<string>;
    logout(): void;
    listRepositories(query: unknown, page: unknown): Promise<unknown>;
    listMyTags(repository: unknown, page: unknown): Promise<unknown>;
    credentials(repository: unknown): RegistryAuth;
  };
  hubLogin: {
    start(owner: number, onEvent: (event: { type: 'error'; detail: string } | Exclude<HubLoginEvent, { type: 'error' }>) => void): Promise<void>;
    cancel(owner: number): void;
  };
  hubReady?: () => Promise<void>;
}

/**
 * Docker Hub account IPC. Credential methods check the sender before reading
 * the in-memory session. Pulling still goes through the selected runtime so a
 * containerd profile never receives a Docker socket call.
 */
export function registerHubIpc({ session, rendererUrl, hub, hubLogin, hubReady = () => Promise.resolve() }: HubIpc): void {
  const sender = (event: Electron.IpcMainInvokeEvent) => requireAppSender(event, rendererUrl, 'Invalid Docker Hub IPC sender');
  ipcMain.handle(ipcChannels.hubListTags, (_event, repository: unknown, page: unknown) => respond(async () => {
    try {
      return await hub.listTags(repository, page);
    } catch (error) {
      throw new ColimaError('errorHubTags', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.hubAccount, (event) => respond(async () => {
    sender(event);
    await hubReady();
    return hub.account();
  }));
  ipcMain.handle(ipcChannels.hubLoginStart, (event) => respond(async () => {
    try {
      sender(event);
      await hubLogin.start(event.sender.id, (result) => {
        if (event.sender.isDestroyed()) return;
        if (result.type === 'error') {
          event.sender.send(ipcChannels.hubLoginEvent, { type: 'error', error: { key: 'errorHubLogin', parameters: { detail: result.detail } } });
        } else {
          event.sender.send(ipcChannels.hubLoginEvent, result);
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
  ipcMain.handle(ipcChannels.hubLoginCancel, (event) => respond(async () => {
    sender(event);
    hubLogin.cancel(event.sender.id);
  }));
  ipcMain.handle(ipcChannels.hubLoginToken, (event, username: unknown, token: unknown) => respond(async () => {
    try {
      sender(event);
      hubLogin.cancel(event.sender.id);
      return await hub.login(username, token);
    } catch (error) {
      throw new ColimaError('errorHubLogin', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.hubLogout, (event) => respond(async () => {
    sender(event);
    hub.logout();
  }));
  ipcMain.handle(ipcChannels.hubRepositories, (event, query: unknown, page: unknown) => respond(async () => {
    try {
      sender(event);
      return await hub.listRepositories(query, page);
    } catch (error) {
      throw new ColimaError('errorHubRepositories', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.hubMyTags, (event, repository: unknown, page: unknown) => respond(async () => {
    try {
      sender(event);
      return await hub.listMyTags(repository, page);
    } catch (error) {
      throw new ColimaError('errorHubTags', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.hubPull, (event, repository: unknown, tag: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    let secret = '';
    let started = false;
    try {
      sender(event);
      const credentials = hub.credentials(repository);
      secret = credentials.password;
      session.actionInProgress = true;
      started = true;
      await session.resources().pullHubImage(repository, tag, credentials, (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send(ipcChannels.hubPullProgress, progress);
      });
    } catch (error) {
      const detail = errorDetail(error);
      throw new ColimaError('errorHubPull', { detail: secret ? detail.replaceAll(secret, '[redacted]') : detail });
    } finally {
      if (started) session.actionInProgress = false;
    }
  }));
}
