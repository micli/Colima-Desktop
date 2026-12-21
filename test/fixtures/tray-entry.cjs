// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, Tray } = require('electron');

app.requestSingleInstanceLock = () => true;
let menu;
const setContextMenu = Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu = function (value) {
  menu = value;
  return setContextMenu.call(this, value);
};

async function waitFor(check, description) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${description}`);
}

require(path.join(process.env.COLIMA_TEST_BUILD_DIR || path.join(process.cwd(), 'out'), 'main', 'index.js'));

void (async () => {
  await app.whenReady();
  await waitFor(() => menu?.items[5]?.enabled, 'tray and stopped instance');
  const first = await waitFor(() => BrowserWindow.getAllWindows()[0], 'window');
  await waitFor(() => first.webContents.executeJavaScript('!!window.desktop && !!document.querySelector("#open-settings")'), 'renderer');
  await waitFor(() => first.webContents.executeJavaScript('document.querySelector("#total-count")?.textContent === "1"'), 'initial profile');
  await waitFor(() => menu.items[5].enabled, 'start action after initial profile');
  await first.webContents.executeJavaScript('window.testProfileSelection = window.desktop.selectProfile("missing"); void 0');
  await waitFor(() => !menu.items[5].enabled, 'disabled start action during profile selection');
  const profileSelection = await first.webContents.executeJavaScript('window.testProfileSelection');
  assert.equal(profileSelection.error.key, 'errorProfileMissing');
  await waitFor(() => menu.items[5].enabled, 'start action after failed profile selection');
  await first.webContents.executeJavaScript('window.desktop.setLocale("zh-CN")');
  assert.equal(menu.items[5].label, '启动默认实例');
  menu.items[8].click();
  await waitFor(() => first.webContents.executeJavaScript('document.querySelector(".about-dialog")?.matches(":modal")'), 'modal About window');
  const about = await first.webContents.executeJavaScript(`(() => {
    const dialog = document.querySelector('.about-dialog');
    const scroll = dialog.querySelector('.about-content');
    return {
      title: dialog.querySelector('h2').textContent,
      text: dialog.textContent,
      libraries: Array.from(dialog.querySelectorAll('tbody tr'), (row) => Array.from(row.cells, (cell) => cell.textContent)),
      scrollable: scroll.scrollHeight > scroll.clientHeight,
      focused: dialog.contains(document.activeElement)
    };
  })()`);
  assert.equal(about.title, '关于 Colima Desktop');
  assert.match(about.text, /Copyright \(c\) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot/);
  assert.match(about.text, /隐私说明/);
  assert.doesNotMatch(about.text, /草稿|审核/);
  assert.match(about.text, /GitHub/);
  assert.equal(about.focused, true);
  assert.equal(about.scrollable, true);
  const manifest = require(path.join(process.cwd(), 'package.json'));
  const lock = require(path.join(process.cwd(), 'package-lock.json'));
  assert.equal(await first.webContents.executeJavaScript('document.querySelector(".sidebar-version span").textContent'), manifest.version);
  const libraries = [...new Set([...Object.keys(manifest.dependencies), 'electron', 'tailwindcss'])]
    .map((name) => [name, lock.packages[`node_modules/${name}`].version, lock.packages[`node_modules/${name}`].license]);
  assert.deepEqual(about.libraries, libraries);
  assert.match(about.text, new RegExp(`版本 ${manifest.version.replaceAll('.', '\\.')}`));
  first.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  first.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await waitFor(() => first.webContents.executeJavaScript('!document.querySelector(".about-dialog")'), 'About window dismissal');
  if (process.platform === 'darwin') {
    const aboutItem = Menu.getApplicationMenu().items[0].submenu.items[0];
    assert.equal(aboutItem.label, '关于 Colima Desktop');
    aboutItem.click();
    await waitFor(() => first.webContents.executeJavaScript('document.querySelector(".about-dialog")?.matches(":modal")'), 'native About menu');
    await first.webContents.executeJavaScript('document.querySelector(".about-dialog button").click()');
    await waitFor(() => first.webContents.executeJavaScript('!document.querySelector(".about-dialog")'), 'native About close');
  }
  await first.webContents.executeJavaScript('document.querySelector("#open-settings").focus()');
  menu.items[8].click();
  await waitFor(() => first.webContents.executeJavaScript('document.querySelector(".about-dialog")?.matches(":modal")'), 'About from tray');
  await first.webContents.executeJavaScript('document.querySelector("#open-hub-account").focus()');
  assert.equal(await first.webContents.executeJavaScript('document.querySelector(".about-dialog").contains(document.activeElement)'), true);
  await first.webContents.executeJavaScript('document.querySelector(".about-dialog button").click()');
  await waitFor(() => first.webContents.executeJavaScript('document.activeElement?.id === "open-settings"'), 'About focus restoration');
  for (const [language, heading, excluded] of [
    ['en-US', 'Privacy notice', 'draft'],
    ['zh-TW', '隱私說明', '草稿']
  ]) {
    menu.items[3].click();
    await waitFor(() => first.webContents.executeJavaScript('!!document.querySelector("#language")'), 'language setting');
    await first.webContents.executeJavaScript(`(() => {
      const select = document.querySelector('#language');
      select.value = ${JSON.stringify(language)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(() => first.webContents.executeJavaScript(`document.documentElement.lang === ${JSON.stringify(language)}`), 'language change');
    await first.webContents.executeJavaScript('document.querySelector("#settings-close").click()');
    await waitFor(() => first.webContents.executeJavaScript('!document.querySelector("#settings-close")'), 'settings close');
    menu.items[8].click();
    const text = await waitFor(() => first.webContents.executeJavaScript('document.querySelector(".about-dialog")?.textContent'), 'translated About window');
    assert.ok(text.includes(heading));
    assert.ok(!text.toLowerCase().includes(excluded.toLowerCase()));
    assert.ok(text.includes('GitHub'));
    await first.webContents.executeJavaScript('document.querySelector(".about-dialog button").click()');
    await waitFor(() => first.webContents.executeJavaScript('!document.querySelector(".about-dialog")'), 'translated About close');
  }
  menu.items[3].click();
  await waitFor(() => first.webContents.executeJavaScript('!!document.querySelector("#language")'), 'language setting');
  await first.webContents.executeJavaScript(`(() => {
    const select = document.querySelector('#language');
    select.value = 'zh-CN';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(() => first.webContents.executeJavaScript('document.documentElement.lang === "zh-CN"'), 'language reset');
  await first.webContents.executeJavaScript('document.querySelector("#settings-close").click()');
  await waitFor(() => first.webContents.executeJavaScript('!document.querySelector("#settings-close")'), 'settings close');
  menu.items[3].click();
  await waitFor(() => first.webContents.executeJavaScript('!!document.querySelector("#language")'), 'settings');
  first.close();
  await waitFor(() => BrowserWindow.getAllWindows().length === 0, 'window close');
  assert.equal(app.isReady(), true);
  menu.items[8].click();
  const reopened = await waitFor(() => BrowserWindow.getAllWindows()[0], 'window reopening');
  await waitFor(() => reopened.webContents.executeJavaScript('document.querySelector(".about-dialog")?.matches(":modal")'), 'About after reopening');
  await reopened.webContents.executeJavaScript('document.querySelector(".about-dialog button").click()');
  menu.items[3].click();
  await waitFor(() => reopened.webContents.executeJavaScript('!!document.querySelector("#language")'), 'settings after reopening');
  await waitFor(() => menu.items[5].enabled, 'start action');
  menu.items[5].click();
  await waitFor(() => fs.existsSync(process.env.FAKE_COLIMA_LOG) &&
    fs.readFileSync(process.env.FAKE_COLIMA_LOG, 'utf8').includes('"start","--profile=default"'), 'start command');
  await waitFor(() => reopened.webContents.executeJavaScript(
    'document.querySelector(".operation-dialog")?.textContent.includes("Starting virtual machine")'
  ), 'tray operation progress');
  assert.equal(await reopened.webContents.executeJavaScript('document.querySelector(".app-content").inert'), true);
  reopened.close();
  await waitFor(() => BrowserWindow.getAllWindows().length === 0, 'window close during operation');
  menu.items[3].click();
  const duringOperation = await waitFor(() => BrowserWindow.getAllWindows()[0], 'window reopening during operation');
  await waitFor(() => duringOperation.webContents.executeJavaScript(
    'document.querySelector(".operation-dialog")?.textContent.includes("Starting virtual machine")'
  ), 'restored tray operation progress');
  menu.items[8].click();
  assert.equal(await duringOperation.webContents.executeJavaScript('!!document.querySelector(".about-dialog")'), false);
  await waitFor(() => duringOperation.webContents.executeJavaScript(
    'document.querySelector(".operation-dialog")?.textContent.includes("正在刷新状态") && document.querySelector(".app-content").inert'
  ), 'tray operation refresh');
  await waitFor(() => duringOperation.webContents.executeJavaScript(
    '!!document.querySelector(".app-content") && !document.querySelector(".app-content").inert'
  ), 'tray operation completion');
  await waitFor(() => duringOperation.webContents.executeJavaScript('document.querySelector(".about-dialog")?.matches(":modal")'), 'deferred About window');
  await duringOperation.webContents.executeJavaScript('document.querySelector(".about-dialog button").click()');
  console.log('TRAY_E2E_OK');
  menu.items[9].click();
})().catch((error) => {
  console.error(error);
  app.exit(1);
});
