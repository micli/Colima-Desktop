import { contextBridge, ipcRenderer } from 'electron';
import type { ColimaResult, ColimaSnapshot, DesktopBridge } from './types';

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(detail.replace(/^Error invoking remote method '[^']+': Error: /, ''));
  }
}

const desktop: DesktopBridge = {
  platform: process.platform,
  snapshot: () => invoke<ColimaResult<ColimaSnapshot>>('colima:snapshot'),
  perform: (action, profile) => invoke<ColimaResult<void>>('colima:perform', action, profile),
  setLocale: (locale) => invoke<void>('app:set-locale', locale),
  openInstallGuide: () => invoke<void>('app:open-install-guide')
};

contextBridge.exposeInMainWorld('desktop', desktop);
