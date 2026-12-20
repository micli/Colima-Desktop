const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, ...args) {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    throw new Error(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
  }
}

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  snapshot: () => invoke('colima:snapshot'),
  perform: (action, profile) => invoke('colima:perform', action, profile),
  openInstallGuide: () => invoke('app:open-install-guide')
});
