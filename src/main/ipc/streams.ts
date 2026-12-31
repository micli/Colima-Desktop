// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { ipcChannels } from '../../ipcChannels';
import { ColimaError, createColima } from '../services/colimaService';
import { containerdShellArgs } from '../services/containerdService';
import { containerdLogSource } from '../services/containerdLogs';
import { errorDetail } from '../../errors';
import type { DesktopSession } from '../session';
import { respond } from './result';
import { requireAppSender } from './sender';

interface StreamIpc {
  session: DesktopSession;
  rendererUrl: string;
  colima: ReturnType<typeof createColima>;
  terminals: {
    start(owner: number, id: unknown, target: unknown, size: unknown, emit: (message: unknown) => void, command?: { file: string; args: string[]; env: NodeJS.ProcessEnv }): void;
    write(owner: number, id: unknown, data: unknown): void;
    resize(owner: number, id: unknown, size: unknown): void;
    resume(owner: number, id: unknown): void;
    close(owner: number, id: unknown): void;
  };
  containerLogs: {
    start(owner: number, id: unknown, target: unknown, emit: (message: unknown) => void, source?: ReturnType<typeof containerdLogSource>): void;
    resume(owner: number, id: unknown): void;
    previous(owner: number, id: unknown, cursor: unknown): Promise<unknown>;
    close(owner: number, id: unknown): void;
  };
}

/**
 * Terminal and log streams. Each stream is owned by the webContents that
 * opened it and keeps the runtime captured at start. A profile switch does
 * not retarget an open terminal; the next start reads the session again.
 */
export function registerStreamIpc(deps: StreamIpc): void {
  const { session, rendererUrl, colima, terminals, containerLogs } = deps;

  function terminalRequest(event: IpcMainInvokeEvent, operation: (owner: number) => void | Promise<void>): Promise<import('../../types').ColimaResult<void>> {
    return respond(async () => {
      try {
        requireAppSender(event, rendererUrl, 'Invalid terminal IPC sender');
        await operation(event.sender.id);
      } catch (error) {
        throw new ColimaError('errorTerminal', { detail: errorDetail(error) });
      }
    });
  }

  function logRequest<T>(event: IpcMainInvokeEvent, operation: (owner: number) => T | Promise<T>): Promise<import('../../types').ColimaResult<T>> {
    return respond(async () => {
      try {
        requireAppSender(event, rendererUrl, 'Invalid log IPC sender');
        return await operation(event.sender.id);
      } catch (error) {
        throw new ColimaError('errorContainerLogs', { detail: errorDetail(error) });
      }
    });
  }

  ipcMain.handle(ipcChannels.terminalStart, (event, id: unknown, target: unknown, size: unknown) =>
    terminalRequest(event, async (owner) => {
      let command: Awaited<ReturnType<typeof colima.nerdctlCommand>> | undefined;
      if (target && typeof target === 'object' && 'kind' in target && target.kind === 'container') {
        const profile = session.profile;
        if (!('profile' in target) || target.profile !== profile || !('containerId' in target)) throw new Error('Invalid container terminal target or selected instance changed');
        if (session.runtime === 'containerd') {
          const frame = event.senderFrame;
          command = await colima.nerdctlCommand(profile, containerdShellArgs(target.containerId));
          if (event.sender.isDestroyed() || !frame || frame !== event.senderFrame || frame !== event.sender.mainFrame || frame.url !== rendererUrl) {
            throw new Error('The terminal window changed');
          }
          if (session.profile !== profile || session.runtime !== 'containerd') throw new Error('The selected instance changed');
        } else session.requireDocker();
      }
      terminals.start(owner, id, target, size, (message) => {
        if (!event.sender.isDestroyed()) event.sender.send(ipcChannels.terminalEvent, message);
      }, command);
    })
  );
  ipcMain.handle(ipcChannels.terminalWrite, (event, id: unknown, data: unknown) =>
    terminalRequest(event, (owner) => terminals.write(owner, id, data))
  );
  ipcMain.handle(ipcChannels.terminalResize, (event, id: unknown, size: unknown) =>
    terminalRequest(event, (owner) => terminals.resize(owner, id, size))
  );
  ipcMain.handle(ipcChannels.terminalResume, (event, id: unknown) =>
    terminalRequest(event, (owner) => terminals.resume(owner, id))
  );
  ipcMain.handle(ipcChannels.terminalClose, (event, id: unknown) =>
    terminalRequest(event, (owner) => terminals.close(owner, id))
  );
  ipcMain.handle(ipcChannels.logsStart, (event, id: unknown, target: unknown) =>
    logRequest(event, (owner) => {
      const source = session.runtime === 'containerd' ? containerdLogSource(colima, session.profile, target) : undefined;
      if (!source) session.requireDocker();
      return containerLogs.start(owner, id, target, (message) => {
        if (!event.sender.isDestroyed()) event.sender.send(ipcChannels.logsEvent, message);
      }, source);
    })
  );
  ipcMain.handle(ipcChannels.logsResume, (event, id: unknown) =>
    logRequest(event, (owner) => containerLogs.resume(owner, id))
  );
  ipcMain.handle(ipcChannels.logsPrevious, (event, id: unknown, cursor: unknown) =>
    logRequest(event, (owner) => containerLogs.previous(owner, id, cursor))
  );
  ipcMain.handle(ipcChannels.logsClose, (event, id: unknown) =>
    logRequest(event, (owner) => containerLogs.close(owner, id))
  );
}
