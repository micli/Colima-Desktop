const { translate } = require('./i18n');

function menuTemplate(locale, platform = process.platform) {
  const item = (role, key) => ({ role, label: translate(locale, key) });
  const separator = () => ({ type: 'separator' });
  const isMac = platform === 'darwin';
  const menus = [];

  if (isMac) {
    menus.push({
      label: 'Colima Desktop',
      submenu: [
        item('about', 'menuAbout'), separator(),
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

module.exports = { menuTemplate };
