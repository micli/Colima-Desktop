// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { createColima } from '../services/colimaService';
import type { ColimaInstallProgress, ColimaInstallResult } from '../../types';
import type { Locale } from '../../i18n';
import type { DesktopSession } from '../session';
import { registerAppIpc } from './app';
import { registerBuildIpc } from './builds';
import { registerColimaIpc } from './colima';
import { registerHubIpc } from './hub';
import { registerResourceIpc } from './resources';
import { registerStreamIpc } from './streams';

/**
 * Registers every preload channel. Called only after this process owns the
 * single-instance lock, so a second launch cannot bind the same handlers.
 */
export function registerIpc(deps: {
  session: DesktopSession;
  rendererUrl: string;
  locale(): Locale;
  setLocale(value: unknown): void;
  updateTray(): void;
  refreshTray(): Promise<void>;
  colima: ReturnType<typeof createColima>;
  installer: { install(progress: (progress: ColimaInstallProgress) => void): Promise<ColimaInstallResult> };
  hub: Parameters<typeof registerHubIpc>[0]['hub'] & Parameters<typeof registerResourceIpc>[0]['hub'];
  hubLogin: Parameters<typeof registerHubIpc>[0]['hubLogin'];
  hubReady?: () => Promise<void>;
  builds: Parameters<typeof registerBuildIpc>[0]['builds'];
  containerdBuilds: Parameters<typeof registerBuildIpc>[0]['containerdBuilds'];
  preferences: Parameters<typeof registerBuildIpc>[0]['preferences'] & Parameters<typeof registerAppIpc>[0]['preferences'];
  terminals: Parameters<typeof registerStreamIpc>[0]['terminals'];
  containerLogs: Parameters<typeof registerStreamIpc>[0]['containerLogs'];
  quitHandler: { isStopping(): boolean };
  buildFiles: Map<number, { profile: string; file: string }>;
  buildControllers: Map<number, AbortController>;
}): void {
  registerStreamIpc(deps);
  registerColimaIpc(deps);
  registerResourceIpc(deps);
  registerHubIpc(deps);
  registerBuildIpc(deps);
  registerAppIpc(deps);
}
