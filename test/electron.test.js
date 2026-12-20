const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.join(__dirname, '..');

async function waitFor(check, description, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
}

async function connectToWindow(child, getOutput) {
  const address = await waitFor(() => {
    const match = getOutput().match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
    if (match) return `http://127.0.0.1:${match[1]}`;
    if (child.exitCode !== null) throw new Error(`Electron exited: ${getOutput()}`);
    return null;
  }, 'Electron debugger');
  const target = await waitFor(async () => {
    const targets = await (await fetch(`${address}/json/list`)).json();
    return targets.find((item) => item.type === 'page' && item.url.startsWith('file:'));
  }, 'Electron window');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 0;
  function send(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const listener = (event) => {
        const result = JSON.parse(event.data);
        if (result.id !== id) return;
        socket.removeEventListener('message', listener);
        if (result.error) reject(new Error(JSON.stringify(result)));
        else resolve(result.result);
      };
      socket.addEventListener('message', listener);
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result));
    return result.result.value;
  }
  return { address, socket, evaluate, send };
}

test('Electron persists languages and rejects a second instance', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-desktop-e2e-'));
  const children = [];
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.close();
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
    await Promise.all(children.map(waitForExit));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function launch({ debug = false, fail = false, profile = directory } = {}) {
    const args = ['.', `--user-data-dir=${profile}`];
    if (debug) args.push('--remote-debugging-port=0');
    const environment = {
      ...process.env,
      PATH: `${path.join(__dirname, 'fixtures')}${path.delimiter}${process.env.PATH}`,
      FAKE_COLIMA_LIST: '{"name":"default","status":"Stopped","cpus":2}\n'
    };
    delete environment.FAKE_COLIMA_ERROR;
    delete environment.FAKE_COLIMA_LOG;
    if (fail) environment.FAKE_COLIMA_ERROR = 'fixture failure';
    const child = spawn(require('electron'), args, { cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (data) => { output += data.toString(); });
    child.stderr.on('data', (data) => { output += data.toString(); });
    children.push(child);
    return { child, output: () => output };
  }

  const primary = launch({ debug: true });
  const first = await connectToWindow(primary.child, primary.output);
  sockets.push(first.socket);
  await waitFor(async () => (await first.evaluate("document.querySelector('#total-count')?.textContent")) === '1', 'instance list');

  for (const [locale, heading, status] of [
    ['zh-CN', '实例', '已停止'],
    ['en-US', 'Instances', 'Stopped'],
    ['zh-TW', '執行個體', '已停止']
  ]) {
    const result = await first.evaluate(`(() => {
      const select = document.querySelector('#language');
      select.value = ${JSON.stringify(locale)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return JSON.stringify({
        language: document.documentElement?.lang || '',
        heading: document.querySelector('h1').textContent,
        row: document.querySelector('#instance-rows').textContent,
        stored: localStorage.getItem('colima-desktop-language')
      });
    })()`);
    const state = JSON.parse(result);
    assert.equal(state.language, locale);
    assert.equal(state.heading, heading);
    assert.match(state.row, new RegExp(status));
    assert.equal(state.stored, locale);
    assert.equal(await first.evaluate(`window.desktop.setLocale(${JSON.stringify(locale)}).then(() => 'ok')`), 'ok');
  }

  await first.evaluate("document.querySelector('#start-default').click()");
  await waitFor(async () => (
    (await first.evaluate("document.querySelector('#notice').textContent")).includes('default 已啟動。')
  ), 'localized start notice');
  const translatedNotice = await first.evaluate(`(() => {
    const select = document.querySelector('#language');
    select.value = 'en-US';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return document.querySelector('#notice').textContent;
  })()`);
  assert.equal(translatedNotice, 'default started.');
  await first.evaluate(`(() => {
    const select = document.querySelector('#language');
    select.value = 'zh-TW';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);

  const second = launch({ profile: path.join(directory, 'other-profile') });
  const exit = await waitFor(() => (
    second.child.exitCode !== null || second.child.signalCode !== null
      ? { code: second.child.exitCode, signal: second.child.signalCode }
      : null
  ), 'second instance to exit', 10_000);
  assert.equal(exit.code, 0, second.output());
  assert.equal(primary.child.exitCode, null, primary.output());
  const targets = await (await fetch(`${first.address}/json/list`)).json();
  assert.equal(targets.filter((item) => item.type === 'page' && item.url.startsWith('file:')).length, 1);

  if (process.platform === 'darwin') {
    await first.send('Page.close');
    await waitFor(async () => {
      const current = await (await fetch(`${first.address}/json/list`)).json();
      return current.every((item) => item.type !== 'page');
    }, 'window to close');
    const reopen = launch({ profile: path.join(directory, 'third-profile') });
    await waitFor(() => reopen.child.exitCode !== null, 'additional instance to exit');
    assert.equal(reopen.child.exitCode, 0, reopen.output());
    const reopened = await connectToWindow(primary.child, primary.output);
    sockets.push(reopened.socket);
    await waitFor(async () => (await reopened.evaluate("document.querySelector('h1')?.textContent")) === '執行個體', 'window to reopen');
  }

  first.socket.close();
  primary.child.kill('SIGTERM');
  await waitForExit(primary.child);

  const restarted = launch({ debug: true, fail: true });
  const again = await connectToWindow(restarted.child, restarted.output);
  sockets.push(again.socket);
  const persisted = await waitFor(async () => {
    const result = await again.evaluate(`JSON.stringify({
      language: document.documentElement?.lang || '',
      error: document.querySelector('#error-text')?.textContent || ''
    })`);
    const state = JSON.parse(result);
    return state.error.includes('fixture failure') && state;
  }, 'localized Colima error');
  assert.equal(persisted.language, 'zh-TW');
  assert.match(persisted.error, /Colima 命令執行失敗/);
  const englishError = await again.evaluate(`(() => {
    const select = document.querySelector('#language');
    select.value = 'en-US';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return document.querySelector('#error-text').textContent;
  })()`);
  assert.match(englishError, /Colima command failed: fixture failure/);
});
