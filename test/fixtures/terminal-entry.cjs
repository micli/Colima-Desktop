// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, dialog, shell } = require('electron');

if (process.env.TEST_QUIT_ON_SIGUSR2 === '1') process.on('SIGUSR2', () => app.quit());
if (process.env.TEST_CLOSE_ON_SIGUSR1 === '1') process.on('SIGUSR1', () => BrowserWindow.getAllWindows()[0]?.close());
if (process.env.TEST_ERROR_BOX_LOG) {
  dialog.showErrorBox = (title, content) => fs.writeFileSync(process.env.TEST_ERROR_BOX_LOG, `${title}\n${content}`);
}
if (process.env.TEST_DOCKERFILE) {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [process.env.TEST_DOCKERFILE] });
}
app.requestSingleInstanceLock = () => true;
if (process.env.TEST_EXTERNAL_URL_LOG) {
  const log = process.env.TEST_EXTERNAL_URL_LOG;
  shell.openExternal = async (url) => {
    fs.writeFileSync(log, url);
    if (fs.existsSync(`${log}.fail`)) throw new Error('fixture browser failure');
  };
}
if (process.env.FAKE_CONTAINERD_TEST) require('./hub-tags-entry.cjs');
else require(process.env.COLIMA_TEST_MAIN_ENTRY || path.join(process.cwd(), 'out', 'main', 'index.js'));
