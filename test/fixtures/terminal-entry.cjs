// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const fs = require('node:fs');
const path = require('node:path');
const { app, shell } = require('electron');

if (process.env.TEST_QUIT_ON_SIGUSR2 === '1') process.on('SIGUSR2', () => app.quit());
app.requestSingleInstanceLock = () => true;
if (process.env.TEST_EXTERNAL_URL_LOG) {
  const log = process.env.TEST_EXTERNAL_URL_LOG;
  shell.openExternal = async (url) => {
    fs.writeFileSync(log, url);
    if (fs.existsSync(`${log}.fail`)) throw new Error('fixture browser failure');
  };
}
require(process.env.COLIMA_TEST_MAIN_ENTRY || path.join(process.cwd(), 'out', 'main', 'index.js'));
