// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { App, BrowserWindow } from 'electron';

export function acquireSingleInstanceLock(app: Pick<App, 'getPath' | 'setPath' | 'requestSingleInstanceLock'>): boolean {
  const home = os.userInfo().homedir;
  const directory = process.platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support', 'colima-desktop')
    : path.join(home, '.config', 'colima-desktop');
  const userData = app.getPath('userData');
  fs.mkdirSync(directory, { recursive: true });

  // Electron scopes its lock to userData; use one stable location even for custom profiles.
  app.setPath('userData', directory);
  try {
    return app.requestSingleInstanceLock();
  } finally {
    app.setPath('userData', userData);
  }
}

export type WindowCloseAction = 'hide' | 'block' | 'close';

/**
 * The title-bar close button hides the window while the tray can show it again.
 * Quit still closes it. A stop-on-quit in progress must not hide or close it.
 */
export function windowCloseAction(quitting: boolean, stopping: boolean, hasTray: boolean): WindowCloseAction {
  if (stopping) return 'block';
  if (!quitting && hasTray) return 'hide';
  return 'close';
}

export function showOrCreateWindow(
  browserWindow: { getAllWindows(): Pick<BrowserWindow, 'isMinimized' | 'isVisible' | 'restore' | 'show' | 'focus'>[] },
  createWindow: () => void
): void {
  const window = browserWindow.getAllWindows()[0];
  if (!window) {
    createWindow();
    return;
  }
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
}

