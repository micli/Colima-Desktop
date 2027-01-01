// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import { ipcChannels } from '../../ipcChannels';
import { ColimaError } from '../services/colimaService';
import { translate } from '../../i18n';
import type { Locale } from '../../i18n';
import type { ColimaGuide } from '../../types';
import { isUserManualLanguage, userManualUrls } from '../../userManuals';
import { respond } from './result';
import { requireAppSender } from './sender';

const installUrl = 'https://github.com/abiosoft/colima/blob/main/docs/INSTALL.md';
const projectRepositoryUrl = 'https://github.com/micli/Colima-Desktop';
const dockerEngineDocsUrl = 'https://docs.docker.com/reference/cli/dockerd/#daemon-configuration-file';
const colimaGuideUrls: Record<ColimaGuide, string> = {
  profiles: 'https://colima.run/docs/profiles/',
  configuration: 'https://colima.run/docs/configuration/',
  runtimes: 'https://colima.run/docs/runtimes/',
  faq: 'https://colima.run/docs/faq/'
};

interface AppIpc {
  rendererUrl: string;
  locale(): Locale;
  setLocale(value: unknown): void;
  preferences: {
    getStopOnQuit(): boolean;
    setStopOnQuit(enabled: unknown): boolean;
  };
  quitHandler: { isStopping(): boolean };
}

/**
 * Application preferences and external documentation. These handlers do not
 * touch a Colima profile. Login-at-startup is macOS packaged-app only; other
 * platforms get null rather than a stored imitation of the system setting.
 */
export function registerAppIpc(deps: AppIpc): void {
  ipcMain.handle(ipcChannels.chooseDirectory, (event) => respond(async () => {
    requireAppSender(event, deps.rendererUrl, 'Invalid directory dialog sender');
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner) throw new Error('Directory dialog window is unavailable');
    const result = await dialog.showOpenDialog(owner, {
      title: translate(deps.locale(), 'chooseMountPath'),
      properties: ['openDirectory']
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  }));
  ipcMain.handle(ipcChannels.openInstallGuide, () => shell.openExternal(installUrl));
  ipcMain.handle(ipcChannels.openProjectRepository, () => shell.openExternal(projectRepositoryUrl));
  ipcMain.handle(ipcChannels.openUserManual, (_event, language: unknown) => {
    if (!isUserManualLanguage(language)) throw new Error('Unsupported user manual');
    return shell.openExternal(userManualUrls[language]);
  });
  ipcMain.handle(ipcChannels.openColimaGuide, (_event, guide: unknown) => {
    if (guide !== 'profiles' && guide !== 'configuration' && guide !== 'runtimes' && guide !== 'faq') {
      throw new Error('Unsupported Colima guide');
    }
    return shell.openExternal(colimaGuideUrls[guide]);
  });
  ipcMain.handle(ipcChannels.openDockerEngineDocs, () => shell.openExternal(dockerEngineDocsUrl));
  ipcMain.handle(ipcChannels.setLocale, (_event, locale: unknown) => deps.setLocale(locale));
  ipcMain.handle(ipcChannels.getLoginAtStartup, () => respond(async () =>
    process.platform === 'darwin' && app.isPackaged ? app.getLoginItemSettings().openAtLogin : null
  ));
  ipcMain.handle(ipcChannels.setLoginAtStartup, (_event, enabled: unknown) => respond(async () => {
    if (process.platform !== 'darwin' || !app.isPackaged || typeof enabled !== 'boolean') {
      throw new Error('Login startup is unavailable');
    }
    app.setLoginItemSettings({ openAtLogin: enabled });
    const actual = app.getLoginItemSettings().openAtLogin;
    if (actual !== enabled) throw new Error('The system did not apply the login startup setting');
    return actual;
  }));
  ipcMain.handle(ipcChannels.getStopOnQuit, () => respond(async () => deps.preferences.getStopOnQuit()));
  ipcMain.handle(ipcChannels.setStopOnQuit, (_event, enabled: unknown) => respond(async () => {
    if (deps.quitHandler.isStopping()) throw new ColimaError('errorBusy');
    return deps.preferences.setStopOnQuit(enabled);
  }));
  ipcMain.handle(ipcChannels.setTheme, (_event, theme: unknown) => {
    if (theme !== 'system' && theme !== 'light' && theme !== 'dark') throw new Error('Invalid theme');
    nativeTheme.themeSource = theme;
  });
}
