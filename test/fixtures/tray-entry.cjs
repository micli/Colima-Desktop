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

function closeAbout(window) {
  return window.webContents.executeJavaScript('document.querySelector(".about-footer button").click()');
}

const defaultStartReady = '!![...document.querySelectorAll("#instance-rows tr")].find((row) => row.querySelector(".instance-name")?.textContent === "default")?.querySelector(".row-action:not(:disabled)")';
const startDefaultInstance = `(() => {
  const button = [...document.querySelectorAll('#instance-rows tr')].find((row) => row.querySelector('.instance-name')?.textContent === 'default')?.querySelector('.row-action');
  if (!button || button.disabled) return false;
  button.focus();
  button.click();
  return true;
})()`;

require(path.join(process.env.COLIMA_TEST_BUILD_DIR || path.join(process.cwd(), 'out'), 'main', 'index.js'));

void (async () => {
  await app.whenReady();
  await waitFor(() => menu?.items.length === 9, 'tray menu');
  const first = await waitFor(() => BrowserWindow.getAllWindows()[0], 'window');
  await waitFor(() => first.webContents.executeJavaScript('!!window.desktop && !!document.querySelector("#open-settings")'), 'renderer');
  await waitFor(() => first.webContents.executeJavaScript('document.querySelector("#total-count")?.textContent === "1"'), 'initial profile');
  await first.webContents.executeJavaScript('window.testProfileSelection = window.desktop.selectProfile("missing"); void 0');
  const profileSelection = await first.webContents.executeJavaScript('window.testProfileSelection');
  assert.equal(profileSelection.error.key, 'errorProfileMissing');
  await waitFor(() => first.webContents.executeJavaScript('!document.querySelector(".operation-dialog")'), 'profile selection finished');
  await first.webContents.executeJavaScript('window.desktop.setLocale("zh-CN")');
  menu.items[7].click();
  await waitFor(() => first.webContents.executeJavaScript('document.querySelector(".about-dialog")?.matches(":modal")'), 'modal About window');
  const about = await first.webContents.executeJavaScript(`(() => {
    const dialog = document.querySelector('.about-dialog');
    const tabs = [...dialog.querySelectorAll('[role="tab"]')];
    const visiblePanels = [...dialog.querySelectorAll('[role="tabpanel"]')].filter((panel) => panel.checkVisibility());
    return {
      title: dialog.querySelector('h2').textContent,
      tabLabels: tabs.map((tab) => tab.textContent),
      selected: tabs.filter((tab) => tab.getAttribute('aria-selected') === 'true').map((tab) => tab.id),
      focused: document.activeElement.id,
      visible: visiblePanels.map((panel) => panel.id),
      text: visiblePanels[0].innerText,
      repository: visiblePanels[0].querySelector('a')?.href,
      links: [...visiblePanels[0].querySelectorAll('a')].map((link) => link.href)
    };
  })()`);
  assert.equal(about.title, '关于 Colima Desktop');
  assert.deepEqual(about.tabLabels, ['基本信息', '第三方库', '隐私声明']);
  assert.deepEqual(about.selected, ['about-tab-basic']);
  assert.equal(about.focused, 'about-tab-basic');
  assert.deepEqual(about.visible, ['about-panel-basic']);
  assert.match(about.text, /Copyright \(c\) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot/);
  assert.equal(about.repository, 'https://github.com/micli/Colima-Desktop');
  assert.match(about.text, /用户手册/);
  assert.deepEqual(about.links, [
    'https://github.com/micli/Colima-Desktop',
    'https://github.com/micli/Colima-Desktop/blob/main/docs/user-manual.md',
    'https://github.com/micli/Colima-Desktop/blob/main/docs/user-manual.zh-CN.md'
  ]);
  const manifest = require(path.join(process.cwd(), 'package.json'));
  const lock = require(path.join(process.cwd(), 'package-lock.json'));
  assert.equal(await first.webContents.executeJavaScript('document.querySelector(".sidebar-version span").textContent'), manifest.version);
  assert.equal(await first.webContents.executeJavaScript(`(() => {
    const version = document.querySelector('.sidebar-version').getBoundingClientRect();
    const button = document.querySelector('#open-about').getBoundingClientRect();
    return button.height > 0 && button.top >= version.bottom;
  })()`), true);
  const libraries = [...new Set([...Object.keys(manifest.dependencies), 'electron', 'tailwindcss'])]
    .map((name) => [name, lock.packages[`node_modules/${name}`].version, lock.packages[`node_modules/${name}`].license]);
  assert.match(about.text, new RegExp(`版本 ${manifest.version.replaceAll('.', '\\.')}`));
  await first.webContents.executeJavaScript("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))");
  await waitFor(() => first.webContents.executeJavaScript(
    'document.activeElement.id === "about-tab-libraries" && document.activeElement.getAttribute("aria-selected") === "true"'
  ), 'About libraries tab via keyboard');
  const libraryPanel = await first.webContents.executeJavaScript(`(() => {
    const dialog = document.querySelector('.about-dialog');
    const panel = dialog.querySelector('#about-panel-libraries');
    const close = dialog.querySelector('.about-footer button');
    const button = close.getBoundingClientRect();
    return {
      visible: panel.checkVisibility() && !dialog.querySelector('#about-panel-basic').checkVisibility(),
      libraries: Array.from(panel.querySelectorAll('tbody tr'), (row) => Array.from(row.cells, (cell) => cell.textContent)),
      closeAtBottom: button.height > 0 && button.top >= panel.getBoundingClientRect().bottom &&
        button.bottom <= dialog.getBoundingClientRect().bottom
    };
  })()`);
  assert.equal(libraryPanel.visible, true);
  assert.deepEqual(libraryPanel.libraries, libraries);
  assert.equal(libraryPanel.closeAtBottom, true);
  await first.webContents.executeJavaScript('document.querySelector("#about-tab-privacy").click()');
  const privacy = await waitFor(() => first.webContents.executeJavaScript(`(() => {
    const panel = document.querySelector('#about-panel-privacy');
    if (!panel.checkVisibility() || document.querySelector('#about-panel-libraries').checkVisibility()) return null;
    const bullets = [...panel.querySelectorAll('ul > li')].filter((item) => {
      const style = getComputedStyle(item);
      return item.checkVisibility() && style.display === 'list-item' && style.listStyleType !== 'none';
    });
    return { text: panel.innerText, bulletCount: bullets.length };
  })()`), 'About privacy tab via click');
  assert.equal(privacy.bulletCount, 4);
  assert.match(privacy.text, /当前版本未实现应用自身的遥测/);
  assert.doesNotMatch(privacy.text, /草稿|审核/);
  first.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  first.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  await waitFor(() => first.webContents.executeJavaScript('!document.querySelector(".about-dialog")'), 'About window dismissal');
  if (process.platform === 'darwin') {
    const aboutItem = Menu.getApplicationMenu().items[0].submenu.items[0];
    assert.equal(aboutItem.label, '关于 Colima Desktop');
    aboutItem.click();
    await waitFor(() => first.webContents.executeJavaScript('document.querySelector(".about-dialog")?.matches(":modal")'), 'native About menu');
    await closeAbout(first);
    await waitFor(() => first.webContents.executeJavaScript('!document.querySelector(".about-dialog")'), 'native About close');
  }
  await first.webContents.executeJavaScript(`(() => {
    const button = document.querySelector('#open-about');
    button.focus();
    button.click();
  })()`);
  await waitFor(() => first.webContents.executeJavaScript('document.querySelector(".about-dialog")?.matches(":modal")'), 'About from sidebar');
  await first.webContents.executeJavaScript('document.querySelector("#open-hub-account").focus()');
  assert.equal(await first.webContents.executeJavaScript('document.querySelector(".about-dialog").contains(document.activeElement)'), true);
  await closeAbout(first);
  await waitFor(() => first.webContents.executeJavaScript('document.activeElement?.id === "open-about"'), 'About focus restoration');
  for (const [language, heading, excluded] of [
    ['en-US', 'Privacy notice', 'draft'],
    ['zh-TW', '隱私聲明', '草稿']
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
    menu.items[7].click();
    const text = await waitFor(() => first.webContents.executeJavaScript('document.querySelector(".about-dialog")?.textContent'), 'translated About window');
    assert.ok(text.includes(heading));
    assert.ok(!text.toLowerCase().includes(excluded.toLowerCase()));
    assert.ok(text.includes('GitHub'));
    await closeAbout(first);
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
  await waitFor(() => !first.isDestroyed() && !first.isVisible(), 'window hidden');
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  assert.equal(app.isReady(), true);
  menu.items[7].click();
  await waitFor(() => first.isVisible(), 'hidden window shown');
  const reopened = first;
  await waitFor(() => reopened.webContents.executeJavaScript('document.querySelector(".about-dialog")?.matches(":modal")'), 'About after reopening');
  await closeAbout(reopened);
  menu.items[3].click();
  await waitFor(() => reopened.webContents.executeJavaScript('!!document.querySelector("#language")'), 'settings after reopening');
  await reopened.webContents.executeJavaScript('document.querySelector("#settings-close").click()');
  await waitFor(() => reopened.webContents.executeJavaScript('!document.querySelector("#settings-close")'), 'settings closed before start');
  await waitFor(() => reopened.webContents.executeJavaScript(defaultStartReady), 'default start action');
  await reopened.webContents.executeJavaScript(startDefaultInstance);
  await waitFor(() => fs.existsSync(process.env.FAKE_COLIMA_LOG) &&
    fs.readFileSync(process.env.FAKE_COLIMA_LOG, 'utf8').includes('"start","--profile=default"'), 'start command');
  await waitFor(() => reopened.webContents.executeJavaScript(
    'document.querySelector(".operation-dialog")?.textContent.includes("Starting virtual machine")'
  ), 'tray operation progress');
  assert.equal(await reopened.webContents.executeJavaScript('document.querySelector(".app-content").inert'), true);
  reopened.close();
  await waitFor(() => !reopened.isDestroyed() && !reopened.isVisible(), 'window hidden during operation');
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  menu.items[3].click();
  await waitFor(() => reopened.isVisible(), 'hidden window shown during operation');
  const duringOperation = reopened;
  await waitFor(() => duringOperation.webContents.executeJavaScript(
    'document.querySelector(".operation-dialog")?.textContent.includes("Starting virtual machine")'
  ), 'restored tray operation progress');
  menu.items[7].click();
  assert.equal(await duringOperation.webContents.executeJavaScript('!!document.querySelector(".about-dialog")'), false);
  await waitFor(() => duringOperation.webContents.executeJavaScript(
    'document.querySelector(".operation-dialog")?.textContent.includes("正在刷新状态") && document.querySelector(".app-content").inert'
  ), 'tray operation refresh');
  await waitFor(() => duringOperation.webContents.executeJavaScript(
    '!!document.querySelector(".app-content") && !document.querySelector(".app-content").inert'
  ), 'tray operation completion');
  await waitFor(() => duringOperation.webContents.executeJavaScript('document.querySelector(".about-dialog")?.matches(":modal")'), 'deferred About window');
  await closeAbout(duringOperation);
  await duringOperation.webContents.executeJavaScript('document.querySelector("#settings-close")?.click()');
  await waitFor(() => duringOperation.webContents.executeJavaScript(
    `!!document.querySelector(".app-layout:not([hidden])") && ${defaultStartReady}`
  ), 'instance page ready');
  const headingTop = () => duringOperation.webContents.executeJavaScript('document.querySelector(".page-heading").getBoundingClientRect().top');
  const initialHeadingTop = await headingTop();
  await duringOperation.webContents.executeJavaScript(startDefaultInstance);
  await waitFor(() => duringOperation.webContents.executeJavaScript(
    'document.querySelector("#notice:not([hidden])")?.textContent.includes("default 已启动。") && !document.querySelector(".app-content").inert'
  ), 'visible start confirmation');
  assert.equal(await headingTop(), initialHeadingTop);
  await waitFor(() => duringOperation.webContents.executeJavaScript('document.querySelector("#notice").hidden'), 'start confirmation expires');
  assert.equal(await headingTop(), initialHeadingTop);
  console.log('TRAY_E2E_OK');
  menu.items[8].click();
})().catch((error) => {
  console.error(error);
  app.exit(1);
});
