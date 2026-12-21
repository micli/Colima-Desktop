// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { MenuItemConstructorOptions } from 'electron';
import { translate } from './i18n';
import type { TranslationKey } from './i18n';

export function menuTemplate(locale: unknown, actions: { about(): void }, platform: NodeJS.Platform = process.platform): MenuItemConstructorOptions[] {
  const item = (role: MenuItemConstructorOptions['role'], key: TranslationKey): MenuItemConstructorOptions => (
    { role, label: translate(locale, key) }
  );
  const separator = (): MenuItemConstructorOptions => ({ type: 'separator' });
  const isMac = platform === 'darwin';
  const menus: MenuItemConstructorOptions[] = [];

  if (isMac) {
    menus.push({
      label: 'Colima Desktop',
      submenu: [
        { label: translate(locale, 'menuAbout'), click: actions.about }, separator(),
        item('services', 'menuServices'), separator(),
        item('hide', 'menuHide'), item('hideOthers', 'menuHideOthers'), item('unhide', 'menuUnhide'),
        separator(), item('quit', 'menuQuit')
      ]
    });
  }
  menus.push(
    {
      label: translate(locale, 'menuFile'),
      submenu: [isMac ? item('close', 'menuClose') : item('quit', 'menuQuit')]
    },
    {
      label: translate(locale, 'menuEdit'),
      submenu: [
        item('undo', 'menuUndo'), item('redo', 'menuRedo'), separator(),
        item('cut', 'menuCut'), item('copy', 'menuCopy'), item('paste', 'menuPaste'),
        ...(isMac ? [item('pasteAndMatchStyle', 'menuPasteAndMatchStyle')] : []),
        item('delete', 'menuDelete'), item('selectAll', 'menuSelectAll')
      ]
    },
    {
      label: translate(locale, 'menuView'),
      submenu: [
        item('reload', 'menuReload'), item('forceReload', 'menuForceReload'),
        item('toggleDevTools', 'menuDeveloperTools'), separator(),
        item('resetZoom', 'menuResetZoom'), item('zoomIn', 'menuZoomIn'),
        item('zoomOut', 'menuZoomOut'), separator(), item('togglefullscreen', 'menuFullscreen')
      ]
    },
    {
      label: translate(locale, 'menuWindow'),
      submenu: [
        item('minimize', 'menuMinimize'), item('zoom', 'menuZoom'),
        ...(isMac ? [separator(), item('front', 'menuFront')] : [item('close', 'menuClose')])
      ]
    }
  );
  return menus;
}

