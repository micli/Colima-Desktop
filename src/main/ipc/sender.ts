// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { IpcMainInvokeEvent } from 'electron';

/**
 * Accepts an IPC invoke only from this app's main frame.
 * Terminals, logs, Hub credentials, builds, and file dialogs all use this
 * check. A mismatched URL means the renderer navigated or a subframe called
 * into the bridge; either case must not receive a session.
 */
export function requireAppSender(event: IpcMainInvokeEvent, rendererUrl: string, reason: string): number {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || frame.url !== rendererUrl) {
    throw new Error(reason);
  }
  return event.sender.id;
}
