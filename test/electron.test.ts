// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'yaml';
import { defaultRegistryMirrors } from '../src/registryMirrors';
import { resolveLocale, translate } from '../src/i18n';

const root = process.env.COLIMA_TEST_ROOT || path.resolve(__dirname, '../../..');

function stubInstanceDependencies(directory: string, ...extra: string[]) {
  for (const command of ['lima', 'limactl', 'qemu-img', 'qemu-system-aarch64', 'qemu-system-x86_64', ...extra]) {
    fs.symlinkSync(process.execPath, path.join(directory, command));
  }
}

interface DebugTarget {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

interface ProtocolResponse<T> {
  id?: number;
  error?: unknown;
  result?: T;
}

interface UiSnapshot {
  language: string;
  heading: string;
  row: string;
  stored: string | null;
}

function isDebugTarget(value: unknown): value is DebugTarget {
  return typeof value === 'object' && value !== null &&
    'type' in value && typeof value.type === 'string' &&
    'url' in value && typeof value.url === 'string' &&
    'webSocketDebuggerUrl' in value && typeof value.webSocketDebuggerUrl === 'string';
}

async function getTargets(address: string): Promise<DebugTarget[]> {
  const result: unknown = await (await fetch(`${address}/json/list`)).json();
  if (!Array.isArray(result)) throw new Error('Invalid Electron debugger target list');
  return result.filter(isDebugTarget);
}

async function waitFor<T>(check: () => T | null | false | undefined | Promise<T | null | false | undefined>, description: string, timeout = 15_000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

function waitForExit(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
}

async function connectToWindow(child: ChildProcess, getOutput: () => string) {
  const address = await waitFor(() => {
    const match = getOutput().match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
    if (match) return `http://127.0.0.1:${match[1]}`;
    if (child.exitCode !== null) throw new Error(`Electron exited: ${getOutput()}`);
    return null;
  }, 'Electron debugger');
  const target = await waitFor(async () => {
    const targets = await getTargets(address);
    return targets.find((item) => item.type === 'page' && item.url.startsWith('file:'));
  }, 'Electron window');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 0;
  function send<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const listener = (event: MessageEvent) => {
        const result: ProtocolResponse<T> = JSON.parse(String(event.data));
        if (result.id !== id) return;
        socket.removeEventListener('message', listener);
        if (result.error || result.result === undefined) reject(new Error(JSON.stringify(result)));
        else resolve(result.result);
      };
      socket.addEventListener('message', listener);
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate<T = unknown>(expression: string): Promise<T> {
    const result = await send<{ exceptionDetails?: unknown; result: { value: T } }>(
      'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }
    );
    if (result.exceptionDetails) throw new Error(JSON.stringify(result));
    return result.result.value;
  }
  return { address, socket, evaluate, send };
}

async function changeLanguage(window: Awaited<ReturnType<typeof connectToWindow>>, locale: string): Promise<void> {
  await window.evaluate("document.querySelector('#open-settings').click()");
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('#language')"), 'language setting');
  await window.evaluate(`(() => {
    const select = document.querySelector('#language');
    select.value = ${JSON.stringify(locale)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(async () => (await window.evaluate('document.documentElement.lang')) === locale, 'language change');
  await window.evaluate("document.querySelector('#settings-close').click()");
}

async function openContainerMenu(window: Awaited<ReturnType<typeof connectToWindow>>, name: string): Promise<void> {
  const label = `More actions for ${name}`;
  await window.evaluate(`document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)}).click()`);
  await waitFor(() => window.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(`[role="menu"][aria-label="${label}"]`)})`), 'container action menu');
}

async function chooseContainerMenuAction(window: Awaited<ReturnType<typeof connectToWindow>>, name: string, action: string): Promise<void> {
  await openContainerMenu(window, name);
  await window.evaluate(`document.querySelector(${JSON.stringify(`.container-action-popup [data-action="${action}"]`)}).click()`);
}

async function assertFixedWindowLayout(window: Awaited<ReturnType<typeof connectToWindow>>): Promise<void> {
  await window.send('Emulation.setDeviceMetricsOverride', {
    width: 1024, height: 680, deviceScaleFactor: 1, mobile: false
  });
  const layout = await window.evaluate<{
    contentScrollTop: number;
    documentScrollTop: number;
    headerTop: number;
    footerBottom: number;
    viewportHeight: number;
  }>(`new Promise((resolve) => {
    const content = document.querySelector('.main-content');
    content.scrollTop = content.scrollHeight;
    window.scrollTo(0, document.documentElement.scrollHeight);
    requestAnimationFrame(() => resolve({
      contentScrollTop: content.scrollTop,
      documentScrollTop: document.scrollingElement.scrollTop,
      headerTop: document.querySelector('.topbar').getBoundingClientRect().top,
      footerBottom: document.querySelector('.statusbar').getBoundingClientRect().bottom,
      viewportHeight: window.innerHeight
    }));
  })`);
  await window.evaluate("document.querySelector('.main-content').scrollTop = 0; window.scrollTo(0, 0)");
  await window.send('Emulation.clearDeviceMetricsOverride');
  assert.ok(layout.contentScrollTop > 0, 'main content should scroll');
  assert.equal(layout.documentScrollTop, 0, 'window should not scroll');
  assert.equal(layout.headerTop, 0, 'title bar should remain visible');
  assert.equal(layout.footerBottom, layout.viewportHeight, 'status bar should remain visible');
}

async function assertFixedTextarea(window: Awaited<ReturnType<typeof connectToWindow>>, selector: string): Promise<void> {
  const result = await window.evaluate<{ resize: string; scrollable: boolean; initial: number[]; filled: number[] }>(`(() => {
    const textarea = document.querySelector(${JSON.stringify(selector)});
    const value = textarea.value;
    const bounds = () => {
      const rect = textarea.getBoundingClientRect();
      return [rect.width, rect.height];
    };
    const initial = bounds();
    textarea.value = 'Long line of text\\n'.repeat(100);
    textarea.scrollTop = textarea.scrollHeight;
    const scrollable = textarea.scrollTop > 0;
    const filled = bounds();
    const resize = getComputedStyle(textarea).resize;
    textarea.value = value;
    textarea.scrollTop = 0;
    return { resize, scrollable, initial, filled };
  })()`);
  assert.equal(result.resize, 'none', `${selector} must not be manually resizable`);
  assert.deepEqual(result.filled, result.initial);
  assert.equal(result.scrollable, true, `${selector} must allow scrolling through long content`);
}

async function assertContainerActionsVisible(window: Awaited<ReturnType<typeof connectToWindow>>): Promise<void> {
  for (const width of [1440, 1024]) {
    await window.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    for (const scroll of [0, 100000]) {
      const layout = await window.evaluate<{
        clientWidth: number; scrollWidth: number; scrollLeft: number; actionCount: number; visible: boolean;
      }>(`new Promise((resolve) => {
        const table = document.querySelector('#containers .table-container');
        table.scrollLeft = ${scroll};
        requestAnimationFrame(() => {
          const bounds = table.getBoundingClientRect();
          const controls = [...document.querySelectorAll('#container-rows .actions-column button')];
          resolve({
            clientWidth: table.clientWidth, scrollWidth: table.scrollWidth, scrollLeft: table.scrollLeft,
            actionCount: controls.length,
            visible: controls.every((control) => {
              const rect = control.getBoundingClientRect();
              const cell = control.closest('.actions-column').getBoundingClientRect();
              return rect.left >= Math.max(bounds.left, cell.left) - 1 &&
                rect.right <= Math.min(bounds.right, cell.right, window.innerWidth) + 1;
            })
          });
        });
      })`);
      assert.ok(layout.actionCount > 0 && layout.visible, `actions must stay visible at ${width}px and scroll ${scroll}`);
      if (width === 1440) assert.ok(layout.scrollWidth <= layout.clientWidth + 1, 'default table should fit at 1440px');
      if (width === 1024 && scroll > 0) assert.ok(layout.scrollLeft > 0, 'narrow table should allow horizontal scrolling');
    }
  }
  await window.send('Emulation.clearDeviceMetricsOverride');
  await window.evaluate(`new Promise((resolve) => {
    document.querySelector('#containers .table-container').scrollLeft = 0;
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
  })`);
}

async function assertColumnPickerDismissal(window: Awaited<ReturnType<typeof connectToWindow>>, section: '#containers' | '#images' | '#volumes'): Promise<void> {
  const picker = `${section} .column-picker`;
  const summary = `${picker} summary`;
  const checkbox = `${picker} input`;
  const outside = `${section} .search input`;
  const isOpen = () => window.evaluate<boolean>(`document.querySelector(${JSON.stringify(picker)}).open`);
  const open = async () => {
    await window.evaluate(`document.querySelector(${JSON.stringify(summary)}).click()`);
    await waitFor(isOpen, `${section} column picker to open`);
  };
  const click = async (selector: string) => {
    const position = await window.evaluate<{ x: number; y: number; hit: boolean; target: string }>(`new Promise((resolve) => {
      const element = document.querySelector(${JSON.stringify(selector)});
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      requestAnimationFrame(() => {
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const hit = document.elementFromPoint(x, y);
        resolve({ x, y, hit: hit === element || element.contains(hit), target: hit?.outerHTML.slice(0, 160) || '' });
      });
    })`);
    assert.ok(position.hit, `${selector} must be clickable; found ${position.target} at ${position.x},${position.y}`);
    await window.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: position.x, y: position.y });
    await window.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: position.x, y: position.y, button: 'left', clickCount: 1 });
    await window.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: position.x, y: position.y, button: 'left', clickCount: 1 });
  };

  await open();
  const checked = await window.evaluate<boolean>(`document.querySelector(${JSON.stringify(checkbox)}).checked`);
  await click(checkbox);
  assert.notEqual(await window.evaluate<boolean>(`document.querySelector(${JSON.stringify(checkbox)}).checked`), checked);
  assert.equal(await isOpen(), true, 'selecting a column must keep its menu open');
  await click(checkbox);
  assert.equal(await window.evaluate<boolean>(`document.querySelector(${JSON.stringify(checkbox)}).checked`), checked);
  assert.equal(await isOpen(), true, 'restoring a column must keep its menu open');
  await click(`${section} h1`);
  assert.equal(await isOpen(), false, 'clicking outside must close the column menu');
  await open();
  await click(outside);
  assert.equal(await isOpen(), false, 'clicking an outside control must close the column menu');
  assert.equal(await window.evaluate<boolean>(`document.activeElement === document.querySelector(${JSON.stringify(outside)})`), true);

  await open();
  await window.evaluate(`document.querySelector(${JSON.stringify(checkbox)}).focus(); document.querySelector(${JSON.stringify(outside)}).focus()`);
  assert.equal(await isOpen(), false, 'moving focus outside must close the column menu');
  await open();
  await window.evaluate(`document.querySelector(${JSON.stringify(checkbox)}).focus()`);
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await window.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  assert.equal(await isOpen(), false, 'Escape must close the column menu');
  assert.equal(await window.evaluate<boolean>(`document.activeElement === document.querySelector(${JSON.stringify(summary)})`), true);

  await open();
  await window.evaluate("window.dispatchEvent(new Event('blur'))");
  assert.equal(await isOpen(), false, 'losing window focus must close the column menu');
}

async function assertInstallButtonTextFits(window: Awaited<ReturnType<typeof connectToWindow>>): Promise<void> {
  await window.send('Emulation.setDeviceMetricsOverride', {
    width: 1024, height: 680, deviceScaleFactor: 1, mobile: false
  });
  const labels = await window.evaluate<{ text: string; fits: boolean }[]>(`(() => {
    const button = document.querySelector('#install-colima');
    const label = button.querySelector('span');
    const original = label.textContent;
    const results = [original, 'Installing…', 'Downloading and installing Colima…'].map((text) => {
      label.textContent = text;
      const bounds = button.getBoundingClientRect();
      const labelBounds = label.getBoundingClientRect();
      return {
        text,
        fits: labelBounds.left >= bounds.left && labelBounds.right <= bounds.right &&
          label.scrollWidth <= label.clientWidth && button.scrollWidth <= button.clientWidth
      };
    });
    label.textContent = original;
    return results;
  })()`);
  await window.send('Emulation.clearDeviceMetricsOverride');
  for (const label of labels) assert.ok(label.fits, `installation button text should fit: ${label.text}`);
}

test('Electron signs in to Docker Hub, pulls and tags images, pushes tags, and signs out', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-hub-e2e-'));
  const socketDirectory = path.join(directory, '.colima', 'default');
  fs.mkdirSync(socketDirectory, { recursive: true });
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(bin);
  fs.copyFileSync(path.join(root, 'test/fixtures/docker-login.cjs'), path.join(bin, 'docker'));
  fs.chmodSync(path.join(bin, 'docker'), 0o700);
  const browserLog = path.join(directory, 'browser-url');
  const cliPushLog = path.join(directory, 'cli-push');
  const imageId = `sha256:${'a'.repeat(64)}`;
  const customTag = 'registry.example.com/team/app:v2';
  const tags = ['alice/private-app:latest'];
  let pulled = false;
  let registryAuth: unknown;
  let pushAuth: unknown;
  const pendingPush: { response: http.ServerResponse | null } = { response: null };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname.endsWith('/images/create')) {
      registryAuth = JSON.parse(Buffer.from(String(request.headers['x-registry-auth']), 'base64url').toString());
      assert.equal(url.searchParams.get('fromImage'), 'docker.io/alice/private-app');
      assert.equal(url.searchParams.get('tag'), 'latest');
      pulled = true;
      response.end('{"status":"Downloaded"}\n');
    } else if (request.method === 'POST' && pathname === `/images/${imageId}/tag`) {
      assert.equal(url.searchParams.get('repo'), 'registry.example.com/team/app');
      assert.equal(url.searchParams.get('tag'), 'v2');
      tags.push(customTag);
      response.writeHead(201).end();
    } else if (request.method === 'POST' && pathname === '/images/docker.io/alice/private-app/push') {
      pushAuth = JSON.parse(Buffer.from(String(request.headers['x-registry-auth']), 'base64url').toString());
      assert.equal(url.searchParams.get('tag'), 'latest');
      response.write('{"status":"Pushing","id":"push-layer","progressDetail":{"current":25,"total":100}}\n');
      pendingPush.response = response;
    } else if (url.pathname.endsWith('/images/json')) {
      response.end(JSON.stringify(pulled ? [{
        Id: imageId, RepoTags: tags, Created: 1700000000, Size: 1024
      }] : []));
    } else if (pathname.startsWith('/images/') && pathname.endsWith('/json') &&
        tags.includes(pathname.slice('/images/'.length, -'/json'.length).replace(/^docker\.io\//, ''))) {
      response.end(JSON.stringify({ Id: imageId }));
    } else if (url.pathname.endsWith('/containers/json')) {
      response.end('[]');
    } else if (url.pathname.endsWith('/info')) {
      response.end(JSON.stringify({ NCPU: 2, MemTotal: 1048576 }));
    } else {
      response.writeHead(404);
      response.end(JSON.stringify({ message: 'not found' }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path.join(socketDirectory, 'docker.sock'), resolve);
  });
  const executable: string = require('electron');
  const environment: NodeJS.ProcessEnv = {
    ...process.env, HOME: directory, COLIMA_TEST_DISABLE_SINGLE_INSTANCE: '1',
    PATH: `${bin}${path.delimiter}${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
    FAKE_HUB_BROWSER_LOG: browserLog,
    FAKE_IMAGE_PUSH_LOG: cliPushLog,
    DOCKER_CONTEXT: 'fixture-remote',
    FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n',
    FAKE_COLIMA_LOG: path.join(directory, 'commands.log')
  };
  delete environment.FAKE_COLIMA_ERROR;
  const child = spawn(executable, [path.join(root, 'test', 'fixtures', 'hub-tags-entry.cjs'), `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  t.after(async () => {
    pendingPush.response?.end();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output);
  t.after(() => window.socket.close());
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#nav-images')"), 'navigation');
  await changeLanguage(window, 'en-US');
  await window.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false });
  const windowsLayout = await window.evaluate<{ right: number; width: number }>(`(() => {
    document.body.dataset.platform = 'win32';
    const right = document.querySelector('#open-hub-account').getBoundingClientRect().right;
    document.body.dataset.platform = ${JSON.stringify(process.platform)};
    return { right, width: window.innerWidth };
  })()`);
  assert.ok(windowsLayout.right <= windowsLayout.width - 140, 'reserve space for Windows caption buttons');
  await window.send('Emulation.clearDeviceMetricsOverride');
  await window.evaluate("document.querySelector('#nav-images').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#my-hub-tab')"), 'image tabs');
  await window.evaluate("document.querySelector('#my-hub-tab').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#my-hub-panel').textContent")).includes('Sign in'), 'signed out hub');
  await window.evaluate("document.querySelector('#my-hub-panel button').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('.hub-account-dialog .button-primary')"), 'hub sign-in dialog');
  await window.evaluate("document.querySelector('.hub-account-dialog .button-primary').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.hub-account-dialog [role=status]')?.textContent || ''")).includes('TEST-1234'), 'device confirmation code');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#my-hub-panel')?.textContent || ''")).includes('alice/private-app'), 'private repository');
  assert.equal(fs.readFileSync(browserLog, 'utf8'), 'https://login.docker.com/activate?user_code=TEST-1234');
  assert.match(await window.evaluate<string>("document.querySelector('#my-hub-panel').textContent"), /Private/);
  const search = async (value: string) => window.evaluate(`(() => {
    const input = document.querySelector('#my-hub-panel input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await search('missing');
  await window.evaluate("document.querySelector('#my-hub-panel form button[type=submit]').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#my-hub-panel').textContent")).includes('No repositories found'), 'repository search');
  await search('');
  await window.evaluate("document.querySelector('#my-hub-panel form button[type=submit]').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#my-hub-panel').textContent")).includes('alice/private-app'), 'cleared repository search');
  await window.evaluate("Array.from(document.querySelectorAll('#my-hub-panel .hub-pagination button')).find(button => button.textContent === 'Next').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#my-hub-panel').textContent")).includes('alice/second-app'), 'next repository page');
  await window.evaluate("Array.from(document.querySelectorAll('#my-hub-panel .hub-pagination button')).find(button => button.textContent === 'Previous').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#my-hub-panel').textContent")).includes('alice/private-app'), 'previous repository page');
  await window.evaluate("document.querySelector('#my-hub-panel .row-action').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#my-hub-panel')?.textContent || ''")).includes('latest'), 'private tag');
  await window.evaluate("Array.from(document.querySelectorAll('#my-hub-panel .hub-pagination button')).find(button => button.textContent === 'Next').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#my-hub-panel').textContent")).includes('v1'), 'next tag page');
  await window.evaluate("Array.from(document.querySelectorAll('#my-hub-panel .hub-pagination button')).find(button => button.textContent === 'Previous').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#my-hub-panel').textContent")).includes('latest'), 'previous tag page');
  await window.evaluate("document.querySelector('#my-hub-panel .row-action').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#my-hub-panel [role=status]')?.textContent || ''")).includes('Pulled'), 'pull completion');
  assert.deepEqual(registryAuth, { username: 'alice', password: 'fixture-token', serveraddress: 'https://index.docker.io/v1/' });
  await window.evaluate("document.querySelector('#local-images-tab').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#image-rows')?.textContent || ''")).includes('private-app'), 'refreshed local images');
  await window.evaluate(`document.querySelector('[aria-label="Tag image alice/private-app:latest"]').click()`);
  assert.equal(await window.evaluate<boolean>("document.querySelector('#image-tag-submit').disabled"), true);
  await window.evaluate(`(() => {
    const input = document.querySelector('#image-tag-destination');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(customTag)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#image-tag-submit').click();
  })()`);
  await waitFor(() => window.evaluate<boolean>(`!!document.querySelector('[aria-label="Push image ${customTag}"]:not(:disabled)')`), 'the new local tag');
  assert.equal(await window.evaluate<boolean>(`!!document.querySelector('[aria-label="Push image alice/private-app:latest"]')`), true);
  await window.evaluate(`document.querySelector('[aria-label="Push image alice/private-app:latest"]').click()`);
  assert.match(await window.evaluate<string>("document.querySelector('#image-dialog-title').parentElement.textContent"), /docker\.io\/alice\/private-app:latest.*Push as alice/);
  assert.equal(pushAuth, undefined, 'opening the confirmation does not push');
  await window.evaluate("document.querySelector('#image-push-submit').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.operation-bar')?.value === 25"), 'live push bytes');
  assert.match(await window.evaluate<string>("document.querySelector('.operation-output').value"), /push-layer: Pushing/);
  assert.deepEqual(pushAuth, registryAuth);
  assert.equal((await window.evaluate<{ error: { key: string } }>("window.desktop.selectProfile('default')")).error.key, 'errorBusy');
  assert.ok(pendingPush.response);
  pendingPush.response.end('{"status":"Pushed","id":"push-layer"}\n');
  pendingPush.response = null;
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#local-images-panel [role=status]')?.textContent.includes('Pushed docker.io/alice/private-app:latest')"), 'Hub push completion');

  await waitFor(() => window.evaluate<boolean>(`!!document.querySelector('[aria-label="Push image ${customTag}"]:not(:disabled)')`), 'private registry push button');
  await window.evaluate(`document.querySelector('[aria-label="Push image ${customTag}"]').click()`);
  assert.match(await window.evaluate<string>("document.querySelector('#image-dialog-title').parentElement.textContent"), /registry\.example\.com\/team\/app:v2.*local Docker/);
  await window.evaluate("document.querySelector('#image-push-submit').click()");
  await waitFor(() => window.evaluate<boolean>(`document.querySelector('#local-images-panel [role=status]')?.textContent.includes('Pushed ${customTag}')`), 'private registry push completion');
  assert.deepEqual(JSON.parse(fs.readFileSync(cliPushLog, 'utf8')),
    ['--host', `unix://${path.join(socketDirectory, 'docker.sock')}`, 'image', 'push', '--', customTag]);

  await window.evaluate("document.querySelector('#open-hub-account').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('.hub-account-dialog')"), 'hub account dialog');
  assert.match(await window.evaluate<string>("document.querySelector('.hub-account-dialog').textContent"), /Signed in as alice/);
  await window.evaluate("Array.from(document.querySelectorAll('.hub-account-dialog button')).find(button => button.textContent === 'Sign out').click()");
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.hub-account-dialog')"), 'hub sign out');
  await window.evaluate("document.querySelector('#my-hub-tab').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#my-hub-panel').textContent")).includes('Sign in'), 'signed out state');
});

test('Electron displays historical and live container logs and closes streams', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'colima-logs-e2e-'));
  const socketPath = path.join(directory, '.colima', 'default', 'docker.sock');
  const runningId = 'a'.repeat(64);
  const stoppedId = 'b'.repeat(64);
  const errorId = 'c'.repeat(64);
  const containers = [
    { Id: runningId, Names: ['/web'], State: 'running' },
    { Id: stoppedId, Names: ['/stopped'], State: 'exited' },
    { Id: errorId, Names: ['/unsupported'], State: 'exited' }
  ].map((item) => ({ ...item, Image: 'nginx:latest', Status: item.State, Ports: [] }));
  const lines = Array.from({ length: 1405 }, (_, index) =>
    `2026-01-01T00:00:00.${String(index).padStart(9, '0')}Z log-${index}\n`);
  function frame(text: string): Buffer {
    const body = Buffer.from(text);
    const header = Buffer.alloc(8);
    header[0] = 1;
    header.writeUInt32BE(body.length, 4);
    return Buffer.concat([header, body]);
  }
  let live: http.ServerResponse | undefined;
  let disconnected = false;
  const requests: URL[] = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://localhost');
    if (url.pathname.endsWith('/containers/json')) response.end(JSON.stringify(containers));
    else if (url.pathname.endsWith('/info')) response.end(JSON.stringify({ NCPU: 2, MemTotal: 1048576 }));
    else if (url.pathname.endsWith('/stats')) response.end(JSON.stringify({
      cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 2000, online_cpus: 2 },
      precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
      memory_stats: { usage: 200, stats: { inactive_file: 50 } }
    }));
    else if (url.pathname.endsWith('/json')) response.end(JSON.stringify({ Config: { Tty: false }, State: {} }));
    else if (url.pathname.endsWith('/logs')) {
      requests.push(url);
      if (url.pathname.includes(errorId)) {
        response.writeHead(500).end(JSON.stringify({ message: 'driver cannot read logs' }));
        return;
      }
      const until = url.searchParams.get('until');
      const contents = until ? lines.slice(0, Number(until.split('.')[1]) + 1) : lines.slice(-1000);
      response.writeHead(200);
      response.write(frame(contents.join('')));
      if (url.pathname.includes(runningId) && !until) {
        live = response;
        response.on('close', () => { disconnected = true; });
      } else response.end();
    } else response.end('{}');
  });
  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  const child = spawn(require('electron') as string, [path.join(root, 'test', 'fixtures', 'terminal-entry.cjs'), `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root,
    env: { ...process.env, HOME: directory, PATH: [path.join(root, 'test', 'fixtures'), process.env.PATH].join(path.delimiter),
      FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output).catch((error: unknown) => {
    throw new Error(`Could not connect to test window:\n${output}`, { cause: error });
  });
  t.after(() => window.socket.close());
  await window.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#open-settings')"), 'app to render');
  await changeLanguage(window, 'en-US');
  await window.evaluate("document.querySelector('#nav-containers').click()");
  await waitFor(() => window.evaluate<boolean>(`!!document.querySelector('[aria-label="More actions for stopped"]')`), 'container list');
  async function openLogs(name: string) {
    await chooseContainerMenuAction(window, name, 'logs');
    await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#container-logs-title')"), 'logs dialog');
  }
  const text = () => window.evaluate<string>("document.querySelector('.container-logs-output').textContent");
  async function clickButton(label: string) {
    await window.evaluate(`Array.from(document.querySelectorAll('.container-logs-dialog button')).find((button) => button.textContent === ${JSON.stringify(label)}).click()`);
  }
  await openLogs('stopped');
  await waitFor(async () => (await text()).includes('log-1404'), 'stopped container logs');
  assert.ok(!(await text()).includes(' log-404\n'));
  await clickButton('Load earlier logs');
  await waitFor(async () => (await text()).includes('log-0\n'), 'earlier logs');
  assert.match(await text(), /log-404\n$/);
  assert.equal(await window.evaluate<boolean>("document.querySelector('.container-logs-status').textContent.includes('No earlier')"), true);
  assert.equal(requests.at(-1)?.searchParams.get('tail'), 'all');
  await clickButton('Return to live logs');
  await waitFor(async () => (await text()).includes('log-1404'), 'return to recent output');
  await window.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false });
  assert.equal(await window.evaluate<boolean>(`(() => {
    const dialog = document.querySelector('.container-logs-dialog');
    const rect = dialog.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight && dialog.scrollWidth <= dialog.clientWidth + 1;
  })()`), true);
  await clickButton('Close');
  await waitFor(() => window.evaluate<boolean>(`document.activeElement?.getAttribute('aria-label') === 'More actions for stopped'`), 'restored focus');
  await openLogs('web');
  await waitFor(async () => (await text()).includes('log-1404'), 'live container logs');
  await clickButton('Load earlier logs');
  await waitFor(async () => (await text()).includes('log-0\n'), 'live history');
  assert.ok(live);
  live.write(frame('2026-01-01T00:00:00.000001405Z <img src=x onerror=alert(1)> live\n'));
  await delay(100);
  await clickButton('Return to live logs');
  await waitFor(async () => (await text()).includes(' live\n'), 'live output while browsing history');
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('.container-logs-output img')"), false);
  await window.evaluate("document.querySelector('#nav-instances').click()");
  await waitFor(() => disconnected, 'log stream cleanup on navigation');
  await window.evaluate("document.querySelector('#nav-containers').click()");
  await openLogs('unsupported');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.container-logs-dialog [role=alert]')?.textContent.includes('driver cannot read logs')"), 'logging driver error');
});

test('Electron terminal keeps interactive sessions separate and targets the Colima socket', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'colima-pty-'));
  const socketPath = path.join(directory, '.colima', 'default', 'docker.sock');
  const dockerLog = path.join(directory, 'docker-args');
  const id = 'a'.repeat(64);
  const containers = [
    { Id: id, Names: ['/web'], State: 'running' },
    { Id: 'b'.repeat(64), Names: ['/stopped'], State: 'exited' },
    { Id: 'c'.repeat(64), Names: ['/paused'], State: 'paused' }
  ].map((item) => ({ ...item, Image: 'nginx:latest', Status: item.State, Ports: [] }));
  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://localhost');
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname.endsWith('/containers/json')) response.end(JSON.stringify(containers));
    else if (url.pathname.endsWith('/json')) response.end(JSON.stringify({ State: {} }));
    else if (url.pathname === '/info') response.end(JSON.stringify({ NCPU: 2, MemTotal: 1048576 }));
    else response.end('{}');
  });
  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
  fs.writeFileSync(path.join(directory, 'docker'), [
    '#!/bin/sh',
    'if [ "$1" = "buildx" ] && [ "$2" = "version" ]; then echo "github.com/docker/buildx v0.39.1"; exit 0; fi',
    'printf "%s\\n" "$@" "${DOCKER_CONTEXT:-}" > "$TEST_DOCKER_LOG"',
    'printf "%s\\n" "fixture container shell"',
    'exec /bin/sh'
  ].join('\n'), { mode: 0o755 });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  const child = spawn(require('electron') as string, [path.join(root, 'test', 'fixtures', 'terminal-entry.cjs'), `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root,
    env: { ...process.env, HOME: directory, SHELL: '/bin/sh', ENV: '', DOCKER_CONTEXT: 'other-context', TEST_DOCKER_LOG: dockerLog,
      PATH: [directory, path.join(root, 'test', 'fixtures'), process.env.PATH].join(path.delimiter),
      FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output).catch((error: unknown) => {
    throw new Error(`Could not connect to test window:\n${output}`, { cause: error });
  });
  t.after(() => window.socket.close());
  await window.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#open-settings')"), 'app to render');
  await changeLanguage(window, 'en-US');
  const text = () => window.evaluate<string>(`Array.from(
    document.querySelectorAll('.terminal-session:not([hidden]) .xterm-rows > div'), (row) => row.textContent.trim()
  ).join('\\n').trim()`);
  async function submit(command: string) {
    await waitFor(() => window.evaluate<boolean>("document.activeElement?.classList.contains('xterm-helper-textarea')"), 'terminal focus');
    await window.send('Input.insertText', { text: command });
    await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await window.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }
  async function waitForProcessExit(pid: number) {
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return true;
        throw error;
      }
    }, 'closed local PTY process to exit');
  }

  assert.equal(await window.evaluate("document.querySelector('#terminal-panel').hidden"), true);
  await window.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await window.evaluate("document.querySelector('#terminal-toggle').click()");
  await waitFor(text, 'the local shell prompt');
  for (const [theme, background] of [['light', 'rgb(255, 255, 255)'], ['dark', 'rgb(24, 29, 39)']] as const) {
    await window.evaluate(`window.desktop.setTheme(${JSON.stringify(theme)})`);
    await waitFor(() => window.evaluate<boolean>(`matchMedia('(prefers-color-scheme: dark)').matches === ${theme === 'dark'}`), `${theme} theme`);
    await waitFor(() => window.evaluate<boolean>(`getComputedStyle(document.querySelector('.xterm-scrollable-element')).backgroundColor === ${JSON.stringify(background)}`), `${theme} terminal theme`);
    const backgrounds = await window.evaluate<string[]>(`['.terminal-viewport', '.xterm', '.xterm-viewport', '.xterm-scrollable-element']
      .map((selector) => getComputedStyle(document.querySelector(selector)).backgroundColor)`);
    assert.deepEqual(backgrounds, Array(4).fill(background), `${theme} terminal background must not have contrasting edges`);
  }
  await window.evaluate("window.desktop.setTheme('light')");
  await submit("stty -echo; printf 'local-pid:%s\\n' \"$$\"; stty size");
  const initial = await waitFor(async () => (await text()).match(/^local-pid:(\d+)\n(\d+) (\d+)$/m), 'local PTY output and dimensions').catch(async (error: unknown) => {
    throw new Error(`Unexpected initial terminal output:\n${await text()}`, { cause: error });
  });
  const pid = Number(initial[1]);
  const screenWidth = () => window.evaluate<number>("document.querySelector('.xterm-screen').clientWidth");
  const initialWidth = await screenWidth();
  await window.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false });
  await waitFor(async () => (await screenWidth()) < initialWidth, 'terminal emulator viewport resize');
  await submit("printf '\\n'; stty size");
  await waitFor(async () => {
    const lastSize = (await text()).split('\n').filter((row) => /^\d+ \d+$/.test(row)).at(-1)?.split(' ');
    return !!lastSize && Number(lastSize[1]) < Number(initial[3]);
  }, 'PTY resized to match the narrower window').catch(async (error: unknown) => {
    throw new Error(`Unexpected terminal output after resizing:\n${await text()}`, { cause: error });
  });
  await window.evaluate("document.querySelector('#terminal-toggle').click(); document.querySelector('#nav-containers').click()");
  assert.equal(await window.evaluate("document.querySelector('#terminal-panel').hidden"), true);

  await waitFor(() => window.evaluate<boolean>(`!!document.querySelector('[aria-label="More actions for web"]')`), 'container actions');
  for (const [name, disabled] of [['web', false], ['stopped', true], ['paused', true]] as const) {
    await openContainerMenu(window, name);
    assert.equal(await window.evaluate("document.querySelector('.container-action-popup [data-action=\"shell\"]').disabled"), disabled);
    await window.evaluate(`document.querySelector('[aria-label="More actions for ${name}"]').click()`);
  }
  await chooseContainerMenuAction(window, 'web', 'shell');
  await waitFor(async () => (await text()).includes('fixture container shell'), 'container shell attached to the terminal');
  assert.deepEqual(fs.readFileSync(dockerLog, 'utf8').split('\n'), ['--host', `unix://${socketPath}`, 'exec', '-it', id, '/bin/sh', '', '']);
  assert.doesNotMatch(await text(), /local-pid:/);
  await submit('exit 7');
  await waitFor(() => window.evaluate<boolean>(`document.querySelector('.terminal-session:not([hidden]) [role=status]')?.textContent.includes('code 7')`), 'container process exit shown');

  await window.evaluate("document.querySelector('.terminal-session-name[title=\"Local shell\"]').click()");
  assert.match(await text(), new RegExp(`local-pid:${pid}`));
  await window.evaluate("document.querySelector('[aria-label=\"Search terminal output\"]').click()");
  await waitFor(() => window.evaluate<boolean>("document.activeElement?.type === 'search'"), 'terminal search focus');
  await window.send('Input.insertText', { text: `local-pid:${pid}` });
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('[aria-label=\"Copy selected text\"]').disabled"), 'terminal search selects a match');
  await window.evaluate("document.querySelector('[aria-label=\"Close Local shell #1\"]').click()");
  await waitForProcessExit(pid);
  assert.equal(await window.evaluate("document.querySelectorAll('.terminal-sessions li').length"), 1);
  await window.evaluate("document.querySelector('[aria-label=\"New local terminal\"]').click()");
  await waitFor(text, 'the second local shell prompt');
  await submit("printf 'reload-pid:%s\\n' \"$$\"");
  const secondLocal = await waitFor(async () => (await text()).match(/^reload-pid:(\d+)$/m), 'new local PTY process ID');
  await window.send('Page.reload');
  await waitForProcessExit(Number(secondLocal[1]));
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#terminal-panel')?.hidden"), 'a collapsed terminal panel after reload');
});

test('Electron fills the operation dialog with a scrolling log and bottom-aligned timer', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 30_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-operation-e2e-'));
  const child = spawn(require('electron') as string, [
    path.join(root, 'test', 'fixtures', 'terminal-entry.cjs'),
    `--user-data-dir=${path.join(directory, 'profile')}`,
    '--remote-debugging-port=0'
  ], {
    cwd: root,
    env: {
      ...process.env,
      HOME: directory,
      PATH: [directory, path.join(root, 'test', 'fixtures'), process.env.PATH].join(path.delimiter),
      FAKE_COLIMA_ERROR: '',
      FAKE_COLIMA_ACTION_ERROR_FILE: '',
      FAKE_COLIMA_LIST: '{"name":"default","status":"Stopped"}\n',
      FAKE_COLIMA_PROGRESS: [...Array.from({ length: 40 }, (_, index) => `Preparing virtual machine: ${index + 1}`), 'Starting virtual machine'].join('\n'),
      FAKE_COLIMA_DELAY: '3000'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output);
  t.after(() => window.socket.close());
  await waitFor(() => window.evaluate<boolean>("!![...document.querySelectorAll('#instance-rows tr')].find((row) => row.querySelector('.instance-name')?.textContent === 'default')?.querySelector('.row-action:not(:disabled)')"), 'start action');
  await window.evaluate("(() => { const button = [...document.querySelectorAll('#instance-rows tr')].find((row) => row.querySelector('.instance-name')?.textContent === 'default').querySelector('.row-action'); button.focus(); button.click(); })()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.operation-output')?.value || ''")).includes('Starting virtual machine'), 'Colima operation progress');
  const layout = await window.evaluate<{ rightGap: number; leftGap: number; bottomGap: number; scrollable: boolean; atLatest: boolean }>(`(() => {
    const dialog = document.querySelector('.operation-dialog');
    const log = dialog.querySelector('.operation-output');
    const elapsed = dialog.querySelector('.operation-elapsed');
    const dialogRect = dialog.getBoundingClientRect();
    const logRect = log.getBoundingClientRect();
    const elapsedRect = elapsed.getBoundingClientRect();
    const style = getComputedStyle(dialog);
    return {
      rightGap: dialogRect.right - logRect.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth),
      leftGap: elapsedRect.left - logRect.left,
      bottomGap: dialogRect.bottom - elapsedRect.bottom - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth),
      scrollable: log.scrollHeight > log.clientHeight,
      atLatest: log.scrollHeight - log.clientHeight - log.scrollTop <= 1
    };
  })()`);
  assert.ok(Math.abs(layout.rightGap) <= 1, `log should fill the available width: ${layout.rightGap}px gap`);
  assert.ok(Math.abs(layout.leftGap) <= 1, `timer should align with the log's left edge: ${layout.leftGap}px gap`);
  assert.ok(Math.abs(layout.bottomGap) <= 1, `timer should sit at the bottom padding: ${layout.bottomGap}px gap`);
  assert.equal(layout.scrollable && layout.atLatest, true, 'overflowing progress should scroll to its last line');
  assert.match(await window.evaluate<string>("document.querySelector('.operation-output').value"), /Preparing virtual machine: 40\nStarting virtual machine$/);
  assert.equal(await window.evaluate<boolean>("document.querySelector('.operation-output').readOnly"), true);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('.operation-bar')"), false);
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await window.evaluate<boolean>("document.activeElement === document.querySelector('.operation-output')"), true);
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await window.evaluate<boolean>("document.activeElement === document.querySelector('.operation-dialog')"), true);
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.operation-dialog')"), 'operation completion');
});

test('Electron persists French and Spanish across restarts', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-desktop-language-e2e-'));
  const children: ChildProcess[] = [];
  const sockets: WebSocket[] = [];
  t.after(async () => {
    for (const socket of sockets) socket.close();
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
    await Promise.all(children.map(waitForExit));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function launch() {
    const child = spawn(require('electron'), ['.', `--user-data-dir=${directory}`, '--remote-debugging-port=0'], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
        FAKE_COLIMA_LIST: '{"name":"default","status":"Stopped","cpus":2}\n'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
    child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
    children.push(child);
    return { child, output: () => output };
  }

  for (const [locale, heading] of [['fr-FR', 'Instances Colima'], ['es-ES', 'Instancias Colima']] as const) {
    const initial = launch();
    const window = await connectToWindow(initial.child, initial.output);
    sockets.push(window.socket);
    await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#open-settings')"), 'settings button');
    await changeLanguage(window, locale);
    assert.equal(await window.evaluate("localStorage.getItem('colima-desktop-language')"), locale);
    window.socket.close();
    initial.child.kill('SIGTERM');
    await waitForExit(initial.child);

    const restarted = launch();
    const restored = await connectToWindow(restarted.child, restarted.output);
    sockets.push(restored.socket);
    await waitFor(() => restored.evaluate<boolean>(`document.documentElement.lang === ${JSON.stringify(locale)}`), 'restored language');
    assert.equal(await restored.evaluate("document.querySelector('h1')?.textContent"), heading);
    restored.socket.close();
    restarted.child.kill('SIGTERM');
    await waitForExit(restarted.child);
  }
});

test('Electron persists languages and rejects a second instance', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-desktop-e2e-'));
  const children: ChildProcess[] = [];
  const sockets: WebSocket[] = [];
  const buildxMarker = path.join(directory, 'buildx-installed');
  fs.writeFileSync(path.join(directory, 'docker'), `#!/bin/sh
if [ "$1" = "buildx" ] && [ -f "$FAKE_BUILDX_MARKER" ]; then
  echo "github.com/docker/buildx v0.39.1"
  exit 0
fi
echo "docker: 'buildx' is not a docker command." >&2
exit 1
`, { mode: 0o700 });
  t.after(async () => {
    for (const socket of sockets) socket.close();
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
    await Promise.all(children.map(waitForExit));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function launch({ debug = false, fail = false, profile = directory }: { debug?: boolean; fail?: boolean; profile?: string } = {}) {
    const args = ['.', `--user-data-dir=${profile}`];
    if (debug) args.push('--remote-debugging-port=0');
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${directory}${path.delimiter}${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
      FAKE_BUILDX_MARKER: buildxMarker,
      FAKE_COLIMA_LIST: '{"name":"default","status":"Stopped","cpus":2}\n{"name":"dev","status":"Running","cpus":4}\n',
      FAKE_COLIMA_PROGRESS: 'Starting virtual machine',
      FAKE_COLIMA_DELAY: '3000',
      FAKE_COLIMA_ACTION_ERROR_FILE: path.join(directory, 'action-error')
    };
    delete environment.FAKE_COLIMA_ERROR;
    delete environment.FAKE_COLIMA_LOG;
    if (fail) environment.FAKE_COLIMA_ERROR = 'fixture failure';
    if (process.platform === 'darwin' && debug && !fail) {
      const observer = path.join(root, 'test', 'fixtures', 'dock-icon-observer.cjs');
      environment.NODE_OPTIONS = [environment.NODE_OPTIONS, `--require=${JSON.stringify(observer)}`].filter(Boolean).join(' ');
      environment.COLIMA_TEST_ICON = path.join(root, 'src', 'assets', 'icon-macos.png');
      environment.COLIMA_TEST_DOCK_REPORT = path.join(directory, 'dock-icon.json');
    }
    const executable: string = require('electron');
    const child = spawn(executable, args, { cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
    child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
    children.push(child);
    return { child, output: () => output };
  }

  const primary = launch({ debug: true });
  const first = await connectToWindow(primary.child, primary.output);
  sockets.push(first.socket);
  await waitFor(async () => (await first.evaluate<string | undefined>("document.querySelector('#total-count')?.textContent")) === '2', 'instance list');
  const branding = await waitFor(async () => first.evaluate<{ favicon: string; logos: { color: string; backgroundColor: string; width: number; height: number }[] } | null>(`(() => {
    const favicon = document.querySelector('link[rel="icon"]');
    const logos = Array.from(document.querySelectorAll('.brand-logo'), (logo) => ({
      color: getComputedStyle(logo).color,
      backgroundColor: getComputedStyle(logo).backgroundColor,
      width: logo.getBoundingClientRect().width,
      height: logo.getBoundingClientRect().height
    }));
    return favicon instanceof HTMLLinkElement && logos.length === 3
      ? { favicon: favicon.href, logos }
      : null;
  })()`), 'application logo');
  assert.ok(branding.favicon);
  assert.deepEqual(branding.logos, [
    { color: 'rgb(255, 255, 255)', backgroundColor: 'rgb(255, 255, 255)', width: 32, height: 32 },
    { color: 'rgb(40, 103, 222)', backgroundColor: 'rgb(40, 103, 222)', width: 28, height: 28 },
    { color: 'rgb(40, 103, 222)', backgroundColor: 'rgb(40, 103, 222)', width: 28, height: 28 }
  ]);
  assert.equal(await first.evaluate("document.querySelector('.brand-light')?.parentElement?.textContent"), 'Colima Desktop');
  if (process.platform === 'darwin') {
    const reportPath = path.join(directory, 'dock-icon.json');
    const report = await waitFor(() => fs.existsSync(reportPath)
      ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) as { matches: boolean; width: number; height: number; transparentCorners: boolean }
      : null, 'Dock icon');
    assert.equal(report.matches, true, 'Dock should receive the current application icon');
    assert.equal(report.width, 1024);
    assert.equal(report.height, 1024);
    assert.equal(report.transparentCorners, true);
  }
  await assertFixedWindowLayout(first);
  await waitFor(() => first.evaluate<boolean>("!!document.querySelector('#install-colima')"), 'missing Buildx installation button');

  for (const [locale, heading, status] of [
    ['zh-CN', 'Colima 实例', '已停止'],
    ['en-US', 'Colima instances', 'Stopped'],
    ['fr-FR', 'Instances Colima', 'Arrêté'],
    ['es-ES', 'Instancias Colima', 'Detenido'],
    ['zh-TW', 'Colima 執行個體', '已停止']
  ] as const) {
    await changeLanguage(first, locale);
    const state = await waitFor(async () => {
      const result = await first.evaluate<string>(`JSON.stringify({
        language: document.documentElement?.lang || '',
        heading: document.querySelector('h1').textContent,
        row: document.querySelector('#instance-rows').textContent,
        stored: localStorage.getItem('colima-desktop-language')
      })`);
      const current: UiSnapshot = JSON.parse(result);
      return current.language === locale && current.heading === heading && current;
    }, `${locale} translation`);
    assert.equal(state.language, locale);
    assert.equal(state.heading, heading);
    assert.match(state.row, new RegExp(status));
    assert.equal(state.stored, locale);
    assert.equal(await first.evaluate(`window.desktop.setLocale(${JSON.stringify(locale)}).then(() => 'ok')`), 'ok');
    if (locale === 'en-US') await assertInstallButtonTextFits(first);
  }

  fs.writeFileSync(buildxMarker, '');
  await first.evaluate("document.querySelector('#refresh').click()");
  await waitFor(async () => {
    const text = await first.evaluate<string>("document.querySelector('.sidebar-components')?.textContent || ''");
    return text.includes('v0.10.3') && text.includes('v0.39.1');
  }, 'installed component versions');
  assert.equal(await first.evaluate<boolean>("!!document.querySelector('#install-colima')"), false);
  fs.unlinkSync(buildxMarker);
  await first.evaluate("document.querySelector('#refresh').click()");
  await waitFor(() => first.evaluate<boolean>("!!document.querySelector('#install-colima')"), 'installation button after Buildx removal');

  await first.evaluate("(() => { const button = [...document.querySelectorAll('#instance-rows tr')].find((row) => row.querySelector('.instance-name')?.textContent === 'default').querySelector('.row-action'); button.focus(); button.click(); })()");
  await waitFor(async () => (await first.evaluate<string>("document.querySelector('.operation-output')?.value || ''")).includes('Starting virtual machine'), 'Colima operation progress');
  assert.equal(await first.evaluate<boolean>("document.querySelector('.app-content').inert"), true);
  assert.equal(await first.evaluate<boolean>("document.activeElement === document.querySelector('.operation-dialog')"), true);
  assert.equal(await first.evaluate<boolean>("!!document.querySelector('.operation-bar')"), false);
  await first.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await first.evaluate<boolean>("document.activeElement === document.querySelector('.operation-output')"), true);
  await first.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await first.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  assert.equal(await first.evaluate<boolean>("document.activeElement === document.querySelector('.operation-dialog')"), true);
  const blockedPoint = await first.evaluate<{ x: number; y: number; blocked: boolean }>(`(() => {
    const rect = document.querySelector('#nav-images').getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    return { x, y, blocked: !!document.elementFromPoint(x, y)?.closest('.operation-backdrop') };
  })()`);
  assert.equal(blockedPoint.blocked, true);
  await first.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: blockedPoint.x, y: blockedPoint.y, button: 'left', clickCount: 1 });
  await first.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: blockedPoint.x, y: blockedPoint.y, button: 'left', clickCount: 1 });
  assert.equal(await first.evaluate("document.querySelector('#nav-instances').getAttribute('aria-current')"), 'page');
  await first.evaluate("window.desktop.setTheme('dark')");
  await waitFor(() => first.evaluate<boolean>("matchMedia('(prefers-color-scheme: dark)').matches"), 'dark operation theme');
  assert.equal(await first.evaluate<string>("getComputedStyle(document.querySelector('.operation-dialog')).backgroundColor"), 'rgb(41, 47, 58)');
  await first.evaluate("window.desktop.setTheme('light')");
  await waitFor(async () => /0:0[12]/.test(await first.evaluate<string>("document.querySelector('.operation-elapsed')?.textContent || ''")), 'elapsed operation time');
  await waitFor(async () => (
    (await first.evaluate<string>("document.querySelector('#notice').textContent")).includes('default 已啟動。')
  ), 'localized start notice');
  await waitFor(() => first.evaluate<boolean>("!document.querySelector('.operation-dialog') && !document.querySelector('.app-content').inert"), 'Colima operation unlock');
  await waitFor(() => first.evaluate<boolean>("document.activeElement === [...document.querySelectorAll('#instance-rows tr')].find((row) => row.querySelector('.instance-name')?.textContent === 'default')?.querySelector('.row-action')"), 'focus restored after operation');
  await first.evaluate("document.querySelector('#instance-rows tr:nth-child(2) .row-action').click()");
  await waitFor(async () => (await first.evaluate<string>("document.querySelector('.operation-dialog')?.textContent || ''")).includes('正在停止 dev'), 'stop operation progress');
  await waitFor(async () => (await first.evaluate<string>("document.querySelector('#notice').textContent")).includes('dev 已停止。'), 'stop notice');
  await waitFor(() => first.evaluate<boolean>("!document.querySelector('.operation-dialog') && !document.querySelector('.app-content').inert"), 'stop operation unlock');
  await first.evaluate("(() => { const button = [...document.querySelectorAll('#instance-rows tr')].find((row) => row.querySelector('.instance-name')?.textContent === 'default').querySelector('.row-action'); button.click(); })()");
  await waitFor(async () => (await first.evaluate<string>("document.querySelector('#notice').textContent")).includes('default 已啟動。'), 'start notice after stopping');
  await waitFor(() => first.evaluate<boolean>("!document.querySelector('.operation-dialog')"), 'second start unlock');
  const actionError = path.join(directory, 'action-error');
  fs.writeFileSync(actionError, 'fixture stop failure');
  await first.evaluate("document.querySelector('#instance-rows tr:nth-child(2) .row-action').click()");
  await waitFor(() => first.evaluate<boolean>("!!document.querySelector('.operation-dialog')"), 'failed stop operation');
  await waitFor(async () => (await first.evaluate<string>("document.querySelector('#error-text').textContent")).includes('fixture stop failure'), 'stop error');
  await waitFor(() => first.evaluate<boolean>("!document.querySelector('.operation-dialog') && !document.querySelector('.app-content').inert"), 'failed stop unlock');
  fs.unlinkSync(actionError);
  await first.evaluate("(() => { const button = [...document.querySelectorAll('#instance-rows tr')].find((row) => row.querySelector('.instance-name')?.textContent === 'default').querySelector('.row-action'); button.click(); })()");
  await waitFor(async () => (await first.evaluate<string>("document.querySelector('#notice').textContent")).includes('default 已啟動。'), 'start notice after failure');
  await waitFor(() => first.evaluate<boolean>("!document.querySelector('.operation-dialog')"), 'start unlock after failure');
  await changeLanguage(first, 'en-US');
  await waitFor(async () => (await first.evaluate("document.querySelector('#notice').textContent")) === 'default started.', 'translated notice');
  await changeLanguage(first, 'zh-TW');
  await waitFor(async () => (await first.evaluate('document.documentElement.lang')) === 'zh-TW', 'traditional Chinese selection');

  await first.evaluate(`(() => {
    const input = document.querySelector('#search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'dev');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const filtered = await waitFor(async () => {
    const text = await first.evaluate<string>("document.querySelector('#instance-rows').textContent");
    return text.includes('dev') && !text.includes('default') && text;
  }, 'filtered instance list');
  assert.match(filtered, /dev/);
  await first.evaluate(`(() => {
    const input = document.querySelector('#search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(async () => (await first.evaluate<string>("document.querySelector('#instance-rows').textContent")).includes('default'), 'unfiltered instance list');

  const second = launch({ profile: path.join(directory, 'other-profile') });
  const exit = await waitFor(() => (
    second.child.exitCode !== null || second.child.signalCode !== null
      ? { code: second.child.exitCode, signal: second.child.signalCode }
      : null
  ), 'second instance to exit', 10_000);
  assert.equal(exit.code, 0, second.output());
  assert.equal(primary.child.exitCode, null, primary.output());
  const targets = await getTargets(first.address);
  assert.equal(targets.filter((item) => item.type === 'page' && item.url.startsWith('file:')).length, 1);

  if (process.platform === 'darwin') {
    await first.send('Page.close');
    await waitFor(async () => {
      const current = await getTargets(first.address);
      return current.some((item) => item.type === 'page' && item.url.startsWith('file:'));
    }, 'window to stay available after close');
    const reopen = launch({ profile: path.join(directory, 'third-profile') });
    await waitFor(() => reopen.child.exitCode !== null, 'additional instance to exit');
    assert.equal(reopen.child.exitCode, 0, reopen.output());
    const reopened = await connectToWindow(primary.child, primary.output);
    sockets.push(reopened.socket);
    await waitFor(async () => (await reopened.evaluate("document.querySelector('h1')?.textContent")) === 'Colima 執行個體', 'window to reopen');
  }

  first.socket.close();
  primary.child.kill('SIGTERM');
  await waitForExit(primary.child);

  const restarted = launch({ debug: true, fail: true });
  const again = await connectToWindow(restarted.child, restarted.output);
  sockets.push(again.socket);
  const persisted = await waitFor(async () => {
    const result = await again.evaluate<string>(`JSON.stringify({
      language: document.documentElement?.lang || '',
      error: document.querySelector('#error-text')?.textContent || ''
    })`);
    const state: { language: string; error: string } = JSON.parse(result);
    return state.error.includes('fixture failure') && state;
  }, 'localized Colima error');
  assert.equal(persisted.language, 'zh-TW');
  assert.match(persisted.error, /Colima 命令執行失敗/);
  await changeLanguage(again, 'en-US');
  const englishError = await waitFor(async () => {
    const text = await again.evaluate<string>("document.querySelector('#error-text').textContent");
    return text.includes('Colima command failed') && text;
  }, 'translated Colima error');
  assert.match(englishError, /Colima command failed: fixture failure/);
});

test('Electron applies Colima settings and preserves language and theme', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-settings-e2e-'));
  const colimaHome = path.join(directory, 'colima');
  const profile = path.join(directory, 'profile');
  const configFile = path.join(colimaHome, 'default', 'colima.yaml');
  const log = path.join(directory, 'commands.log');
  const externalUrlLog = path.join(directory, 'external-url');
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, 'cpu: 2\nmemory: 2\ndisk: 100\nruntime: docker\nkubernetes:\n  enabled: false\n  version: v1.30.0+k3s1\nnetwork:\n  dns: []\ndocker:\n  registry-mirrors: []\nmounts: []\nenv:\n  KEEP: value\n');
  const children: ChildProcess[] = [];
  const sockets: WebSocket[] = [];
  t.after(async () => {
    for (const socket of sockets) socket.close();
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
    await Promise.all(children.map(waitForExit));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  function launch() {
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
      COLIMA_HOME: colimaHome,
      FAKE_COLIMA_LOG: log,
      TEST_EXTERNAL_URL_LOG: externalUrlLog,
      FAKE_COLIMA_LIST: `{"name":"default","status":"Stopped","cpus":2,"disk":${100 * 1024 ** 3}}\n`
    };
    delete environment.FAKE_COLIMA_ERROR;
    const child = spawn(require('electron') as string, [path.join(root, 'test', 'fixtures', 'terminal-entry.cjs'), `--user-data-dir=${profile}`, '--remote-debugging-port=0'], {
      cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
    child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
    children.push(child);
    return { child, output: () => output };
  }
  const primary = launch();
  const window = await connectToWindow(primary.child, primary.output).catch((error: unknown) => {
    throw new Error(`Could not connect to test window:\n${primary.output()}`, { cause: error });
  });
  await window.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  sockets.push(window.socket);
  await waitFor(async () => (await window.evaluate<string | undefined>("document.querySelector('#total-count')?.textContent")) === '1', 'default instance');
  assert.equal(await window.evaluate("document.querySelector('#language') === null"), true);
  await changeLanguage(window, 'en-US');
  const guides = [
    ['profiles', 'https://colima.run/docs/profiles/'],
    ['configuration', 'https://colima.run/docs/configuration/'],
    ['runtimes', 'https://colima.run/docs/runtimes/'],
    ['faq', 'https://colima.run/docs/faq/']
  ] as const;
  const guideLabels = await window.evaluate<string[]>("Array.from(document.querySelectorAll('.guide-card button'), button => button.getAttribute('aria-label'))");
  assert.equal(guideLabels.length, 4);
  assert.equal(new Set(guideLabels).size, 4);
  assert.ok(guideLabels.every((label) => label.includes('browser')));
  for (const [guide, url] of guides) {
    await window.evaluate(`document.querySelector('#guide-${guide}').click()`);
    await waitFor(() => fs.existsSync(externalUrlLog) && fs.readFileSync(externalUrlLog, 'utf8') === url, `${guide} documentation`);
  }
  assert.equal(await window.evaluate<boolean>("window.desktop.openColimaGuide('https://example.com').then(() => false, () => true)"), true);
  await window.evaluate("window.desktop.openUserManual('en')");
  await waitFor(() => fs.readFileSync(externalUrlLog, 'utf8') === 'https://github.com/micli/Colima-Desktop/blob/main/docs/user-manual.md', 'English user manual');
  await window.evaluate("window.desktop.openUserManual('zh-CN')");
  await waitFor(() => fs.readFileSync(externalUrlLog, 'utf8') === 'https://github.com/micli/Colima-Desktop/blob/main/docs/user-manual.zh-CN.md', 'Chinese user manual');
  assert.equal(await window.evaluate<boolean>("window.desktop.openUserManual('https://example.com').then(() => false, () => true)"), true);
  assert.equal(fs.readFileSync(externalUrlLog, 'utf8'), 'https://github.com/micli/Colima-Desktop/blob/main/docs/user-manual.zh-CN.md');
  assert.equal(fs.readFileSync(externalUrlLog, 'utf8'), guides[3][1]);
  fs.writeFileSync(`${externalUrlLog}.fail`, '');
  await window.evaluate("document.querySelector('#guide-profiles').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.getting-started [role=alert]')?.textContent || ''")).includes('fixture browser failure'), 'Colima guide error');
  fs.unlinkSync(`${externalUrlLog}.fail`);
  await window.evaluate("document.querySelector('#guide-profiles').click()");
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.getting-started [role=alert]')"), 'Colima guide error cleared');
  await window.evaluate("document.querySelector('#open-settings').click()");
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('input[name=theme]')"), 'settings');
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('#settings-stop-on-quit')"), 'stop on quit setting');
  assert.equal(await window.evaluate<boolean>("document.querySelector('#settings-stop-on-quit').checked"), false);
  await window.evaluate("document.querySelector('#settings-stop-on-quit').click()");
  await waitFor(() => fs.existsSync(path.join(profile, 'desktop-preferences.json')) &&
    JSON.parse(fs.readFileSync(path.join(profile, 'desktop-preferences.json'), 'utf8')).stopOnQuit === true, 'stop on quit saved');
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#settings-apply')"), false);
  for (const id of ['extensions', 'beta', 'notifications', 'advanced', 'ai']) {
    assert.equal(await window.evaluate(`!!document.querySelector('#settings-nav-${id}')`), false, `${id} must not appear without a usable setting`);
  }
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('.settings-content').textContent"), /Start at login is available only/);
  await window.evaluate("document.querySelector('input[name=theme][value=dark]').click()");
  await waitFor(async () => await window.evaluate<boolean>("matchMedia('(prefers-color-scheme: dark)').matches"), 'dark theme');
  await window.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false });
  const layout = await window.evaluate<{ footer: number; bottom: number; content: number }>(`({
    footer: document.querySelector('.settings-footer').getBoundingClientRect().bottom,
    bottom: document.querySelector('.statusbar').getBoundingClientRect().top,
    content: document.querySelector('.settings-content').clientHeight
  })`);
  assert.equal(layout.footer, layout.bottom);
  assert.ok(layout.content > 200);
  await window.send('Emulation.clearDeviceMetricsOverride');
  await window.evaluate("document.querySelector('#settings-nav-kubernetes').click()");
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('.settings-content input[type=checkbox]')"), 'Kubernetes setting');
  await window.evaluate("document.querySelector('.settings-content input[type=checkbox]').click()");
  await window.evaluate("document.querySelector('#settings-nav-general').click()");
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#settings-apply')"), false);
  assert.match(await window.evaluate<string>("document.querySelector('.settings-footer').textContent"), /unapplied settings/);
  await window.evaluate("document.querySelector('#settings-nav-resources').click()");
  assert.equal(await window.evaluate<boolean>("document.querySelector('#settings-apply')?.disabled"), false);
  assert.equal(await window.evaluate<number>("document.querySelectorAll('.settings-tabs [role=tab]').length"), 3);
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('.settings-content').textContent"), /swap|proxies/i);
  await window.evaluate(`(() => {
    const input = document.querySelector('.settings-numbers input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '1');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await window.evaluate("document.querySelectorAll('.settings-tabs [role=tab]')[1].click()");
  await assertFixedTextarea(window, '.settings-editor textarea');
  await window.evaluate(`(() => {
    const input = document.querySelector('.settings-editor textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '[{"location":"/tmp/shared","writable":true}]');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await window.evaluate("document.querySelectorAll('.settings-tabs [role=tab]')[2].click()");
  await assertFixedTextarea(window, '.settings-editor textarea');
  await window.evaluate(`(() => {
    const input = document.querySelector('.settings-editor textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '1.1.1.1');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await window.evaluate("document.querySelector('#settings-nav-engine').click()");
  await assertFixedTextarea(window, '.settings-editor textarea');
  const engineHelp = await window.evaluate<{ example: string; editor: string; text: string }>(`({
    example: document.querySelector('.settings-engine-example code').textContent,
    editor: document.querySelector('.settings-editor textarea').value,
    text: document.querySelector('.settings-content').textContent
  })`);
  assert.deepEqual(JSON.parse(engineHelp.example), { 'log-driver': 'json-file', 'log-opts': { 'max-size': '20m', 'max-file': '5' } });
  assert.deepEqual(JSON.parse(engineHelp.editor), { 'registry-mirrors': [] }, 'the example must not change the current configuration');
  assert.match(engineHelp.text, /not applied automatically/);
  assert.match(engineHelp.text, /existing containers are unaffected/);
  assert.equal(await window.evaluate<boolean>(`(() => {
    const editor = document.querySelector('.settings-editor');
    const example = document.querySelector('.settings-engine-example');
    const mirrors = document.querySelector('.settings-mirrors');
    return !!(editor.compareDocumentPosition(example) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      !!(example.compareDocumentPosition(mirrors) & Node.DOCUMENT_POSITION_FOLLOWING);
  })()`), true, 'the engine example should precede mirror settings');
  await window.evaluate("document.querySelector('#engine-docs').click()");
  await waitFor(() => fs.readFileSync(externalUrlLog, 'utf8') === 'https://docs.docker.com/reference/cli/dockerd/#daemon-configuration-file', 'Docker documentation to open');
  assert.equal(fs.readFileSync(externalUrlLog, 'utf8'), 'https://docs.docker.com/reference/cli/dockerd/#daemon-configuration-file');
  fs.writeFileSync(`${externalUrlLog}.fail`, '');
  await window.evaluate("document.querySelector('#engine-docs').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.settings-content [role=alert]')?.textContent || ''")).includes('fixture browser failure'), 'browser error');
  fs.unlinkSync(`${externalUrlLog}.fail`);
  await window.evaluate("document.querySelector('#engine-docs').click()");
  await waitFor(async () => await window.evaluate<boolean>("!document.querySelector('.settings-content [role=alert]')"), 'browser error cleared');
  for (const [locale, title, docs] of [
    ['zh-CN', '示例：限制容器日志大小', '查看 Docker 官方完整配置文档'],
    ['zh-TW', '範例：限制容器日誌大小', '查看 Docker 官方完整設定文件'],
    ['en-US', 'Example: limit container log size', 'View the complete Docker configuration reference']
  ] as const) {
    await window.evaluate(`(() => {
      document.querySelector('#settings-nav-general').click();
    })()`);
    await window.evaluate(`(() => {
      const select = document.querySelector('#language');
      select.value = ${JSON.stringify(locale)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(async () => (await window.evaluate("document.documentElement?.lang")) === locale, 'engine help language');
    await window.evaluate("document.querySelector('#settings-nav-engine').click()");
    assert.equal(await window.evaluate<string>("document.querySelector('#engine-example-title').textContent"), title);
    assert.equal(await window.evaluate<string>("document.querySelector('#engine-docs').textContent"), docs);
  }
  await window.evaluate(`(() => {
    const input = document.querySelector('.settings-editor textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '{"debug":true}');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  for (const width of [1024, 1440]) {
    await window.send('Emulation.setDeviceMetricsOverride', { width, height: 680, deviceScaleFactor: 1, mobile: false });
    const layout = await window.evaluate<{ listRight: number; actionsLeft: number; actionsRight: number; contentRight: number }>(`(() => {
      const bounds = (selector) => document.querySelector(selector).getBoundingClientRect();
      return { listRight: bounds('.settings-mirrors-list').right, actionsLeft: bounds('.settings-mirrors-actions').left,
        actionsRight: bounds('.settings-mirrors-actions').right, contentRight: bounds('.settings-content').right };
    })()`);
    assert.ok(layout.listRight < layout.actionsLeft && layout.actionsRight <= layout.contentRight, `mirror actions must fit beside the list at ${width}px`);
  }
  await window.send('Emulation.clearDeviceMetricsOverride');
  assert.equal(await window.evaluate<boolean>("document.querySelector('#settings-mirror-remove').disabled"), true);
  assert.equal(await window.evaluate<boolean>("document.querySelector('#settings-mirror-up').disabled && document.querySelector('#settings-mirror-down').disabled"), true);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#settings-mirror-url')"), false);
  const openMirrorDialog = async () => {
    await window.evaluate("document.querySelector('#settings-mirror-add').focus(); document.querySelector('#settings-mirror-add').click()");
    await waitFor(() => window.evaluate<boolean>("!!document.querySelector('dialog.settings-mirror-dialog:modal')"), 'mirror modal');
    await waitFor(() => window.evaluate<boolean>("document.activeElement?.id === 'settings-mirror-url'"), 'mirror input focus');
  };
  const enterMirror = async (value: string) => window.evaluate(`(() => {
    const input = document.querySelector('#settings-mirror-url');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const closeMirrorDialog = async () => {
    await waitFor(() => window.evaluate<boolean>("!document.querySelector('.settings-mirror-dialog')"), 'mirror modal closed').catch(async (error: unknown) => {
      const state = await window.evaluate<string>("document.querySelector('.settings-mirror-dialog')?.textContent || ''");
      throw new Error(`Mirror dialog did not close: ${state}`, { cause: error });
    });
    await waitFor(() => window.evaluate<boolean>("document.activeElement?.id === 'settings-mirror-add'"), 'mirror button focus restored');
  };
  await openMirrorDialog();
  for (const width of [1024, 1440]) {
    await window.send('Emulation.setDeviceMetricsOverride', { width, height: 680, deviceScaleFactor: 1, mobile: false });
    const dialog = await window.evaluate<{ left: number; top: number; right: number; bottom: number; width: number }>(`(() => {
      const rect = document.querySelector('.settings-mirror-dialog').getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width };
    })()`);
    assert.ok(dialog.left >= 0 && dialog.top >= 0 && dialog.right <= width && dialog.bottom <= 680, `mirror modal must fit at ${width}px`);
    assert.ok(Math.abs((dialog.left + dialog.width / 2) - width / 2) < 1, 'mirror modal must be centered');
  }
  await window.send('Emulation.clearDeviceMetricsOverride');
  await window.evaluate("document.querySelector('#settings-close').focus()");
  assert.equal(await window.evaluate<boolean>("document.activeElement?.id === 'settings-mirror-url'"), true, 'modal blocks background focus');
  await window.evaluate("document.querySelector('#settings-mirror-url').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }))");
  assert.equal(await window.evaluate<string>("document.activeElement.id"), 'settings-mirror-confirm');
  await window.evaluate("document.querySelector('#settings-mirror-url').focus()");
  await enterMirror('not-a-url');
  await window.evaluate("document.querySelector('#settings-mirror-confirm').click()");
  assert.match(await window.evaluate<string>("document.querySelector('.settings-mirror-dialog [role=alert]').textContent"), /valid HTTP or HTTPS/);
  assert.equal(await window.evaluate<number>("document.querySelectorAll('[name=registry-mirror]').length"), 0);
  await enterMirror('https://cancelled.example');
  await window.evaluate("document.querySelector('#settings-mirror-cancel').click()");
  await closeMirrorDialog();
  assert.equal(await window.evaluate<number>("document.querySelectorAll('[name=registry-mirror]').length"), 0);
  await openMirrorDialog();
  assert.equal(await window.evaluate<string>("document.querySelector('#settings-mirror-url').value"), '');
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await window.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await closeMirrorDialog();
  for (const url of ['https://mirror.example', 'https://temporary.example', 'http://localhost:5000']) {
    await openMirrorDialog();
    await enterMirror(url);
    await window.evaluate("document.querySelector('#settings-mirror-confirm').click()");
    await closeMirrorDialog();
  }
  const mirrorValues = () => window.evaluate<string[]>("[...document.querySelectorAll('.settings-mirror-option span')].map(item => item.textContent)");
  assert.deepEqual(await mirrorValues(), ['https://mirror.example', 'https://temporary.example', 'http://localhost:5000']);
  assert.equal(await window.evaluate<boolean>("document.querySelector('#settings-mirror-down').disabled"), true);
  await window.evaluate("document.querySelector('#settings-mirror-up').click()");
  await window.evaluate("document.querySelector('#settings-mirror-up').click()");
  assert.equal(await window.evaluate<boolean>("document.querySelector('#settings-mirror-up').disabled"), true);
  assert.deepEqual(await mirrorValues(), ['http://localhost:5000', 'https://mirror.example', 'https://temporary.example']);
  await window.evaluate("document.querySelector('#settings-mirror-down').click()");
  await window.evaluate("document.querySelectorAll('[name=registry-mirror]')[2].click()");
  await window.evaluate("document.querySelector('#settings-mirror-remove').click()");
  await window.evaluate("document.querySelector('#settings-mirror-up').click()");
  assert.deepEqual(await mirrorValues(), ['http://localhost:5000', 'https://mirror.example']);
  assert.match(fs.readFileSync(configFile, 'utf8'), /enabled: false/);
  await window.evaluate("document.querySelector('#settings-apply').click()");
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('.settings-content [role=status]')"), 'settings saved');
  const saved = fs.readFileSync(configFile, 'utf8');
  assert.match(saved, /enabled: true/);
  assert.match(saved, /debug: true/);
  assert.match(saved, /registry-mirrors:/);
  assert.match(saved, /https:\/\/mirror\.example/);
  assert.match(saved, /http:\/\/localhost:5000/);
  assert.deepEqual(parse(saved).docker['registry-mirrors'], ['http://localhost:5000', 'https://mirror.example']);
  assert.match(saved, /cpu: 1/);
  assert.match(saved, /1\.1\.1\.1/);
  assert.match(saved, /location: \/tmp\/shared/);
  assert.match(saved, /KEEP: value/);
  const commands: { args: string[] }[] = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(commands.every((command) => !['start', 'stop', 'restart'].includes(command.args[0] ?? '')));
  await window.evaluate(`(() => {
    const input = document.querySelector('.settings-search input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'DNS');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(async () => await window.evaluate<boolean>("!document.querySelector('#settings-nav-updates')"), 'settings search');
  await window.evaluate("document.querySelector('#settings-nav-resources').click()");
  assert.equal(await window.evaluate<string>("document.querySelector('.settings-tabs [aria-selected=true]').textContent"), 'Network');
  await window.evaluate(`(() => {
    const input = document.querySelector('.settings-search input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('#settings-nav-updates')"), 'settings search cleared');
  await window.evaluate("document.querySelector('#settings-nav-updates').click()");
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('.settings-content button.button-primary')"), true);
  await window.evaluate("document.querySelector('#settings-nav-engine').click()");
  await window.evaluate(`(() => {
    const input = document.querySelector('.settings-editor textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '{"debug":false}');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  fs.appendFileSync(configFile, '# external edit\n');
  await window.evaluate("document.querySelector('#settings-apply').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.settings-content [role=alert]')?.textContent || ''")).includes('changed externally'), 'external edit warning');
  assert.match(fs.readFileSync(configFile, 'utf8'), /# external edit/);
  window.socket.close();
  primary.child.kill('SIGTERM');
  await waitForExit(primary.child);
  fs.appendFileSync(configFile, 'vmType: krunkit\nmodelRunner: docker\n');
  const restarted = launch();
  const again = await connectToWindow(restarted.child, restarted.output).catch((error: unknown) => {
    throw new Error(`Could not connect to restarted test window:\n${restarted.output()}`, { cause: error });
  });
  sockets.push(again.socket);
  await waitFor(async () => (await again.evaluate("document.documentElement?.lang || ''")) === 'en-US', 'saved language');
  await waitFor(async () => await again.evaluate<boolean>("matchMedia('(prefers-color-scheme: dark)').matches"), 'saved theme');
  await again.evaluate("document.querySelector('#open-settings').click()");
  await waitFor(async () => await again.evaluate<boolean>("document.querySelector('#settings-stop-on-quit')?.checked === true"), 'saved stop on quit setting');
  await again.evaluate("document.querySelector('#settings-nav-engine').click()");
  await waitFor(async () => await again.evaluate<number>("document.querySelectorAll('.settings-mirror-option').length") === 2, 'saved mirror list');
  assert.deepEqual(await again.evaluate<string[]>("[...document.querySelectorAll('.settings-mirror-option span')].map(item => item.textContent)"),
    ['http://localhost:5000', 'https://mirror.example']);
  await again.evaluate("document.querySelector('[name=registry-mirror]').click()");
  await again.evaluate("document.querySelector('#settings-mirror-remove').click()");
  await again.evaluate("document.querySelector('#settings-mirror-remove').click()");
  assert.equal(await again.evaluate<boolean>("document.querySelector('#settings-mirror-remove').disabled"), true);
  await again.evaluate("document.querySelector('#settings-apply').click()");
  await waitFor(() => parse(fs.readFileSync(configFile, 'utf8')).docker['registry-mirrors']?.length === 0, 'mirror list removed');
  await waitFor(async () => (await again.evaluate<string>("document.querySelector('.settings-content [role=status]')?.textContent || ''")).includes('Settings saved'), 'mirror removal completed');
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    await waitFor(async () => await again.evaluate<boolean>("!!document.querySelector('#settings-nav-ai')"), 'available model runner');
    await again.evaluate("document.querySelector('#settings-nav-ai').click()");
    await again.evaluate(`(() => {
      const select = document.querySelector('.settings-content select');
      select.value = 'ramalama';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await again.evaluate("document.querySelector('#settings-apply').click()");
    await waitFor(() => fs.readFileSync(configFile, 'utf8').includes('modelRunner: ramalama'), 'model runner saved');
    await waitFor(async () => (await again.evaluate<string>("document.querySelector('.settings-content [role=status]')?.textContent || ''")).includes('Settings saved'), 'model runner save completed');
    fs.writeFileSync(configFile, fs.readFileSync(configFile, 'utf8').replace('runtime: docker', 'runtime: incus'));
    await again.evaluate(`(() => {
      const select = document.querySelector('.settings-content select');
      select.value = 'docker';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await again.evaluate("document.querySelector('#settings-apply').click()");
    await waitFor(async () => (await again.evaluate<string>("document.querySelector('.settings-content [role=alert]')?.textContent || ''")).includes('changed externally'), 'runtime change warning');
    await again.evaluate("window.confirm = () => true; document.querySelector('.settings-content [role=alert] button').click()");
    await waitFor(async () => await again.evaluate<boolean>("document.querySelector('#settings-nav-general')?.getAttribute('aria-current') === 'page'"), 'fallback from unavailable settings');
    assert.equal(await again.evaluate<boolean>("!!document.querySelector('#settings-nav-ai')"), false);
  }
  await again.evaluate("document.querySelector('#settings-close').click()");
  fs.writeFileSync(configFile, fs.readFileSync(configFile, 'utf8').replace('runtime: docker', 'runtime: incus'));
  await again.evaluate("document.querySelector('#open-settings').click()");
  await again.evaluate("document.querySelector('#settings-nav-resources').click()");
  await waitFor(async () => await again.evaluate<boolean>("!!document.querySelector('.settings-numbers input')"), 'reloaded instance settings');
  for (const id of ['engine', 'kubernetes', 'ai']) {
    assert.equal(await again.evaluate(`!!document.querySelector('#settings-nav-${id}')`), false, `${id} must not appear for an incompatible runtime`);
  }
});

test('Electron waits for all running Colima instances when quitting', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-quit-e2e-'));
  const colimaHome = path.join(directory, 'colima');
  const log = path.join(directory, 'commands.log');
  const failure = path.join(directory, 'failure');
  const errorLog = path.join(directory, 'error.log');
  fs.mkdirSync(colimaHome);
  fs.writeFileSync(failure, 'fixture stop failure');
  const environment: NodeJS.ProcessEnv = {
    ...process.env, PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
    COLIMA_HOME: colimaHome, FAKE_COLIMA_LOG: log, FAKE_COLIMA_PROGRESS: 'stopping',
    FAKE_COLIMA_DELAY: '1500', FAKE_COLIMA_ACTION_ERROR_FILE: failure,
    TEST_QUIT_ON_SIGUSR2: '1', TEST_CLOSE_ON_SIGUSR1: '1', TEST_ERROR_BOX_LOG: errorLog,
    FAKE_COLIMA_LIST: '{"name":"default","status":"Running"}\n{"name":"dev","status":"Running"}\n{"name":"off","status":"Stopped"}\n'
  };
  delete environment.FAKE_COLIMA_ERROR;
  const child = spawn(require('electron') as string, [path.join(root, 'test', 'fixtures', 'terminal-entry.cjs'),
    `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  let socket: WebSocket | undefined;
  t.after(async () => {
    socket?.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output);
  socket = window.socket;
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('#open-settings')"), 'settings button');
  await window.evaluate("document.querySelector('#open-settings').click()");
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('#settings-stop-on-quit')"), 'quit setting');
  await window.evaluate("document.querySelector('#settings-stop-on-quit').click()");
  await waitFor(() => fs.existsSync(path.join(directory, 'profile', 'desktop-preferences.json')), 'quit preference saved');
  assert.ok(child.pid);
  process.kill(child.pid, 'SIGUSR2');
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#operation-title')"), 'quit progress overlay');
  const locale = resolveLocale(await window.evaluate<string>('document.documentElement.lang'));
  assert.equal(await window.evaluate<string>("document.querySelector('#operation-title').textContent"), translate(locale, 'stoppingOnQuit'));
  assert.equal(await window.evaluate<boolean>("document.querySelector('.app-content').inert"), true);
  assert.equal(await window.evaluate<boolean>("document.activeElement?.classList.contains('operation-dialog')"), true);
  process.kill(child.pid, 'SIGUSR1');
  await waitFor(() => {
    if (!fs.existsSync(log)) return false;
    return fs.readFileSync(log, 'utf8').includes('"stop"');
  }, 'stop commands');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.operation-output')?.value || ''")).includes('stopping'), 'quit stop progress');
  assert.equal(child.exitCode, null, 'application must wait for stop commands');
  await waitFor(() => fs.existsSync(errorLog), 'shutdown failure');
  assert.match(fs.readFileSync(errorLog, 'utf8'), /fixture stop failure/);
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.operation-dialog') && !document.querySelector('.app-content').inert"), 'shutdown failure recovery');
  fs.unlinkSync(failure);
  process.kill(child.pid, 'SIGUSR2');
  assert.deepEqual(await waitForExit(child), { code: 0, signal: null });
  const commands: { args: string[] }[] = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(commands.filter((command) => command.args[0] === 'stop').map((command) => command.args[1]).sort(),
    ['--profile=default', '--profile=default', '--profile=dev', '--profile=dev']);
});

test('Electron initializes defaults without replacing existing mirror choices', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-default-mirrors-e2e-'));
  stubInstanceDependencies(directory, 'docker');
  const colimaHome = path.join(directory, 'colima');
  const listFile = path.join(directory, 'list.jsonl');
  const log = path.join(directory, 'commands.log');
  const noMirrorHelp = path.join(directory, 'no-mirror-help');
  const profiles = [
    { name: 'default', status: 'Stopped', runtime: 'docker' },
    { name: 'custom', status: 'Stopped', runtime: 'docker' },
    { name: 'disabled', status: 'Stopped', runtime: 'docker' },
    { name: 'containerd', status: 'Stopped', runtime: 'containerd' }
  ];
  const writeList = () => fs.writeFileSync(listFile, `${profiles.map((profile) => JSON.stringify(profile)).join('\n')}\n`);
  const writeConfig = (profile: string, docker: string, runtime = 'docker') => {
    const dir = path.join(colimaHome, profile);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'colima.yaml');
    fs.writeFileSync(file, `cpu: 2\nmemory: 2\ndisk: 100\nruntime: ${runtime}\ndocker: ${docker}\n`);
    return file;
  };
  const defaultsFile = writeConfig('default', '{debug: true}');
  const customFile = writeConfig('custom', '{"registry-mirrors": ["https://custom.example"]}');
  const disabledFile = writeConfig('disabled', '{"registry-mirrors": []}');
  const containerdFile = writeConfig('containerd', '{}', 'containerd');
  writeList();
  const environment: NodeJS.ProcessEnv = {
    ...process.env, COLIMA_HOME: colimaHome,
    PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
    FAKE_COLIMA_LIST_FILE: listFile, FAKE_COLIMA_LOG: log, FAKE_COLIMA_NO_MIRROR_HELP_FILE: noMirrorHelp,
    FAKE_COLIMA_CREATE_CONFIG: '1'
  };
  delete environment.FAKE_COLIMA_ERROR;
  const child = spawn(require('electron') as string, [path.join(root, 'test', 'fixtures', 'terminal-entry.cjs'),
    `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  let socket: WebSocket | undefined;
  t.after(async () => {
    socket?.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output);
  socket = window.socket;
  await waitFor(async () => (await window.evaluate<string | undefined>("document.querySelector('#total-count')?.textContent")) === '4', 'initialized profiles');
  assert.deepEqual(parse(fs.readFileSync(defaultsFile, 'utf8')).docker, { debug: true, 'registry-mirrors': [...defaultRegistryMirrors] });
  assert.deepEqual(parse(fs.readFileSync(customFile, 'utf8')).docker['registry-mirrors'], ['https://custom.example']);
  assert.deepEqual(parse(fs.readFileSync(disabledFile, 'utf8')).docker['registry-mirrors'], []);
  assert.deepEqual(parse(fs.readFileSync(containerdFile, 'utf8')).docker, {});
  await window.evaluate("document.querySelector('#open-settings').click()");
  await window.evaluate("document.querySelector('#settings-nav-engine').click()");
  await waitFor(async () => await window.evaluate<number>("document.querySelectorAll('.settings-mirror-option').length") === 3, 'default mirror list');
  assert.deepEqual(await window.evaluate<string[]>("[...document.querySelectorAll('.settings-mirror-option span')].map(item => item.textContent)"), [...defaultRegistryMirrors]);
  await window.evaluate("document.querySelector('#settings-close').click()");

  const created = await window.evaluate<{ error?: unknown }>("window.desktop.perform('create', 'new-profile', 'docker')");
  assert.equal(created.error, undefined);
  let commands: { args: string[] }[] = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(commands.find((entry) => entry.args[0] === 'start' && entry.args[1] === '--profile=new-profile')?.args,
    ['start', '--profile=new-profile', '--runtime=docker', ...defaultRegistryMirrors.map((mirror) => `--registry-mirror=${mirror}`)]);
  fs.writeFileSync(noMirrorHelp, '');
  const unsupported = await window.evaluate<{ error?: unknown }>("window.desktop.perform('create', 'old-colima', 'docker')");
  assert.equal(unsupported.error, undefined);
  commands = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(commands.filter((entry) => entry.args[1] === '--profile=old-colima').map((entry) => entry.args), [
    ['start', '--profile=old-colima', '--runtime=docker'], ['stop', '--profile=old-colima'], ['start', '--profile=old-colima']
  ]);
  assert.deepEqual(parse(fs.readFileSync(path.join(colimaHome, 'old-colima', 'colima.yaml'), 'utf8')).docker['registry-mirrors'], [...defaultRegistryMirrors]);
  fs.unlinkSync(noMirrorHelp);
  const templateDir = path.join(colimaHome, '_templates');
  fs.mkdirSync(templateDir);
  fs.writeFileSync(path.join(templateDir, 'default.yaml'), 'runtime: docker\ndocker:\n  registry-mirrors: ["https://template.example"]\n');
  const fromTemplate = await window.evaluate<{ error?: unknown }>("window.desktop.perform('create', 'template-profile', 'docker')");
  assert.equal(fromTemplate.error, undefined);
  commands = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(commands.find((entry) => entry.args[0] === 'start' && entry.args[1] === '--profile=template-profile')?.args,
    ['start', '--profile=template-profile', '--runtime=docker']);

  const externalFile = writeConfig('external', '{}');
  profiles.push({ name: 'external', status: 'Stopped', runtime: 'docker' });
  writeList();
  await window.evaluate("window.desktop.snapshot()");
  assert.deepEqual(parse(fs.readFileSync(externalFile, 'utf8')).docker['registry-mirrors'], [...defaultRegistryMirrors]);
  assert.deepEqual(parse(fs.readFileSync(disabledFile, 'utf8')).docker['registry-mirrors'], []);
});

test('Electron pulls a manually entered image when Docker Hub search is unavailable', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-manual-pull-'));
  const socketDirectory = path.join(directory, '.colima', 'default');
  fs.mkdirSync(socketDirectory, { recursive: true });
  const imageId = `sha256:${'a'.repeat(64)}`;
  const createdId = 'c'.repeat(64);
  const pulls: string[] = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://localhost');
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname.endsWith('/images/search')) {
      response.writeHead(503);
      response.end(JSON.stringify({ message: 'Docker Hub unavailable' }));
    } else if (url.pathname.endsWith('/images/create')) {
      pulls.push(`${url.searchParams.get('fromImage')}:${url.searchParams.get('tag')}`);
      response.end('{"status":"Downloaded"}\n');
    } else if (url.pathname.endsWith('/images/json') || url.pathname.endsWith('/containers/json')) {
      response.end('[]');
    } else if (url.pathname.includes('/images/') && url.pathname.endsWith('/json')) {
      response.end(JSON.stringify({ Id: imageId }));
    } else if (url.pathname.endsWith('/containers/create')) {
      request.resume();
      response.writeHead(201);
      response.end(JSON.stringify({ Id: createdId }));
    } else if (url.pathname.endsWith('/info')) {
      response.end(JSON.stringify({ NCPU: 2, MemTotal: 1048576 }));
    } else {
      response.writeHead(404);
      response.end(JSON.stringify({ message: `Unexpected request ${url.pathname}` }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path.join(socketDirectory, 'docker.sock'), resolve);
  });
  const environment: NodeJS.ProcessEnv = {
    ...process.env, HOME: directory, COLIMA_HOME: path.join(directory, '.colima'),
    PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
    FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n'
  };
  delete environment.FAKE_COLIMA_ERROR;
  const child = spawn(require('electron') as string, [path.join(root, 'test', 'fixtures', 'terminal-entry.cjs'),
    `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  let socket: WebSocket | undefined;
  t.after(async () => {
    socket?.close();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output);
  socket = window.socket;
  await waitFor(async () => (await window.evaluate<string | undefined>("document.querySelector('#total-count')?.textContent")) === '1', 'instance list');
  await changeLanguage(window, 'en-US');
  await window.evaluate("document.querySelector('#nav-containers').click()");
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('#create-container') && !document.querySelector('#create-container').disabled"), 'container page');
  await window.evaluate("document.querySelector('#create-container').click()");
  await window.evaluate("document.querySelectorAll('[name=image-source]')[1].click()");
  const input = async (selector: string, value: string) => window.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await input('#hub-search', 'nginx');
  await window.evaluate("document.querySelector('#hub-search-button').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.create-error')?.textContent || ''")).includes('Docker Hub unavailable'), 'unavailable Hub search');
  await window.evaluate("document.querySelector('#hub-manual').click()");
  await input('#hub-manual-repository', 'library/nginx');
  await input('#hub-manual-tag', 'offline');
  await window.evaluate("document.querySelector('#create-start').click()");
  await window.evaluate("document.querySelector('#create-container-submit').click()");
  await waitFor(async () => !(await window.evaluate<boolean>("!!document.querySelector('#create-container-title')")), 'manual image pull and container creation');
  assert.deepEqual(pulls, ['docker.io/library/nginx:offline']);
});

test('Electron keeps container creation focus outlines visible', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-create-focus-'));
  const socketDirectory = path.join(directory, '.colima', 'default');
  fs.mkdirSync(socketDirectory, { recursive: true });
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://localhost');
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname.endsWith('/images/json')) {
      response.end(JSON.stringify([{ Id: `sha256:${'a'.repeat(64)}`, RepoTags: ['nginx:latest'], Created: 1700000000, Size: 1024 }]));
    } else if (url.pathname.endsWith('/images/search')) {
      response.end(JSON.stringify([{ name: 'library/nginx', description: 'Web server', is_official: true, star_count: 42 }]));
    } else if (url.pathname.endsWith('/containers/json')) {
      response.end('[]');
    } else if (url.pathname.endsWith('/info')) {
      response.end(JSON.stringify({ NCPU: 2, MemTotal: 1048576 }));
    } else {
      response.writeHead(404);
      response.end(JSON.stringify({ message: 'not found' }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path.join(socketDirectory, 'docker.sock'), resolve);
  });
  const executable: string = require('electron');
  const environment: NodeJS.ProcessEnv = {
    ...process.env, HOME: directory, COLIMA_TEST_DISABLE_SINGLE_INSTANCE: '1',
    PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
    FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n',
    FAKE_COLIMA_LOG: path.join(directory, 'commands.log')
  };
  delete environment.FAKE_COLIMA_ERROR;
  const child = spawn(executable, [path.join(root, 'test', 'fixtures', 'hub-tags-entry.cjs'), `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output);
  t.after(() => window.socket.close());
  await window.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#nav-containers')"), 'navigation');
  await window.evaluate("document.querySelector('#nav-containers').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#create-container') && !document.querySelector('#create-container').disabled"), 'container page');
  await window.evaluate("document.querySelector('#create-container').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#create-local-image')?.options.length > 1"), 'local images');

  const assertFocus = async (selector: string, container = '.create-tab-panel') => {
    const result = await window.evaluate<{ focused: boolean; outline: number; left: number; right: number; top: number; bottom: number }>(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      const clip = document.querySelector(${JSON.stringify(container)});
      if (document.activeElement === element) element.blur();
      element.focus({ focusVisible: true });
      const style = getComputedStyle(element);
      const outline = style.outlineStyle === 'none' ? 0 : parseFloat(style.outlineWidth);
      const expansion = Math.max(0, outline + parseFloat(style.outlineOffset));
      const bounds = element.getBoundingClientRect();
      const viewport = clip.getBoundingClientRect();
      return {
        focused: element.matches(':focus-visible'), outline,
        left: bounds.left - expansion - viewport.left - clip.clientLeft,
        right: viewport.left + clip.clientLeft + clip.clientWidth - bounds.right - expansion,
        top: bounds.top - expansion - viewport.top - clip.clientTop,
        bottom: viewport.top + clip.clientTop + clip.clientHeight - bounds.bottom - expansion
      };
    })()`);
    assert.ok(result.focused && result.outline > 0, `${selector} must have a visible focus outline`);
    for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
      assert.ok(result[edge] >= -0.5, `${selector} focus outline must not be clipped at ${edge}: ${JSON.stringify(result)}`);
    }
  };
  await assertFocus('#create-tab-image', '.create-tabs');
  await assertFocus('#create-local-image');
  await assertFocus('#create-container-name');
  await assertFocus('#create-start');
  assert.ok(await window.evaluate<boolean>(`(() => {
    const panel = document.querySelector('.create-tab-panel').clientWidth;
    return ['#create-local-image', '#create-container-name'].every((selector) => document.querySelector(selector).getBoundingClientRect().width < panel * 0.9);
  })()`), 'image and name fields should not stretch across a wide dialog');

  await window.evaluate("document.querySelectorAll('[name=image-source]')[1].click()");
  await window.evaluate(`(() => {
    const input = document.querySelector('#hub-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'nginx');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#hub-search-button').click();
  })()`);
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('[name=hub-image]')"), 'Hub search results');
  await assertFocus('[name=hub-image]', '.hub-results');
  await window.evaluate("document.querySelector('[name=hub-image]').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#hub-tag')?.value === 'latest'"), 'image tags');
  await assertFocus('#hub-search');
  await assertFocus('#hub-search-button');
  await assertFocus('#hub-tag');
  assert.ok(await window.evaluate<boolean>("document.querySelector('#hub-tag').getBoundingClientRect().width < document.querySelector('.create-tab-panel').clientWidth * 0.9"),
    'tag selector should not stretch across a wide dialog');
  await window.send('Emulation.setDeviceMetricsOverride', { width: 620, height: 560, deviceScaleFactor: 1, mobile: false });
  await assertFocus('#hub-tag');
  await window.evaluate("document.querySelector('#create-tab-mounts').click()");
  await assertFocus('#add-container-mount');
  await window.evaluate("document.querySelector('#add-container-mount').click()");
  await assertFocus('.create-mount-row select');
  await assertFocus('.create-mount-row input:not([type=checkbox])');
  await window.evaluate("document.querySelector('.create-mount-row .row-action').click()");
  await window.evaluate("document.querySelector('#create-tab-advanced').click()");
  await assertFocus('#create-tab-advanced', '.create-tabs');
  await assertFocus('#create-command');
  await window.evaluate("document.querySelector('#create-tab-preview').click()");
  await assertFocus('#copy-create-command');
  await window.evaluate("document.querySelector('#create-tab-image').click()");
  assert.equal(await window.evaluate("document.querySelector('#hub-tag').value"), 'latest');
  assert.equal(await window.evaluate<boolean>("document.querySelector('[name=hub-image]').checked"), true);
  await window.send('Emulation.clearDeviceMetricsOverride');
});

test('Electron displays container properties and safely updates resources', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-properties-e2e-'));
  const socketDirectory = path.join(directory, '.colima', 'default');
  fs.mkdirSync(socketDirectory, { recursive: true });
  const id = 'a'.repeat(64);
  const imageId = `sha256:${'b'.repeat(64)}`;
  const updates: Record<string, unknown>[] = [];
  let cpuShares = 0;
  let memoryBytes = 0;
  let memorySwapBytes = 0;
  let mode: 'ok' | 'ignore-zero' | 'unverified' = 'ok';
  let failInspect = false;
  let failRestart = false;
  let restarts = 0;
  const mutations: string[] = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => {
      const url = new URL(request.url ?? '', 'http://localhost');
      if (request.method === 'POST' || request.method === 'DELETE') mutations.push(`${request.method} ${url.pathname}`);
      response.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/containers/json') {
        response.end(JSON.stringify([{ Id: id, Names: ['/web'], Image: 'nginx:1.25', ImageID: imageId,
          State: 'running', Status: 'Up', Labels: { 'com.docker.compose.project': 'site' }, Ports: [] }]));
      } else if (url.pathname === `/containers/${id}/json`) {
        if (failInspect) {
          failInspect = false;
          response.writeHead(500);
          response.end(JSON.stringify({ message: 'fixture inspection failure' }));
        } else {
          response.end(JSON.stringify({
            Image: imageId, State: { StartedAt: '2026-01-01T00:00:00Z' },
            Config: { Image: 'nginx:1.25', Env: ['SECRET=fixture-secret', 'EMPTY=', 'NO_VALUE'], Entrypoint: ['/entrypoint'], Cmd: ['serve', 'two words'], WorkingDir: '/work', ExposedPorts: { '80/tcp': {} } },
            HostConfig: { CpuShares: cpuShares, Memory: memoryBytes, MemorySwap: memorySwapBytes, NetworkMode: 'bridge', PublishAllPorts: true,
              PortBindings: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8080' }] } },
            NetworkSettings: { Ports: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8080' }] },
              Networks: { bridge: { IPAddress: '172.17.0.2', GlobalIPv6Address: '' } } },
            Mounts: [{ Type: 'bind', Source: '/host/data', Destination: '/data', RW: false }]
          }));
        }
      } else if (url.pathname === `/containers/${id}/update`) {
        const change: Record<string, unknown> = JSON.parse(body);
        updates.push(change);
        if (typeof change.CpuShares === 'number' && !(mode === 'ignore-zero' && change.CpuShares === 0)) cpuShares = change.CpuShares;
        if (typeof change.Memory === 'number') {
          memoryBytes = change.Memory;
          if (memorySwapBytes === 0 && memoryBytes > 0) memorySwapBytes = memoryBytes * 2;
        }
        if (mode === 'unverified') failInspect = true;
        response.end(JSON.stringify({ Warnings: ['fixture warning'] }));
      } else if (url.pathname === `/containers/${id}/restart`) {
        restarts++;
        response.writeHead(failRestart ? 500 : 204);
        response.end(failRestart ? JSON.stringify({ message: 'fixture restart failure' }) : undefined);
      } else if (url.pathname === '/info') {
        response.end(JSON.stringify({ NCPU: 2, MemTotal: 1048576 }));
      } else if (url.pathname.endsWith('/stats')) {
        response.end(JSON.stringify({
          cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 2000, online_cpus: 2 },
          precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
          memory_stats: { usage: 200, stats: { inactive_file: 50 } }
        }));
      } else {
        response.writeHead(404);
        response.end(JSON.stringify({ message: 'not found' }));
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path.join(socketDirectory, 'docker.sock'), resolve);
  });
  const environment: NodeJS.ProcessEnv = {
    ...process.env, HOME: directory, COLIMA_TEST_DISABLE_SINGLE_INSTANCE: '1',
    PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
    FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n'
  };
  delete environment.FAKE_COLIMA_ERROR;
  const executable: string = require('electron');
  const child = spawn(executable, [path.join(root, 'test', 'fixtures', 'hub-tags-entry.cjs'), `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output);
  t.after(() => window.socket.close());
  await window.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#nav-containers')"), 'navigation');
  await changeLanguage(window, 'en-US');
  await window.evaluate("document.querySelector('#nav-containers').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#container-rows .container-name-link')"), 'container name');
  await window.evaluate("document.querySelector('#container-rows .container-name-link').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#properties-tab-image')"), 'container properties');
  assert.equal(await window.evaluate("document.querySelector('#properties-edit-configuration').textContent"), 'Edit container configuration');
  await window.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false });
  const layout = await window.evaluate<{ panelHeight: number; footerBottom: number; viewportHeight: number }>(`(() => ({
    panelHeight: document.querySelector('.container-properties-dialog .create-tab-panel').clientHeight,
    footerBottom: document.querySelector('.container-properties-dialog .dialog-actions').getBoundingClientRect().bottom,
    viewportHeight: window.innerHeight
  }))()`);
  assert.ok(layout.panelHeight > 100 && layout.footerBottom <= layout.viewportHeight, 'properties dialog must remain usable in a small window');
  assert.match(await window.evaluate<string>("document.querySelector('#properties-panel-image').textContent"), /nginx:1\.25.*sha256:/);
  assert.equal(await window.evaluate<number>("document.querySelectorAll('#properties-panel-image input, #properties-panel-image select').length"), 0);
  assert.match(await window.evaluate<string>("document.querySelector('.container-properties-managed').textContent"), /Compose/);
  await window.evaluate(`(() => {
    const tab = document.querySelector('#properties-tab-image');
    tab.focus();
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  })()`);
  assert.equal(await window.evaluate("document.activeElement.id"), 'properties-tab-network');
  assert.match(await window.evaluate<string>("document.querySelector('#properties-panel-network').textContent"), /bridge.*172\.17\.0\.2.*80\/tcp.*127\.0\.0\.1.*8080/);
  assert.match(await window.evaluate<string>("document.querySelector('#properties-panel-network').textContent"), /Automatically publish all exposed/);
  assert.equal(await window.evaluate<number>("document.querySelectorAll('#properties-panel-network input, #properties-panel-network select, #properties-panel-network textarea').length"), 0);
  await window.evaluate("document.querySelector('#properties-tab-mounts').click()");
  assert.match(await window.evaluate<string>("document.querySelector('#properties-panel-mounts').textContent"), /Host path.*\/host\/data.*\/data.*Read only/);
  assert.equal(await window.evaluate<number>("document.querySelectorAll('#properties-panel-mounts input, #properties-panel-mounts select, #properties-panel-mounts textarea').length"), 0);
  await window.evaluate("document.querySelector('#properties-tab-environment').click()");
  assert.match(await window.evaluate<string>("document.querySelector('#properties-panel-environment').textContent"), /SECRET/);
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('#properties-panel-environment').textContent"), /fixture-secret/);
  await window.evaluate("document.querySelector('#properties-panel-environment button').click()");
  assert.match(await window.evaluate<string>("document.querySelector('#properties-panel-environment').textContent"), /fixture-secret/);
  assert.match(await window.evaluate<string>("document.querySelector('#properties-panel-environment').textContent"), /NO_VALUE—/);
  assert.equal(await window.evaluate<boolean>("document.querySelector('#properties-save').disabled"), true);
  await window.evaluate("document.querySelector('#properties-tab-advanced').click()");
  assert.match(await window.evaluate<string>("document.querySelector('#properties-panel-advanced').textContent"), /\/work.*entrypoint.*serve.*two words/is);
  await window.evaluate("document.querySelector('#properties-tab-resources').click()");
  assert.equal(await window.evaluate<boolean>("document.querySelector('#properties-panel-resources input[readonly]').readOnly"), true);
  const setInput = async (selector: string, value: string) => window.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await setInput('#properties-cpu-shares', '1');
  await window.evaluate("document.querySelector('#properties-save').click()");
  assert.match(await window.evaluate<string>("document.querySelector('.container-properties-dialog [role=alert]').textContent"), /valid CPU shares/);
  assert.equal(updates.length, 0);
  await setInput('#properties-cpu-shares', '512');
  await setInput('#properties-memory', '64');
  await window.evaluate("document.querySelector('#properties-save').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#properties-restart-title')"), 'restart confirmation');
  assert.equal(await window.evaluate<boolean>("document.querySelector('.container-properties-dialog').closest('.dialog-backdrop').inert"), true);
  assert.equal(await window.evaluate("document.activeElement.textContent"), 'Not now');
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', modifiers: 8, windowsVirtualKeyCode: 9 });
  await window.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', modifiers: 8, windowsVirtualKeyCode: 9 });
  assert.equal(await window.evaluate("document.activeElement.id"), 'properties-restart-now');
  assert.deepEqual(updates[0], { CpuShares: 512, Memory: 67108864 });
  assert.match(await window.evaluate<string>("document.querySelector('[role=alertdialog]').textContent"), /fixture warning.*memory and swap limit also changed/i);
  assert.match(await window.evaluate<string>("document.querySelector('#properties-restart-description').textContent"), /starts a stopped container/);
  await window.evaluate("document.querySelector('[role=alertdialog] .button').click()");
  assert.equal(restarts, 0);
  assert.equal(await window.evaluate("document.querySelector('#properties-memory').value"), '64');
  assert.equal(await window.evaluate("document.querySelector('#properties-panel-resources input[readonly]').value"), '128');
  await setInput('#properties-cpu-shares', '1024');
  await window.evaluate("document.querySelector('#properties-save').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#properties-restart-now')"), 'second restart confirmation');
  assert.deepEqual(updates[1], { CpuShares: 1024 });
  await window.evaluate("document.querySelector('#properties-restart-now').click()");
  await waitFor(() => restarts === 1, 'confirmed restart');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.container-properties-dialog [role=status]')?.textContent.includes('Container restarted')"), 'restart result');
  failRestart = true;
  await setInput('#properties-cpu-shares', '2048');
  await window.evaluate("document.querySelector('#properties-save').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#properties-restart-now')"), 'failed restart confirmation');
  await window.evaluate("document.querySelector('#properties-restart-now').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.container-properties-dialog [role=alert]')?.textContent.includes('fixture restart failure')"), 'restart failure');
  assert.equal(await window.evaluate("document.querySelector('#properties-cpu-shares').value"), '2048');
  assert.equal(await window.evaluate<boolean>("document.querySelector('#properties-save').disabled"), true);
  failRestart = false;
  mode = 'ignore-zero';
  await setInput('#properties-cpu-shares', '0');
  await window.evaluate("document.querySelector('#properties-save').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.container-properties-dialog [role=alert]')?.textContent.includes('did not apply')"), 'unapplied resource');
  assert.equal(await window.evaluate("document.querySelector('#properties-cpu-shares').value"), '2048');
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#properties-restart-title')"), false);
  await setInput('#properties-cpu-shares', '0');
  await setInput('#properties-memory', '128');
  await window.evaluate("document.querySelector('#properties-save').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#properties-restart-now')"), 'partially applied resource confirmation');
  assert.match(await window.evaluate<string>("document.querySelector('[role=alertdialog]').textContent"), /did not apply.*CPU shares/);
  await window.evaluate("document.querySelector('#properties-restart-now').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.container-properties-dialog [role=status]')?.textContent.includes('Container restarted')"), 'partial update restart');
  assert.match(await window.evaluate<string>("document.querySelector('.container-properties-dialog [role=alert]').textContent"), /did not apply.*CPU shares/);
  failRestart = true;
  await setInput('#properties-cpu-shares', '0');
  await setInput('#properties-memory', '32');
  await window.evaluate("document.querySelector('#properties-save').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#properties-restart-now')"), 'second partial update confirmation');
  await window.evaluate("document.querySelector('#properties-restart-now').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.container-properties-dialog [role=alert]')?.textContent.includes('fixture restart failure')"), 'partial update restart failure');
  assert.match(await window.evaluate<string>("document.querySelector('.container-properties-dialog [role=alert]').textContent"), /did not apply.*CPU shares.*fixture restart failure/);
  failRestart = false;
  mode = 'unverified';
  await setInput('#properties-cpu-shares', '4096');
  await window.evaluate("document.querySelector('#properties-save').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.container-properties-dialog [role=alert]')?.textContent.includes('could not be verified')"), 'unverified resource update');
  assert.equal(await window.evaluate<boolean>("document.querySelector('#properties-save').disabled"), true);
  await window.evaluate("window.confirm = () => true; document.querySelector('#properties-reload').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#properties-cpu-shares')?.value === '4096'"), 'reloaded resources');
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#properties-restart-title')"), 'verified update restart confirmation');
  await window.evaluate("document.querySelector('[role=alertdialog] .button').click()");
  mode = 'ok';
  await setInput('#properties-cpu-shares', '8192');
  cpuShares = 16384;
  const beforeConflict = updates.length;
  await window.evaluate("document.querySelector('#properties-save').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.container-properties-dialog [role=alert]')?.textContent.includes('changed outside')"), 'resource conflict');
  assert.equal(updates.length, beforeConflict);
  await window.evaluate("window.confirm = () => true; document.querySelector('#properties-reload').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#properties-cpu-shares')?.value === '16384'"), 'conflict reload');
  await setInput('#properties-cpu-shares', '1024');
  await window.evaluate("window.confirm = () => false; document.querySelector('.container-properties-dialog .dialog-actions button:not(#properties-reload)').click()");
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#container-properties-title')"), true);
  await window.evaluate("window.confirm = () => true; document.querySelector('.container-properties-dialog .dialog-actions button:not(#properties-reload)').click()");
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('#container-properties-title')"), 'closed container properties');
  assert.ok(mutations.length > 0);
  assert.ok(mutations.every((request) => request === `POST /containers/${id}/update` || request === `POST /containers/${id}/restart`),
    `Property changes must only update or restart the original container: ${mutations.join(', ')}`);
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#container-rows .container-name-link') && !!document.querySelector('.container-overview small')?.textContent"), 'refreshed container list');
  failInspect = true;
  await window.evaluate("document.querySelector('#container-rows .container-name-link').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.container-properties-dialog [role=alert]')?.textContent.includes('fixture inspection failure')"), 'property loading error');
  await window.evaluate("document.querySelector('#properties-reload').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#properties-tab-image')"), 'property loading retry');
  await window.evaluate("document.querySelector('.container-properties-dialog .dialog-actions button').click()");
});

test('Electron keeps the container table stable while metrics refresh', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-metrics-layout-'));
  const socketDirectory = path.join(directory, '.colima', 'default');
  fs.mkdirSync(socketDirectory, { recursive: true });
  let holdMetrics = true;
  let cpus = 2;
  let memoryTotal = 1048576;
  const pending: http.ServerResponse[] = [];
  function sendMetrics(response: http.ServerResponse) {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ NCPU: cpus, MemTotal: memoryTotal }));
  }
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://localhost');
    if (url.pathname === '/info') {
      if (holdMetrics) pending.push(response);
      else sendMetrics(response);
    } else if (url.pathname === '/containers/json') {
      response.setHeader('Content-Type', 'application/json');
      response.end('[]');
    } else {
      response.writeHead(404, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ message: 'not found' }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path.join(socketDirectory, 'docker.sock'), resolve);
  });
  const executable: string = require('electron');
  const environment: NodeJS.ProcessEnv = {
    ...process.env, HOME: directory, COLIMA_TEST_DISABLE_SINGLE_INSTANCE: '1',
    PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
    FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n'
  };
  delete environment.FAKE_COLIMA_ERROR;
  const child = spawn(executable, [path.join(root, 'test', 'fixtures', 'hub-tags-entry.cjs'), `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  t.after(async () => {
    for (const response of pending.splice(0)) response.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output);
  t.after(() => window.socket.close());
  await window.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false });
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#nav-containers')"), 'navigation');
  await window.evaluate("document.querySelector('#nav-containers').click()");
  await waitFor(() => pending.length > 0, 'initial metrics request');
  const tableTop = () => window.evaluate<number>("document.querySelector('#containers .container-table').getBoundingClientRect().top");
  const metricsReady = () => window.evaluate<boolean>("!!document.querySelector('.container-overview small')?.textContent");
  const initialTop = await tableTop();
  holdMetrics = false;
  for (const response of pending.splice(0)) sendMetrics(response);
  await waitFor(metricsReady, 'initial metrics');
  assert.ok(Math.abs(await tableTop() - initialTop) <= 0.5, 'initial metrics must not move the container table');

  for (const width of [1024, 1440]) {
    await window.send('Emulation.setDeviceMetricsOverride', { width, height: 680, deviceScaleFactor: 1, mobile: false });
    for (const charts of [false, true]) {
      const chartsOpen = await window.evaluate<boolean>("!!document.querySelector('.container-charts')");
      if (chartsOpen !== charts) await window.evaluate("document.querySelector('.container-overview button').click()");
      const before = await tableTop();
      const previousMemory = await window.evaluate<string>("document.querySelector('.container-overview > div:nth-child(2) strong').textContent");
      cpus = charts ? 64 : 8;
      memoryTotal = charts ? 8 * 1024 ** 4 : 256 * 1024 ** 3;
      holdMetrics = true;
      await window.evaluate("document.querySelector('#refresh-containers').click()");
      await waitFor(() => pending.length > 0, 'refreshed metrics request');
      assert.equal(await metricsReady(), true, 'quiet refresh keeps the last metrics while the next sample is in flight');
      assert.equal(await window.evaluate("document.querySelector('.container-overview > div:nth-child(2) strong').textContent"), previousMemory);
      assert.ok(Math.abs(await tableTop() - before) <= 0.5, `in-flight metrics must not move the table at ${width}px`);
      holdMetrics = false;
      for (const response of pending.splice(0)) sendMetrics(response);
      await waitFor(() => window.evaluate<boolean>(`document.querySelector('.container-overview strong').textContent.includes(${JSON.stringify(`${cpus * 100}%`)})`), 'refreshed metrics');
      assert.notEqual(await window.evaluate("document.querySelector('.container-overview > div:nth-child(2) strong').textContent"), previousMemory);
      assert.ok(Math.abs(await tableTop() - before) <= 0.5, `updated metrics must not move the table at ${width}px`);
    }
  }
});

test('Electron searches, pulls, and manages images and displays build history', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-image-history-'));
  const socketDirectory = path.join(directory, '.colima', 'default');
  fs.mkdirSync(socketDirectory, { recursive: true });
  const imageId = `sha256:${'a'.repeat(64)}`;
  const otherImageId = `sha256:${'b'.repeat(64)}`;
  let localImages = [
    { Id: imageId, RepoTags: ['app:latest'], Created: 1700000000, Size: 1024 },
    { Id: otherImageId, RepoTags: ['other:latest'], Created: 1700000000, Size: 512 },
    ...Array.from({ length: 130 }, (_, index) => ({
      Id: `sha256:${(index + 1).toString(16).padStart(64, '0')}`,
      RepoTags: [`fixture-${index}:${index === 112 ? 'special-needle-v3' : 'stable'}`],
      Created: 1700000000,
      Size: 512
    }))
  ];
  const deletedImages: string[] = [];
  let failDelete = false;
  const pulls: { repository: string | null; tag: string | null; auth: string | string[] | undefined }[] = [];
  let pullMode: 'hold' | 'error' | 'success' = 'hold';
  const pendingPull: { response: http.ServerResponse | null } = { response: null };
  let containerCreates = 0;
  const historyCommand = `RUN\t    echo '${'x'.repeat(500)}'     && echo '<script>alert(1)</script>'\nsecond line`;
  const history = [{ Created: 1700000000, CreatedBy: historyCommand, Size: 1024 }, { Created: 0, CreatedBy: '', Size: 0 }];
  const historyRequests: string[] = [];
  const pendingHistory: { response: http.ServerResponse | null } = { response: null };
  let historyMode: 'normal' | 'empty' | 'error' | 'slow' = 'normal';
  let failInspect = false;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://localhost');
    response.setHeader('Content-Type', 'application/json');
    if (request.method === 'DELETE' && url.pathname.includes('/images/')) {
      if (failDelete) {
        response.writeHead(409);
        response.end(JSON.stringify({ message: 'fixture image delete conflict' }));
        return;
      }
      const reference = decodeURIComponent(url.pathname.slice(url.pathname.indexOf('/images/') + '/images/'.length));
      deletedImages.push(reference);
      localImages = localImages.filter((image) => !image.RepoTags.includes(reference));
      response.end(JSON.stringify([{ Untagged: reference }]));
    } else if (url.pathname.endsWith('/images/search')) {
      response.end(JSON.stringify([
        { name: 'library/nginx', description: 'Web server', is_official: true, star_count: 42 },
        { name: 'library/alpine' }, { name: 'library/slow' }, { name: 'library/busybox' }
      ]));
    } else if (url.pathname.endsWith('/images/create')) {
      const repository = url.searchParams.get('fromImage');
      const tag = url.searchParams.get('tag');
      pulls.push({ repository, tag, auth: request.headers['x-registry-auth'] });
      if (pullMode === 'error') {
        response.end('{"errorDetail":{"message":"fixture pull failure"}}\n');
      } else {
        localImages.push({
          Id: `sha256:${(1000 + pulls.length).toString(16).padStart(64, '0')}`,
          RepoTags: [`${repository?.replace(/^docker.io\//, '')}:${tag}`],
          Created: 1700000000,
          Size: 512
        });
        if (pullMode === 'hold') {
          response.write('{"status":"Downloading","id":"fixture-layer","progressDetail":{"current":25,"total":100}}\n');
          pendingPull.response = response;
        } else {
          response.end('{"status":"Downloaded"}\n');
        }
      }
    } else if (url.pathname.endsWith('/containers/create')) {
      containerCreates++;
      response.writeHead(500);
      response.end(JSON.stringify({ message: 'unexpected container creation' }));
    } else if (url.pathname.endsWith('/images/json')) {
      response.end(JSON.stringify(localImages));
    } else if (url.pathname.endsWith('/containers/json')) {
      response.end('[]');
    } else if (url.pathname.endsWith('/info')) {
      response.end(JSON.stringify({ NCPU: 2, MemTotal: 1048576 }));
    } else if (url.pathname.endsWith('/history')) {
      historyRequests.push(decodeURIComponent(url.pathname));
      if (historyMode === 'error') {
        response.writeHead(500);
        response.end(JSON.stringify({ message: 'fixture history failure' }));
      } else if (historyMode === 'slow') {
        pendingHistory.response = response;
      } else {
        response.end(JSON.stringify(historyMode === 'empty' ? [] : history));
      }
    } else if (url.pathname.includes('/images/') && url.pathname.endsWith('/json')) {
      const selectedId = decodeURIComponent(url.pathname).includes(otherImageId) ? otherImageId : imageId;
      response.writeHead(failInspect ? 500 : 200);
      response.end(JSON.stringify(failInspect
        ? { message: 'fixture inspection failure' }
        : { Id: selectedId, RepoTags: [selectedId === imageId ? 'app:latest' : 'other:latest'], Created: '2026-01-01T00:00:00Z', Os: 'linux', Architecture: 'arm64', Size: 1024 }));
    } else {
      response.writeHead(404);
      response.end(JSON.stringify({ message: 'not found' }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path.join(socketDirectory, 'docker.sock'), resolve);
  });
  const executable: string = require('electron');
  const environment: NodeJS.ProcessEnv = {
    ...process.env, HOME: directory, COLIMA_TEST_DISABLE_SINGLE_INSTANCE: '1',
    PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
    FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n'
  };
  delete environment.FAKE_COLIMA_ERROR;
  const child = spawn(executable, [path.join(root, 'test', 'fixtures', 'hub-tags-entry.cjs'), `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  t.after(async () => {
    pendingHistory.response?.destroy();
    pendingPull.response?.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output);
  t.after(() => window.socket.close());
  await window.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#nav-images')"), 'navigation');
  await changeLanguage(window, 'en-US');
  await window.evaluate("document.querySelector('#nav-images').click()");
  const openImage = (name: string) => window.evaluate(`document.querySelector(${JSON.stringify(`[aria-label="Image details ${name}:latest"]`)}).click()`);
  const closeImage = () => window.evaluate("document.querySelector('[role=dialog] button').click()");
  await waitFor(() => window.evaluate<boolean>('!!document.querySelector(\'[aria-label="Image details app:latest"]:not(:disabled)\')'), 'local image list');
  assert.equal(await window.evaluate<number>("document.querySelectorAll('#image-rows tr').length"), 132);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#local-images-panel .bulk-actions, #local-images-panel table input[type=checkbox]')"), false);
  const searchImages = (value: string) => window.evaluate(`(() => {
    const input = document.querySelector('#image-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await searchImages('  NEEDLE-V3  ');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#image-rows').textContent")).includes('fixture-112'), 'tag search');
  assert.equal(await window.evaluate<number>("document.querySelectorAll('#image-rows tr').length"), 1);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#local-images-panel .bulk-actions, #local-images-panel table input[type=checkbox]')"), false);
  await searchImages('no-such-tag');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#image-rows').textContent")).includes('No images match'), 'empty image search');
  assert.equal(await window.evaluate<number>("document.querySelector('#image-rows .empty-state').colSpan"), await window.evaluate<number>("document.querySelectorAll('#local-images-panel thead th').length"));
  await searchImages('needle-v3');
  await waitFor(() => window.evaluate<boolean>('!!document.querySelector(\'[aria-label="Delete fixture-112:special-needle-v3"]\')'), 'image tag result');
  await window.evaluate('document.querySelector(\'[aria-label="Delete fixture-112:special-needle-v3"]\').click()');
  assert.match(await window.evaluate<string>("document.querySelector('[role=alertdialog]').textContent"), /fixture-112:special-needle-v3/);
  await window.evaluate("document.querySelector('[role=alertdialog] .button').click()");
  assert.equal(deletedImages.length, 0);
  failDelete = true;
  await window.evaluate('document.querySelector(\'[aria-label="Delete fixture-112:special-needle-v3"]\').click()');
  await window.evaluate("document.querySelector('[role=alertdialog] .button-danger').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#images [role=alert]')?.textContent || ''")).includes('fixture image delete conflict'), 'image deletion error');
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('#refresh-images').disabled"), 'failed image deletion refresh');
  assert.equal(deletedImages.length, 0);
  failDelete = false;
  await window.evaluate('document.querySelector(\'[aria-label="Delete fixture-112:special-needle-v3"]\').click()');
  await window.evaluate("document.querySelector('[role=alertdialog] .button-danger').click()");
  await waitFor(() => deletedImages.includes('fixture-112:special-needle-v3'), 'individual image deletion');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#images [role=status]')?.textContent || ''")).includes('Image or tag deleted'), 'individual image deletion notice');
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('#refresh-images').disabled"), 'image deletion refresh');
  await searchImages('');
  await waitFor(() => window.evaluate<boolean>("document.querySelectorAll('#image-rows tr').length === 131"), 'restored image list');
  await openImage('app');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.image-history-list pre')?.textContent || ''")) === historyCommand, 'image build history');
  assert.equal(historyRequests[0], `/images/${imageId}/history`);
  assert.match(await window.evaluate<string>("document.querySelector('[role=dialog]').textContent"), /linux\/arm64/);
  assert.equal(await window.evaluate<number>("document.querySelectorAll('.image-history-list li').length"), 2);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('.image-history-list script')"), false);
  await t.test('image history collapses horizontal whitespace, preserves line breaks, and wraps long commands', async () => {
    assert.equal(await window.evaluate<string>("document.querySelector('.image-history-list pre').textContent"), historyCommand);
    const rendered = await window.evaluate<string>("document.querySelector('.image-history-list pre').innerText");
    assert.ok(rendered.startsWith('RUN echo '));
    assert.ok(rendered.endsWith('\nsecond line'));
    assert.ok(await window.evaluate<boolean>("document.querySelector('.image-history-list').scrollWidth <= document.querySelector('.image-history-list').clientWidth"));
  });
  await closeImage();
  await waitFor(() => window.evaluate<boolean>('document.activeElement?.getAttribute("aria-label") === "Image details app:latest"'), 'image dialog focus restoration');
  historyMode = 'empty';
  await openImage('app');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.image-history')?.textContent || ''")).includes('No build history is available'), 'empty image build history');
  await closeImage();
  historyMode = 'error';
  await openImage('app');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.image-history [role=alert]')?.textContent || ''")).includes('fixture history failure'), 'image build history error');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('[role=dialog]').textContent")).includes('linux/arm64'), 'image details after history error');
  await closeImage();
  historyMode = 'slow';
  const previousHistoryRequests = historyRequests.length;
  await openImage('app');
  await waitFor(() => historyRequests.length > previousHistoryRequests, 'delayed image build history');
  assert.match(await window.evaluate<string>("document.querySelector('.image-history').textContent"), /Loading build history/);
  await closeImage();
  historyMode = 'empty';
  await openImage('other');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.image-history')?.textContent || ''")).includes('No build history is available'), 'other image build history');
  assert.equal(historyRequests.at(-1), `/images/${otherImageId}/history`);
  const delayedResponse = pendingHistory.response;
  assert.ok(delayedResponse);
  delayedResponse.end(JSON.stringify(history));
  pendingHistory.response = null;
  await delay(100);
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('.image-history').textContent"), /second line/);
  await closeImage();
  failInspect = true;
  await openImage('app');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#images [role=alert]')?.textContent || ''")).includes('fixture inspection failure'), 'image details error');
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('[role=dialog]')"), false);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#pull-image.button-primary:not(:disabled)')"), true);
  await window.send('Emulation.setDeviceMetricsOverride', { width: 620, height: 560, deviceScaleFactor: 1, mobile: false });
  assert.equal(await window.evaluate<boolean>(`(() => {
    const heading = document.querySelector('#images .section-heading');
    const title = heading.firstElementChild.getBoundingClientRect();
    const button = document.querySelector('#pull-image').getBoundingClientRect();
    return title.right <= button.left && button.right <= heading.getBoundingClientRect().right;
  })()`), true);
  await window.evaluate("document.querySelector('#pull-image').click()");
  assert.equal(await window.evaluate<boolean>("document.querySelector('#pull-image-submit').disabled"), true);
  assert.equal(await window.evaluate<boolean>(`(() => {
    const dialog = document.querySelector('.pull-image-dialog').getBoundingClientRect();
    const buttons = [...document.querySelectorAll('.pull-image-dialog .dialog-actions button')];
    return dialog.top >= 0 && dialog.bottom <= innerHeight && buttons.every((button) => {
      const bounds = button.getBoundingClientRect();
      return bounds.top >= dialog.top && bounds.bottom <= dialog.bottom;
    });
  })()`), true);
  await window.send('Emulation.clearDeviceMetricsOverride');
  const getPullDialogBounds = () => window.evaluate<{ width: number; height: number; top: number; left: number }>(`(() => {
    const { width, height, top, left } = document.querySelector('.pull-image-dialog').getBoundingClientRect();
    return { width, height, top, left };
  })()`);
  const pullDialogBounds = await getPullDialogBounds();
  await window.evaluate(`(() => {
    const input = document.querySelector('#pull-hub-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'nginx');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#pull-hub-search-button').click();
  })()`);
  await waitFor(() => window.evaluate<boolean>('!!document.querySelector(\'[name="pull-hub-image"][value="library/nginx"]\')'), 'pull image search');
  assert.deepEqual(await getPullDialogBounds(), pullDialogBounds);
  await window.evaluate('document.querySelector(\'[name="pull-hub-image"][value="library/slow"]\').click()');
  await window.evaluate('document.querySelector(\'[name="pull-hub-image"][value="library/alpine"]\').click()');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#pull-hub-tag')?.value === '3.20'"), 'pull tags without latest');
  await delay(400);
  assert.equal(await window.evaluate("document.querySelector('#pull-hub-tag').value"), '3.20');
  await window.evaluate('document.querySelector(\'[name="pull-hub-image"][value="library/busybox"]\').click()');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.pull-image-dialog .create-error')?.textContent || ''")).includes('HTTP 429'), 'pull tag error');
  assert.deepEqual(await getPullDialogBounds(), pullDialogBounds);
  assert.equal(await window.evaluate<boolean>("document.querySelector('#pull-image-submit').disabled"), true);
  await window.evaluate("document.querySelector('.pull-image-dialog .create-error .text-button').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#pull-hub-tag')?.value === 'latest'"), 'pull tag retry');
  await window.evaluate('document.querySelector(\'[name="pull-hub-image"][value="library/nginx"]\').click()');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#pull-hub-tag')?.options.length === 3"), 'pull image tags');
  await window.evaluate("document.querySelector('.pull-image-dialog .hub-tags-button').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.pull-image-dialog .create-error')?.textContent || ''")).includes('HTTP 429'), 'additional pull tag error');
  await window.evaluate("document.querySelector('.pull-image-dialog .create-error .text-button').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#pull-hub-tag')?.options.length === 5"), 'additional pull tags');
  assert.deepEqual(await window.evaluate<string[]>("[...document.querySelector('#pull-hub-tag').options].map(option => option.value)"), ['latest', '1.27', '1.26', '1.25', '1.24']);
  await window.evaluate(`(() => {
    const tag = document.querySelector('#pull-hub-tag');
    tag.value = '1.25';
    tag.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#pull-image-submit').click();
  })()`);
  await waitFor(() => pendingPull.response !== null, 'public image pull');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.operation-detail')?.textContent || ''")).includes('Downloading'), 'public pull progress');
  assert.equal(await window.evaluate<boolean>("document.querySelector('.app-content').inert"), true);
  assert.equal(await window.evaluate<number>("document.querySelector('.operation-bar').value"), 25);
  assert.equal((await window.evaluate<{ error: { key: string } }>("window.desktop.selectProfile('default')")).error.key, 'errorBusy');
  assert.deepEqual(pulls[0], { repository: 'docker.io/library/nginx', tag: '1.25', auth: undefined });
  assert.equal(containerCreates, 0);
  const pullResponse = pendingPull.response;
  assert.ok(pullResponse);
  pullResponse.write(Array.from({ length: 32 }, (_, index) =>
    JSON.stringify({ status: `Waiting ${index + 1}`, id: 'fixture-layer' }) + '\n').join(''));
  await waitFor(() => window.evaluate<boolean>(`(() => {
    const log = document.querySelector('.operation-output');
    return log.value.endsWith('Waiting 32') && log.scrollHeight > log.clientHeight &&
      log.scrollHeight - log.clientHeight - log.scrollTop <= 1;
  })()`), 'the latest message in an overflowing progress log');
  await window.evaluate(`new Promise(resolve => {
    const log = document.querySelector('.operation-output');
    log.addEventListener('scroll', () => resolve(), { once: true });
    log.scrollTop = 0;
  })`);
  pullResponse.write('{"status":"Verifying","id":"fixture-layer"}\n');
  await waitFor(() => window.evaluate<boolean>(`(() => {
    const log = document.querySelector('.operation-output');
    return log.value.endsWith('Verifying') && log.scrollHeight - log.clientHeight - log.scrollTop <= 1;
  })()`), 'the log to follow new progress after scrolling back', 3000);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('.operation-bar')"), false);
  assert.match(await window.evaluate<string>("document.querySelector('.operation-output').value"), /Waiting 32\nfixture-layer: Verifying$/);
  pullResponse.end('{"status":"Downloaded"}\n');
  pendingPull.response = null;
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('#pull-image-title')"), 'completed public pull');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#image-rows').textContent")).includes('library/nginx'), 'pulled image in local list');
  assert.match(await window.evaluate<string>("document.querySelector('#images [role=status]').textContent"), /library\/nginx:1\.25/);
  await window.evaluate("document.querySelector('#my-hub-tab').click(); document.querySelector('#pull-image').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#pull-hub-manual')"), 'manual pull dialog');
  await window.evaluate("document.querySelector('#pull-hub-manual').click()");
  const setPullInput = (selector: string, value: string) => window.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await setPullInput('#pull-hub-manual-repository', '../invalid');
  assert.equal(await window.evaluate<boolean>("document.querySelector('#pull-image-submit').disabled"), true);
  await setPullInput('#pull-hub-manual-repository', 'nginx');
  await setPullInput('#pull-hub-manual-tag', '../invalid');
  assert.equal(await window.evaluate<boolean>("document.querySelector('#pull-image-submit').disabled"), true);
  await setPullInput('#pull-hub-manual-tag', 'dev-v1');
  pullMode = 'error';
  await window.evaluate("document.querySelector('#pull-image-submit').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.pull-image-dialog [role=alert]')?.textContent || ''")).includes('fixture pull failure'), 'public pull error');
  assert.equal(await window.evaluate<string>("document.querySelector('#pull-hub-manual-tag').value"), 'dev-v1');
  assert.equal(containerCreates, 0);
  pullMode = 'success';
  await window.evaluate("document.querySelector('#pull-image-submit').click()");
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('#pull-image-title')"), 'manual public pull');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#local-images-tab').getAttribute('aria-selected') === 'true'"), 'local images after pull');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#image-rows').textContent")).includes('dev-v1'), 'manually pulled image');
  assert.deepEqual(pulls.slice(1), [
    { repository: 'docker.io/nginx', tag: 'dev-v1', auth: undefined },
    { repository: 'registry-1.docker.io/library/nginx', tag: 'dev-v1', auth: undefined },
    { repository: 'docker.io/nginx', tag: 'dev-v1', auth: undefined }
  ]);
  assert.equal(containerCreates, 0);
  await window.evaluate("document.querySelector('#pull-image').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('.pull-image-dialog')"), 'pull dialog');
  await window.evaluate("document.querySelector('.pull-image-dialog .dialog-actions .button').click()");
  await waitFor(() => window.evaluate<boolean>("document.activeElement?.id === 'pull-image'"), 'pull dialog focus restoration');
});

test('Electron displays containers and reports Docker errors', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-e2e-'));
  const socketDirectory = path.join(directory, '.colima', 'default');
  fs.mkdirSync(socketDirectory, { recursive: true });
  let fail = false;
  let failAction = false;
  let failImageStart = false;
  let failImageDelete = false;
  let failPull = false;
  const operations: string[] = [];
  const createdBodies: { name: string | null; body: Record<string, unknown> }[] = [];
  const imageId = `sha256:${'a'.repeat(64)}`;
  const otherImageId = `sha256:${'b'.repeat(64)}`;
  const createdId = 'c'.repeat(64);
  let images = [
    { Id: imageId, RepoTags: ['localhost:5000/app:latest', 'localhost:5000/app:v1'], Created: 1700000000, Size: 1024 },
    { Id: otherImageId, RepoTags: ['<none>:<none>'], Created: 1700000000, Size: 512 }
  ];
  let containers = [
    { Id: '12345678901234567890', ImageID: imageId, Names: ['/web'], Image: 'nginx:latest', State: 'running', Status: 'Up 2 minutes',
      Labels: { 'io.kubernetes.pod.namespace': 'team-a', 'com.docker.compose.project': 'site' },
      Ports: [{ IP: '127.0.0.1', PublicPort: 8080, PrivatePort: 80, Type: 'tcp' }] },
    { Id: 'abcdef1234567890', ImageID: imageId, Names: ['/db'], Image: 'postgres:latest', State: 'exited', Status: 'Exited (0)',
      Labels: { 'io.kubernetes.pod.namespace': 'team-a', 'com.docker.compose.project': 'site' }, Ports: [] },
    { Id: 'abcdef1234567891', ImageID: otherImageId, Names: ['/other'], Image: 'alpine:latest', State: 'running', Status: 'Up',
      Labels: { 'io.kubernetes.pod.namespace': 'team-b' }, Ports: [] }
  ];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://localhost');
    response.setHeader('Content-Type', 'application/json');
    if (fail) {
      response.writeHead(500);
      response.end(JSON.stringify({ message: 'fixture docker failure' }));
    } else if (url.pathname.endsWith('/images/search')) {
      response.end(JSON.stringify([
        { name: 'library/nginx', description: 'Web server', is_official: true, star_count: 42 },
        { name: 'library/alpine', description: 'Alpine', is_official: true, star_count: 20 },
        { name: 'library/busybox', description: 'Busybox', is_official: true, star_count: 10 },
        { name: 'library/slow', description: 'Slow fixture', is_official: false, star_count: 0 }
      ]));
    } else if (url.pathname.endsWith('/images/create')) {
      operations.push(`pull:${url.searchParams.get('fromImage')}:${url.searchParams.get('tag')}`);
      response.write('{"status":"Downloading","id":"fixture-layer","progressDetail":{"current":25,"total":100}}\n');
      setTimeout(() => response.end(failPull ? '{"errorDetail":{"message":"fixture pull failure"}}\n' : '{"status":"Downloaded"}\n'), 900);
    } else if (url.pathname.endsWith('/images/json')) {
      response.end(JSON.stringify(images));
    } else if (url.pathname.endsWith('/containers/json')) {
      response.end(JSON.stringify(url.searchParams.get('all') === 'true' ? containers : containers.filter((item) => item.State === 'running' || item.State === 'paused')));
    } else if (url.pathname.endsWith('/containers/create')) {
      let body = '';
      request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
      request.on('end', () => {
        operations.push(`create:${url.searchParams.get('name')}`);
        createdBodies.push({ name: url.searchParams.get('name'), body: JSON.parse(body) });
        response.writeHead(201);
        response.end(JSON.stringify({ Id: createdId }));
      });
    } else if (url.pathname.endsWith(`/containers/${createdId}/start`)) {
      if (failImageStart) {
        setTimeout(() => {
          response.writeHead(500);
          response.end(JSON.stringify({ message: 'fixture image start failure' }));
        }, 500);
        return;
      }
      operations.push(`start:${createdId}`);
      response.writeHead(204);
      response.end();
    } else if (request.method === 'DELETE' && url.pathname.includes('/images/')) {
      const reference = decodeURIComponent(url.pathname.slice(url.pathname.indexOf('/images/') + '/images/'.length));
      if (failImageDelete && reference.endsWith(':v1')) {
        response.writeHead(409);
        response.end(JSON.stringify({ message: 'fixture image delete conflict' }));
        return;
      }
      operations.push(`delete-image:${reference}`);
      images = images.map((image) => ({ ...image, RepoTags: image.RepoTags.filter((tag) => tag !== reference) }))
        .filter((image) => image.RepoTags.length > 0);
      response.end(JSON.stringify([{ Untagged: reference }]));
    } else if (url.pathname.endsWith('/info')) {
      response.end(JSON.stringify({ NCPU: 2, MemTotal: 1048576 }));
    } else if (url.pathname.endsWith('/stats')) {
      response.end(JSON.stringify({
        cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 2000, online_cpus: 2 },
        precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
        memory_stats: { usage: 200, stats: { inactive_file: 50 } }
      }));
    } else if (url.pathname.endsWith('/history')) {
      response.end('[]');
    } else if (url.pathname.includes('/images/') && url.pathname.endsWith('/json')) {
      response.end(JSON.stringify({ Id: decodeURIComponent(url.pathname).includes('docker.io/') ? imageId : 'sha256:image', RepoTags: ['nginx:latest'], Created: '2026-01-01T00:00:00Z', Os: 'linux', Architecture: 'arm64', Size: 512 }));
    } else if (url.pathname.endsWith('/json')) {
      response.end(JSON.stringify({ Image: 'sha256:image', State: { StartedAt: '2026-01-01T00:00:00Z' } }));
    } else {
      const match = url.pathname.match(/\/containers\/([^/]+)(?:\/([^/]+))?$/);
      const id = match?.[1];
      const action = request.method === 'DELETE' ? 'remove' : match?.[2];
      const container = containers.find((item) => item.Id === id);
      if (!id || !action || !container) {
        response.writeHead(404);
        response.end(JSON.stringify({ message: 'container not found' }));
        return;
      }
      if (failAction && action === 'start') {
        response.writeHead(500);
        response.end(JSON.stringify({ message: 'fixture action failure' }));
        return;
      }
      operations.push(`${action}:${id}`);
      if (action === 'remove') containers = containers.filter((item) => item.Id !== id);
      if (action === 'start') { container.State = 'running'; container.Status = 'Up'; }
      if (action === 'stop') { container.State = 'exited'; container.Status = 'Exited'; }
      if (action === 'pause') { container.State = 'paused'; container.Status = 'Paused'; }
      if (action === 'unpause') { container.State = 'running'; container.Status = 'Up'; }
      response.writeHead(204);
      response.end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path.join(socketDirectory, 'docker.sock'), resolve);
  });
  const executable: string = require('electron');
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: directory,
    PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
    FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n',
    FAKE_COLIMA_LOG: path.join(directory, 'commands.log')
  };
  delete environment.FAKE_COLIMA_ERROR;
  const child = spawn(executable, [path.join(root, 'test', 'fixtures', 'hub-tags-entry.cjs'), `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const window = await connectToWindow(child, () => output);
  await window.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  t.after(() => window.socket.close());
  await waitFor(async () => (await window.evaluate<string | undefined>("document.querySelector('#total-count')?.textContent")) === '1', 'instance list');
  await window.send('Emulation.setDeviceMetricsOverride', {
    width: 1024, height: 680, deviceScaleFactor: 1, mobile: false
  });
  const previousScroll = await window.evaluate<number>(`(() => {
    const content = document.querySelector('.main-content');
    content.scrollTop = content.scrollHeight;
    return content.scrollTop;
  })()`);
  assert.ok(previousScroll > 0, 'instance page should scroll before navigation');
  await window.evaluate("document.querySelector('#nav-containers').click()");
  await waitFor(async () => await window.evaluate<boolean>("document.querySelector('#nav-containers').getAttribute('aria-current') === 'page'"), 'container page');
  assert.equal(await window.evaluate<number>("document.querySelector('.main-content').scrollTop"), 0, 'navigation should show the top of the new page');
  await window.send('Emulation.clearDeviceMetricsOverride');
  await changeLanguage(window, 'en-US');
  const row = await waitFor(async () => {
    const text = await window.evaluate<string>("document.querySelector('#container-rows')?.textContent || ''");
    return text.includes('nginx:latest') && text;
  }, 'Docker container list');
  assert.match(row, /web/);
  assert.match(row, /123456789012/);
  assert.match(row, /127\.0\.0\.1:8080/);
  assert.equal(await window.evaluate('typeof require'), 'undefined');
  await assertFixedWindowLayout(window);
  await assertContainerActionsVisible(window);
  assert.equal(await window.evaluate<boolean>(`[...document.querySelectorAll('#container-rows .actions-column button')].every((button) =>
    !!button.querySelector('svg') && !!button.getAttribute('aria-label') && !!button.getAttribute('title') && !button.textContent.trim())`), true);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#containers .bulk-actions, #container-rows input[type=checkbox], #containers th[data-column=selection]')"), false);
  const originalContainers = containers;
  const template = containers[1];
  assert.ok(template);
  containers = [...containers, ...Array.from({ length: 120 }, (_, index) => ({
    ...template, Id: (index + 1000).toString(16).padStart(64, '0'), Names: [`/fixture-${index}`],
    State: index === 0 ? 'dead' : template.State, Status: index === 0 ? 'Dead' : template.Status,
    Labels: { 'io.kubernetes.pod.namespace': 'team-b', 'com.docker.compose.project': index === 0 ? 'empty-group' : '' }
  }))];
  await window.evaluate("document.querySelector('#refresh-containers').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('[aria-label=\"More actions for fixture-119\"]')"), 'large container list');
  await window.evaluate(`new Promise((resolve) => {
    const table = document.querySelector('#containers .container-table');
    table.scrollIntoView({ block: 'end' });
    table.scrollTop = 0;
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`);
  const wheelPoint = await window.evaluate<{ x: number; y: number }>(`(() => {
    const rect = document.querySelector('#containers .container-table').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  await window.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...wheelPoint, deltaX: 0, deltaY: 400 });
  const wheelScroll = await waitFor(() => window.evaluate<number>("document.querySelector('#containers .container-table').scrollTop"), 'mouse wheel scrolling');
  await window.evaluate("document.querySelector('#containers .container-table').focus()");
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 });
  await waitFor(async () => (await window.evaluate<number>("document.querySelector('#containers .container-table').scrollTop")) > wheelScroll, 'keyboard scrolling');
  await window.evaluate(`new Promise((resolve) => {
    const table = document.querySelector('#containers .container-table');
    table.scrollTop = table.scrollHeight;
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`);
  const scrolling = await window.evaluate<{ scrollHeight: number; height: number; scrollTop: number; headerTop: number; tableTop: number }>(`(() => {
    const table = document.querySelector('#containers .container-table');
    return { scrollHeight: table.scrollHeight, height: table.clientHeight, scrollTop: table.scrollTop,
      headerTop: table.querySelector('th').getBoundingClientRect().top, tableTop: table.getBoundingClientRect().top };
  })()`);
  assert.ok(scrolling.scrollHeight > scrolling.height && scrolling.scrollTop > 0, 'long container lists must scroll');
  assert.ok(Math.abs(scrolling.headerTop - scrolling.tableTop) <= 2, 'column headings must stay visible while scrolling');
  await window.evaluate("window.desktop.setTheme('light')");
  const trigger = await window.evaluate<{ x: number; y: number; hit: boolean }>(`(() => {
    const button = document.querySelector('[aria-label="More actions for fixture-119"]');
    const rect = button.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    return { x, y, hit: button.contains(document.elementFromPoint(x, y)) };
  })()`);
  assert.equal(trigger.hit, true, 'last row menu trigger must be clickable');
  await window.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: trigger.x, y: trigger.y, button: 'left', clickCount: 1 });
  await window.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: trigger.x, y: trigger.y, button: 'left', clickCount: 1 });
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('.container-action-popup')"), 'last row action menu');
  const popup = await window.evaluate<{ visible: boolean; above: boolean; background: string; hit: boolean; focused: string }>(`(() => {
    const menu = document.querySelector('.container-action-popup');
    const rect = menu.getBoundingClientRect();
    const trigger = document.querySelector('[aria-label="More actions for fixture-119"]').getBoundingClientRect();
    const item = menu.querySelector('button:not(:disabled)');
    const itemRect = item.getBoundingClientRect();
    return { visible: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight,
      above: rect.bottom <= trigger.top, background: getComputedStyle(menu).backgroundColor,
      hit: document.elementFromPoint(itemRect.left + 5, itemRect.top + itemRect.height / 2) === item,
      focused: document.activeElement?.dataset.action };
  })()`);
  assert.equal(popup.visible && popup.above && popup.hit, true, 'menu must remain visible and clickable near the viewport edge');
  assert.equal(popup.background, 'rgb(255, 255, 255)');
  assert.equal(popup.focused, 'start');
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
  assert.equal(await window.evaluate<string>("document.activeElement?.dataset.action"), 'logs');
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.container-action-popup') && document.activeElement?.getAttribute('aria-label') === 'More actions for fixture-119'"), 'menu Escape dismissal');
  await openContainerMenu(window, 'fixture-119');
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.container-action-popup') && document.activeElement?.getAttribute('aria-label') === 'Delete fixture-119'"), 'menu Tab navigation');
  await openContainerMenu(window, 'fixture-119');
  await window.evaluate("document.querySelector('#container-search').focus()");
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.container-action-popup')"), 'menu focus dismissal');
  await openContainerMenu(window, 'fixture-119');
  await window.evaluate("document.querySelector('#containers .container-table').scrollTop -= 80");
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.container-action-popup')"), 'menu scroll dismissal');
  await window.evaluate(`new Promise((resolve) => {
    const table = document.querySelector('#containers .container-table');
    table.scrollTop = table.scrollHeight;
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`);
  await window.evaluate("window.desktop.setTheme('dark')");
  await waitFor(() => window.evaluate<boolean>("matchMedia('(prefers-color-scheme: dark)').matches"), 'dark theme');
  await openContainerMenu(window, 'fixture-119');
  assert.equal(await window.evaluate<string>("getComputedStyle(document.querySelector('.container-action-popup')).backgroundColor"), 'rgb(41, 47, 58)');
  await window.evaluate("document.querySelector('[aria-label=\"More actions for fixture-119\"]').click(); window.desktop.setTheme('light')");
  await window.evaluate(`new Promise((resolve) => {
    document.querySelector('#containers .container-table').scrollTop = 0;
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`);
  await openContainerMenu(window, 'empty-group');
  assert.equal(await window.evaluate<boolean>("document.activeElement === document.querySelector('.container-action-popup') && [...document.querySelectorAll('.container-action-popup button')].every((button) => button.disabled)"), true);
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.container-action-popup') && document.activeElement?.getAttribute('aria-label') === 'More actions for empty-group'"), 'disabled menu dismissal');
  containers = originalContainers;
  await window.evaluate("document.querySelector('#refresh-containers').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('[aria-label=\"More actions for web\"]') && !document.querySelector('[aria-label=\"More actions for fixture-119\"]')"), 'restored container list');
  const tableColumns = ['name', 'id', 'image', 'status', 'ports', 'cpu', 'started', 'namespace', 'actions'];
  assert.equal(await window.evaluate<number>("document.querySelectorAll('#containers th .column-resizer').length"), tableColumns.length);
  for (const column of tableColumns) {
    const selector = `#containers th[data-column="${column}"]`;
    const neighbor = column === 'name' ? 'id' : 'name';
    const neighborSelector = `#containers th[data-column="${neighbor}"]`;
    const delta = column === 'actions' ? -10 : 32;
    await window.evaluate(`new Promise((resolve) => {
      document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'nearest', inline: 'center' });
      requestAnimationFrame(() => resolve(true));
    })`);
    const before = await window.evaluate<{ x: number; y: number; width: number; neighborWidth: number; hit: boolean }>(`(() => {
      const header = document.querySelector(${JSON.stringify(selector)});
      const element = header.querySelector('.column-resizer');
      const handle = element.getBoundingClientRect();
      const x = handle.left + handle.width / 2;
      const y = handle.top + handle.height / 2;
      return { x, y, width: header.getBoundingClientRect().width, hit: document.elementFromPoint(x, y) === element,
        neighborWidth: document.querySelector(${JSON.stringify(neighborSelector)}).getBoundingClientRect().width };
    })()`);
    assert.ok(before.hit, `${column} resize handle must be clickable at ${before.x},${before.y}`);
    await window.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: before.x, y: before.y });
    await window.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: before.x, y: before.y, button: 'left', clickCount: 1 });
    await window.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: before.x + delta, y: before.y, button: 'left', buttons: 1 });
    await window.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: before.x + delta, y: before.y, button: 'left', clickCount: 1 });
    await window.evaluate("new Promise((resolve) => requestAnimationFrame(() => resolve(true)))");
    const after = await waitFor(async () => {
      const width = await window.evaluate<number>(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().width`);
      return Math.abs(width - before.width - delta) <= 2 && width;
    }, `${column} column resize`);
    assert.ok(Math.abs(after - before.width - delta) <= 2, `${column} should change by the dragged distance`);
    const neighborWidth = await window.evaluate<number>(`document.querySelector(${JSON.stringify(neighborSelector)}).getBoundingClientRect().width`);
    assert.ok(Math.abs(neighborWidth - before.neighborWidth) <= 2, `${neighbor} should not change when resizing ${column}`);
  }
  await window.evaluate("document.querySelector('#containers .table-container').scrollLeft = 0");
  assert.equal(await window.evaluate<boolean>(`[...document.querySelectorAll('#container-rows .actions-column button')].every((control) => {
    const rect = control.getBoundingClientRect();
    const cell = control.closest('.actions-column').getBoundingClientRect();
    return rect.left >= cell.left - 1 && rect.right <= cell.right + 1;
  })`), true, 'action icons must fit after resizing their column');
  const idHandle = await window.evaluate<{ x: number; y: number }>(`(() => {
    const rect = document.querySelector('#containers th[data-column=id] .column-resizer').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  })()`);
  await window.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...idHandle, button: 'left', clickCount: 1 });
  await window.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: idHandle.x - 100, y: idHandle.y, button: 'left', buttons: 1 });
  await window.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: idHandle.x - 100, y: idHandle.y, button: 'left', clickCount: 1 });
  const minimumId = await waitFor(async () => {
    const width = await window.evaluate<number>("document.querySelector('#containers th[data-column=id]').getBoundingClientRect().width");
    return Math.abs(width - 70) <= 1 && width;
  }, 'minimum column width');
  assert.ok(minimumId >= 69);
  const beforeKeyboard = await window.evaluate<number>("document.querySelector('#containers th[data-column=name]').getBoundingClientRect().width");
  await window.evaluate(`(() => {
    const handle = document.querySelector('#containers th[data-column=name] .column-resizer');
    handle.focus();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  })()`);
  const afterKeyboard = await waitFor(async () => {
    const width = await window.evaluate<number>("document.querySelector('#containers th[data-column=name]').getBoundingClientRect().width");
    return Math.abs(width - beforeKeyboard + 10) <= 2 && width;
  }, 'keyboard column resize');
  assert.ok(afterKeyboard < beforeKeyboard);
  const resizedName = await window.evaluate<number>("document.querySelector('#containers th[data-column=name]').getBoundingClientRect().width");
  await window.evaluate("document.querySelector('#refresh-containers').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('nginx:latest'), 'refreshed containers');
  assert.equal(await window.evaluate<number>("document.querySelector('#containers th[data-column=name]').getBoundingClientRect().width"), resizedName);
  await window.evaluate("document.querySelector('.image-link').click()");
  const image = await waitFor(async () => {
    const text = await window.evaluate<string>("document.querySelector('[role=dialog]')?.textContent || ''");
    return text.includes('sha256:image') && text;
  }, 'image details');
  assert.match(image, /linux\/arm64/);
  await window.evaluate("document.querySelector('[role=dialog] button').click()");
  const webContainer = containers[0];
  assert.ok(webContainer);
  webContainer.Image = imageId;
  const otherContainer = containers[2];
  assert.ok(otherContainer);
  otherContainer.Image = otherImageId;
  await window.evaluate("document.querySelector('#refresh-containers').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('localhost:5000/app:latest'), 'resolved image tag');
  const imageNames = await window.evaluate<{ text: string; title: string }[]>(`[...document.querySelectorAll('#container-rows .image-link')].map((button) => ({ text: button.textContent, title: button.title }))`);
  assert.equal(imageNames[0]?.text, 'localhost:5000/app:latest (+1)');
  assert.match(imageNames[0]?.title ?? '', /localhost:5000\/app:v1/);
  assert.equal(imageNames[2]?.text, '<none>');
  assert.ok(imageNames.every((item) => !item.text.includes('sha256:')));
  const longImageName = `registry.example/${'a'.repeat(96)}:latest`;
  webContainer.Image = longImageName;
  await window.evaluate("document.querySelector('#refresh-containers').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes(longImageName), 'container with long image name');
  await window.evaluate("document.querySelector('.image-link').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#image-title')?.textContent || ''")).includes(longImageName), 'long image details');
  const imageLayout = await window.evaluate<{ titleOverflow: number; dialogOverflow: number }>(`(() => {
    const title = document.querySelector('#image-title');
    const dialog = title.closest('.confirm-dialog');
    return {
      titleOverflow: title.scrollWidth - title.clientWidth,
      dialogOverflow: dialog.scrollWidth - dialog.clientWidth
    };
  })()`);
  assert.ok(imageLayout.titleOverflow <= 1, 'long image name must wrap within its title');
  assert.ok(imageLayout.dialogOverflow <= 1, 'long image name must not overflow the dialog');
  await window.evaluate("document.querySelector('[role=dialog] button').click()");
  webContainer.Image = 'nginx:latest';
  otherContainer.Image = 'alpine:latest';
  await window.evaluate("document.querySelector('#refresh-containers').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('nginx:latest'), 'restored container image');
  await window.evaluate("document.querySelector('#create-container').click()");
  await waitFor(async () => await window.evaluate<number>("document.querySelector('#create-local-image')?.options.length || 0") > 1, 'local image choices');
  await window.evaluate("document.querySelector('#create-tab-preview').click()");
  assert.match(await window.evaluate<string>("document.querySelector('#create-panel-preview').textContent"), /Select a valid image/);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#copy-create-command')"), false);
  await window.evaluate("document.querySelector('#create-tab-image').click()");
  await window.evaluate(`(() => {
    const select = document.querySelector('#create-local-image');
    select.value = '0'; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const setCreateInput = async (selector: string, value: string) => {
    await window.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, ${JSON.stringify(value)});
      element.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  };
  const openEntry = async (selector: string) => {
    await window.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('#entry-editor-title')"), 'entry editor');
  };
  const saveEntry = async () => {
    await window.evaluate("document.querySelector('#entry-editor-save').click()");
    await waitFor(async () => !(await window.evaluate<boolean>("!!document.querySelector('#entry-editor-title')")), 'saved entry');
  };
  const cancelEntry = async () => {
    await window.evaluate("document.querySelector('.entry-editor .dialog-actions button[type=button]').click()");
    await waitFor(async () => !(await window.evaluate<boolean>("!!document.querySelector('#entry-editor-title')")), 'cancelled entry');
  };
  const switchCreateTab = async (tab: string) => {
    await window.evaluate(`document.querySelector(${JSON.stringify(`#create-tab-${tab}`)}).click()`);
    await waitFor(() => window.evaluate<boolean>(`document.querySelector(${JSON.stringify(`#create-tab-${tab}`)}).getAttribute('aria-selected') === 'true'`), `${tab} tab`);
  };
  assert.deepEqual(await window.evaluate<string[]>("[...document.querySelectorAll('.create-tabs [role=tab]')].map(tab => tab.textContent)"),
    ['Image', 'Network & ports', 'Mounts', 'Environment variables', 'Advanced', 'Create command']);
  await window.evaluate(`(() => {
    const tab = document.querySelector('#create-tab-image');
    tab.focus();
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  })()`);
  assert.equal(await window.evaluate("document.activeElement.id"), 'create-tab-network');
  assert.equal(await window.evaluate("document.querySelector('[role=tabpanel]').id"), 'create-panel-network');
  await switchCreateTab('image');
  await setCreateInput('#create-container-name', 'demo-local');
  await switchCreateTab('network');
  assert.match(await window.evaluate<string>("document.querySelector('#create-port-rows').textContent"), /No port mappings yet/);

  await openEntry('#add-container-port');
  assert.equal(await window.evaluate<boolean>("document.querySelector('.create-container-dialog').closest('.dialog-backdrop').inert"), true);
  assert.equal(await window.evaluate("document.activeElement.id"), 'entry-port-ip');
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', modifiers: 8, windowsVirtualKeyCode: 9 });
  await window.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', modifiers: 8, windowsVirtualKeyCode: 9 });
  assert.equal(await window.evaluate("document.activeElement.id"), 'entry-editor-save');
  await setCreateInput('#entry-port-container', '80');
  await window.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await window.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(async () => !(await window.evaluate<boolean>("!!document.querySelector('#entry-editor-title')")), 'dismissed port editor');
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#create-container-title')"), true);
  await waitFor(async () => await window.evaluate<boolean>("document.activeElement?.id === 'add-container-port'"), 'port editor focus restoration');
  assert.match(await window.evaluate<string>("document.querySelector('#create-port-rows').textContent"), /No port mappings yet/);

  await openEntry('#add-container-port');
  await setCreateInput('#entry-port-host', '8080');
  await setCreateInput('#entry-port-container', '80');
  await saveEntry();
  assert.match(await window.evaluate<string>("document.querySelector('#create-port-rows').textContent"), /127\.0\.0\.1.*8080.*80.*TCP/);

  await openEntry('#add-container-port');
  await setCreateInput('#entry-port-host', '8080');
  await setCreateInput('#entry-port-container', '81');
  await window.evaluate("document.querySelector('#entry-editor-save').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.entry-editor [role=alert]')?.textContent || ''")).includes('duplicate host port'), 'duplicate port validation');
  await cancelEntry();
  await openEntry('#add-container-port');
  await setCreateInput('#entry-port-ip', 'not-an-ip');
  await setCreateInput('#entry-port-container', '53');
  await window.evaluate("document.querySelector('#entry-editor-save').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.entry-editor [role=alert]')?.textContent || ''")).includes('Invalid port or host IP'), 'IP address validation');
  await cancelEntry();

  await openEntry('#add-container-port');
  await setCreateInput('#entry-port-container', '53');
  await window.evaluate(`(() => {
    const select = document.querySelector('#entry-port-protocol');
    select.value = 'udp'; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await saveEntry();
  assert.match(await window.evaluate<string>("document.querySelector('#create-port-rows').textContent"), /Automatic.*53.*UDP/);
  await openEntry('[aria-label="Edit port 1"]');
  await setCreateInput('#entry-port-host', '8081');
  await saveEntry();
  await openEntry('[aria-label="Edit port 1"]');
  await setCreateInput('#entry-port-host', '9090');
  await cancelEntry();
  assert.match(await window.evaluate<string>("document.querySelector('#create-port-rows').textContent"), /8081/);
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('#create-port-rows').textContent"), /9090/);
  await window.evaluate('document.querySelector(\'[aria-label="Remove port 2"]\').click()');
  assert.equal(await window.evaluate<number>("document.querySelectorAll('#create-port-rows tr').length"), 1);

  await switchCreateTab('environment');
  assert.ok(await window.evaluate<number>(`Number(getComputedStyle([...document.querySelectorAll('.create-subheading strong')]
    .find((element) => element.textContent === 'Environment variables')).fontWeight)`) >= 600);
  assert.match(await window.evaluate<string>("document.querySelector('#create-environment-rows').textContent"), /No environment variables yet/);
  await openEntry('#add-container-environment');
  await setCreateInput('#entry-env-name', 'GREETING');
  await setCreateInput('#entry-env-value', 'hello');
  await saveEntry();
  await openEntry('#add-container-environment');
  await setCreateInput('#entry-env-name', 'TEMP');
  await setCreateInput('#entry-env-value', 'discard');
  await saveEntry();
  await openEntry('[aria-label="Edit variable TEMP"]');
  await setCreateInput('#entry-env-name', 'GREETING');
  await window.evaluate("document.querySelector('#entry-editor-save').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.entry-editor [role=alert]')?.textContent || ''")).includes('unique KEY=VALUE'), 'duplicate environment validation');
  await cancelEntry();
  await openEntry('[aria-label="Edit variable GREETING"]');
  await setCreateInput('#entry-env-value', 'hello=world');
  await saveEntry();
  await window.evaluate('document.querySelector(\'[aria-label="Remove variable TEMP"]\').click()');
  await openEntry('#add-container-environment');
  await setCreateInput('#entry-env-name', 'EMPTY');
  await saveEntry();
  assert.match(await window.evaluate<string>("document.querySelector('#create-environment-rows').textContent"), /GREETING.*hello=world.*EMPTY.*\(empty\)/);

  await switchCreateTab('mounts');
  await window.evaluate(`(() => {
    document.querySelector('#add-container-mount').click();
  })()`);
  assert.equal(await window.evaluate("document.querySelector('.create-mount-row select').value"), 'bind');
  await window.send('Emulation.setDeviceMetricsOverride', {
    width: 620, height: 560, deviceScaleFactor: 1, mobile: false
  });
  const createLayout = await window.evaluate<{ panelHeight: number; dialogOverflow: number; rowOverflow: number; footerBottom: number; viewportHeight: number }>(`(() => {
    const dialog = document.querySelector('.create-container-dialog');
    const panel = document.querySelector('.create-tab-panel');
    const row = document.querySelector('.create-mount-row');
    return {
      panelHeight: panel.clientHeight, dialogOverflow: dialog.scrollWidth - dialog.clientWidth,
      rowOverflow: row.scrollWidth - row.clientWidth,
      footerBottom: dialog.querySelector('.dialog-actions').getBoundingClientRect().bottom, viewportHeight: window.innerHeight
    };
  })()`);
  assert.ok(createLayout.panelHeight > 100, 'tab content should remain usable in a small window');
  assert.ok(createLayout.dialogOverflow <= 1 && createLayout.rowOverflow <= 1, 'mount settings should fit the dialog');
  assert.ok(createLayout.footerBottom <= createLayout.viewportHeight, 'creation actions should remain visible');
  await window.send('Emulation.clearDeviceMetricsOverride');
  await switchCreateTab('preview');
  assert.match(await window.evaluate<string>("document.querySelector('#create-panel-preview').textContent"), /mount/i);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#copy-create-command')"), false);
  await window.evaluate("document.querySelector('#create-container-submit').click()");
  assert.equal(await window.evaluate("document.querySelector('[role=tabpanel]').id"), 'create-panel-mounts');
  assert.equal(createdBodies.length, 0, 'invalid settings on another tab must not create a container');
  await window.evaluate(`(() => {
    const inputs = document.querySelectorAll('.create-mount-row input:not([type=checkbox])');
    for (const [input, value] of [[inputs[0], '/Users/example/Downloads'], [inputs[1], '/downloads']]) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    document.querySelector('.create-mount-row input[type=checkbox]').click();
  })()`);
  await window.evaluate("document.querySelector('#add-container-mount').click()");
  assert.equal(await window.evaluate("document.querySelectorAll('.create-mount-row select')[1].value"), 'bind');
  await window.evaluate(`(() => {
    const select = document.querySelectorAll('.create-mount-row select')[1];
    select.value = 'volume';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await window.evaluate(`(() => {
    const row = document.querySelectorAll('.create-mount-row')[1];
    const inputs = row.querySelectorAll('input:not([type=checkbox])');
    for (const [input, value] of [[inputs[0], 'app-data'], [inputs[1], '/data']]) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    row.querySelector('input[type=checkbox]').click();
  })()`);
  await switchCreateTab('advanced');
  await assertFixedTextarea(window, '#create-command');
  await setCreateInput('#create-command', 'echo\nhello world');
  await switchCreateTab('image');
  await window.evaluate(`(() => {
    document.querySelector('#create-start').click();
  })()`);
  await switchCreateTab('preview');
  const commandPreview = await window.evaluate<string>("document.querySelector('#create-command-preview').textContent");
  assert.ok(commandPreview.startsWith(`docker --host unix://${path.join(socketDirectory, 'docker.sock')} create --pull=never`));
  assert.match(commandPreview, /--name demo-local/);
  assert.match(commandPreview, /--publish 127\.0\.0\.1:8081:80\/tcp/);
  assert.match(commandPreview, /--mount type=bind,source=\/Users\/example\/Downloads,target=\/downloads,readonly/);
  assert.match(commandPreview, /--mount type=volume,source=app-data,target=\/data,readonly/);
  assert.match(commandPreview, /--env GREETING=hello=world/);
  assert.match(commandPreview, /--env EMPTY=/);
  assert.match(commandPreview, /echo 'hello world'$/);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#create-panel-preview input, #create-panel-preview textarea, #create-panel-preview [contenteditable=true]')"), false);
  await window.evaluate(`(() => {
    const tab = document.querySelector('#create-tab-preview');
    tab.focus();
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
  })()`);
  assert.equal(await window.evaluate("document.activeElement.id"), 'create-container-submit');
  await window.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))");
  assert.equal(await window.evaluate("document.activeElement.id"), 'create-tab-preview');
  assert.equal(await window.evaluate("typeof navigator.clipboard?.writeText"), 'function');
  await window.evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async () => { throw new Error('fixture clipboard failure'); }
  } })`);
  await window.evaluate("document.querySelector('#copy-create-command').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#create-panel-preview [role=alert]')?.textContent || ''")).includes('fixture clipboard failure'), 'clipboard error');
  await window.evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async (value) => { window.__copiedCreateCommand = value; }
  } })`);
  await window.evaluate("document.querySelector('#copy-create-command').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#copy-create-command').textContent === 'Copied'"), 'copied command');
  assert.equal(await window.evaluate("window.__copiedCreateCommand"), commandPreview);
  await switchCreateTab('image');
  await window.evaluate("document.querySelector('#create-start').click()");
  await switchCreateTab('preview');
  assert.match(await window.evaluate<string>("document.querySelector('#create-command-preview').textContent"), / run --detach --pull=never/);
  assert.equal(await window.evaluate("document.querySelector('#copy-create-command').textContent"), 'Copy command');
  await switchCreateTab('image');
  await window.evaluate("document.querySelector('#create-start').click()");
  await switchCreateTab('preview');
  await window.evaluate("document.querySelector('#create-container-submit').click()");
  await waitFor(async () => !(await window.evaluate<boolean>("!!document.querySelector('#create-container-title')")), 'local container creation');
  assert.equal(createdBodies[0]?.name, 'demo-local');
  assert.deepEqual(createdBodies[0]?.body, {
    Image: imageId, name: 'demo-local', Env: ['GREETING=hello=world', 'EMPTY='], Cmd: ['echo', 'hello world'],
    ExposedPorts: { '80/tcp': {} },
    HostConfig: { PortBindings: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8081' }] },
      Mounts: [
        { Type: 'bind', Source: '/Users/example/Downloads', Target: '/downloads', ReadOnly: true },
        { Type: 'volume', Source: 'app-data', Target: '/data', ReadOnly: true }
      ] }
  });
  assert.ok(!operations.includes(`start:${createdId}`), 'create-only must not start the container');
  assert.match(await window.evaluate<string>("document.querySelector('#containers .notice').textContent"), /not in a Kubernetes namespace/);

  await window.evaluate("document.querySelector('#create-container').click()");
  await waitFor(async () => await window.evaluate<boolean>("document.querySelectorAll('[name=image-source]').length === 2"), 'image source choices');
  await window.evaluate("document.querySelectorAll('[name=image-source]')[1].click()");
  await window.evaluate(`(() => {
    const input = document.querySelector('#hub-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'nginx');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#hub-search-button').click();
  })()`);
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('[name=hub-image]')"), 'Hub search results');
  assert.match(await window.evaluate<string>("document.querySelector('.hub-results').textContent"), /Official image.*42 stars/);
  await window.evaluate('document.querySelector(\'[name="hub-image"][value="library/slow"]\').click()');
  await window.evaluate('document.querySelector(\'[name="hub-image"][value="library/alpine"]\').click()');
  await waitFor(async () => await window.evaluate<boolean>("document.querySelector('#hub-tag')?.value === '3.20'"), 'tags without latest');
  const missingLatest = await window.evaluate<{ options: string[]; disabled: boolean; value: string }>(`(() => {
    const select = document.querySelector('#hub-tag');
    return { options: [...select.options].map((option) => option.value), disabled: select.options[0].disabled, value: select.value };
  })()`);
  assert.deepEqual(missingLatest, { options: ['latest', '3.20', '3.18'], disabled: true, value: '3.20' });
  await delay(400);
  assert.equal(await window.evaluate("document.querySelector('#hub-tag').value"), '3.20', 'stale tag responses must not replace the current image');

  await window.evaluate('document.querySelector(\'[name="hub-image"][value="library/busybox"]\').click()');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.create-error')?.textContent || ''")).includes('HTTP 429'), 'tag loading error');
  assert.equal(await window.evaluate<boolean>("document.querySelector('#create-container-submit').disabled"), true);
  await window.evaluate("document.querySelector('.create-error .text-button').click()");
  await waitFor(async () => await window.evaluate<boolean>("document.querySelector('#hub-tag')?.value === 'latest'"), 'tag loading retry');

  await window.evaluate('document.querySelector(\'[name="hub-image"][value="library/nginx"]\').click()');
  await waitFor(async () => await window.evaluate<number>("document.querySelector('#hub-tag')?.options.length || 0") === 3, 'initial sorted tags');
  assert.deepEqual(await window.evaluate<string[]>("[...document.querySelector('#hub-tag').options].map(option => option.value)"), ['latest', '1.27', '1.25']);
  await window.evaluate("document.querySelector('.hub-tags-button').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.create-error')?.textContent || ''")).includes('HTTP 429'), 'additional tag page error');
  assert.equal(await window.evaluate("document.querySelector('#hub-tag').value"), 'latest');
  await window.evaluate("document.querySelector('.create-error .text-button').click()");
  await waitFor(async () => await window.evaluate<number>("document.querySelector('#hub-tag')?.options.length || 0") === 5, 'additional sorted tags');
  assert.deepEqual(await window.evaluate<string[]>("[...document.querySelector('#hub-tag').options].map(option => option.value)"), ['latest', '1.27', '1.26', '1.25', '1.24']);
  await window.evaluate(`(() => {
    const tag = document.querySelector('#hub-tag');
    tag.value = '1.25';
    tag.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await switchCreateTab('preview');
  assert.match(await window.evaluate<string>("document.querySelector('#create-command-preview').textContent"),
    / pull docker\.io\/library\/nginx:1\.25 && \\\ndocker --host .* run --detach --pull=never/);
  failPull = true;
  await window.evaluate("document.querySelector('#create-container-submit').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.create-progress')?.textContent || ''")).includes('Pulling'), 'pull progress');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.operation-bar')?.value === 25"), 'image layer progress');
  assert.match(await window.evaluate<string>("document.querySelector('.operation-dialog').textContent"), /Layer fixture-layer.*Downloading.*25 B.*100 B/);
  assert.equal(await window.evaluate<number>("document.querySelector('.operation-bar').max"), 100);
  assert.equal(await window.evaluate<boolean>("document.querySelector('.app-content').inert"), true);
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.create-error')?.textContent || ''")).includes('fixture pull failure'), 'pull error');
  assert.equal(await window.evaluate<boolean>("!document.querySelector('.operation-dialog') && !document.querySelector('.app-content').inert"), true);
  assert.equal(await window.evaluate<boolean>("document.querySelector('#create-container-submit').disabled"), false);
  assert.equal(createdBodies.length, 1, 'failed pulls must not create containers');
  failPull = false;
  failImageStart = true;
  await window.evaluate("document.querySelector('#create-container-submit').click()");
  const startError = await waitFor(async () => {
    const text = await window.evaluate<string>("document.querySelector('.create-error')?.textContent || ''");
    return text.includes('fixture image start failure') && text;
  }, 'created container start error');
  assert.match(startError, new RegExp(`Container ${createdId} was created but failed to start`));
  assert.equal(createdBodies.length, 2, 'a failed start must report the existing container');
  failImageStart = false;
  await window.evaluate("document.querySelector('#create-container-submit').click()");
  await waitFor(async () => !(await window.evaluate<boolean>("!!document.querySelector('#create-container-title')")), 'Hub container creation');
  assert.ok(operations.includes('pull:docker.io/library/nginx:1.25'));
  assert.deepEqual(createdBodies[2]?.body, { Image: imageId });
  assert.ok(operations.includes(`start:${createdId}`));

  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.container-overview').textContent")).includes('40.00%'), 'container metrics');
  await window.evaluate("document.querySelector('.container-overview button').click()");
  assert.equal(await window.evaluate("document.querySelectorAll('.container-chart svg').length"), 2);
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.container-chart polyline').getAttribute('points')")).includes('0,74'), 'CPU chart sample');
  const resizedId = await window.evaluate<number>("document.querySelector('#containers th[data-column=id]').getBoundingClientRect().width");
  await window.evaluate("document.querySelector('.column-picker summary').click(); document.querySelector('.column-picker input').click()");
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#containers th[data-column=id]')"), false);
  await window.evaluate("document.querySelector('.column-picker input').click(); document.querySelector('.column-picker summary').click()");
  assert.equal(await window.evaluate<string>("document.querySelector('#containers th[data-column=id]').textContent"), 'ID');
  assert.equal(await window.evaluate<number>("document.querySelector('#containers th[data-column=id]').getBoundingClientRect().width"), resizedId);
  await assertColumnPickerDismissal(window, '#containers');

  await window.evaluate(`(() => {
    const select = document.querySelector('#container-namespace');
    select.value = 'team-a';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(async () => !(await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('other'), 'namespace filter');
  await window.evaluate("document.querySelector('#container-running-only').click()");
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('#container-rows').textContent"), /postgres/);
  await window.evaluate("document.querySelector('#container-running-only').click()");
  await window.evaluate(`(() => {
    const input = document.querySelector('#container-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'postgres');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(async () => !(await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('web'), 'container search');
  await window.evaluate(`(() => {
    const input = document.querySelector('#container-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('web'), 'cleared container search');
  await window.evaluate('document.querySelector(\'[aria-label="Expand or collapse project site"]\').click()');
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('#container-rows').textContent"), /postgres/);
  await window.evaluate('document.querySelector(\'[aria-label="Expand or collapse project site"]\').click()');
  await chooseContainerMenuAction(window, 'web', 'pause');
  await waitFor(() => operations.includes('pause:12345678901234567890'), 'container pause');
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('[aria-label=\"Resume web\"]:not(:disabled)')"), 'paused container');
  await window.evaluate('document.querySelector(\'[aria-label="Resume web"]\').click()');
  await waitFor(() => operations.includes('unpause:12345678901234567890'), 'container resume');
  await waitFor(async () => await window.evaluate<boolean>("!!document.querySelector('[aria-label=\"Stop web\"]:not(:disabled)')"), 'resumed container');
  failAction = true;
  await window.evaluate('document.querySelector(\'[aria-label="Start db"]\').click()');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#error-text').textContent")).includes('fixture action failure'), 'container action error');
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-containers').disabled")), 'failed action refresh');
  failAction = false;
  await window.evaluate('document.querySelector(\'[aria-label="Start db"]\').click()');
  await waitFor(() => operations.includes('start:abcdef1234567890'), 'container start');
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-containers').disabled")), 'container start refresh');
  assert.match(await window.evaluate<string>("document.querySelector('#container-rows').textContent"), /postgres/);
  await window.evaluate('document.querySelector(\'[aria-label="Delete site"]\').click()');
  assert.match(await window.evaluate<string>("document.querySelector('[role=alertdialog]').textContent"), /web.*db/);
  await window.evaluate("document.querySelector('[role=alertdialog] .button').click()");
  assert.equal(operations.filter((operation) => operation.startsWith('remove:')).length, 0);
  await window.evaluate('document.querySelector(\'[aria-label="Delete site"]\').click()');
  await window.evaluate("document.querySelector('[role=alertdialog] .button-danger').click()");
  await waitFor(() => operations.filter((operation) => operation.startsWith('remove:')).length === 2, 'project delete');
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-containers').disabled")), 'container delete refresh');
  assert.deepEqual(containers.map((container) => container.Names[0]), ['/other']);

  await window.evaluate("document.querySelector('#nav-images').click()");
  const imageRows = await waitFor(async () => {
    const text = await window.evaluate<string>("document.querySelector('#image-rows')?.textContent || ''");
    return text.includes('localhost:5000/app') && text;
  }, 'local image list');
  assert.match(imageRows, /latest/);
  assert.match(imageRows, /<none>/);
  assert.match(await window.evaluate<string>("document.querySelector('.image-overview').textContent"), /2 images/);
  assert.equal(await window.evaluate<boolean>("document.querySelector('#my-hub-tab').disabled"), false);
  await window.evaluate('document.querySelector(\'[aria-label="Image details localhost:5000/app:latest"]\').click()');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('[role=dialog]')?.textContent || ''")).includes('linux/arm64'), 'local image details');
  await window.evaluate("document.querySelector('[role=dialog] button').click()");
  await waitFor(async () => await window.evaluate<boolean>(`document.activeElement?.getAttribute('aria-label') === 'Image details localhost:5000/app:latest'`), 'image dialog focus restoration');
  await window.evaluate("document.querySelector('#images .column-picker summary').click(); document.querySelector('#images .column-picker input').click()");
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('#images thead').textContent"), /Tag/);
  await window.evaluate("document.querySelector('#images .column-picker input').click(); document.querySelector('#images .column-picker summary').click()");
  await assertColumnPickerDismissal(window, '#images');
  await window.evaluate(`(() => {
    const select = document.querySelector('#image-filter');
    select.value = 'used';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(async () => !(await window.evaluate<string>("document.querySelector('#image-rows').textContent")).includes('localhost:5000/app'), 'image usage filter');
  await window.evaluate(`(() => {
    const select = document.querySelector('#image-filter');
    select.value = 'all';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await window.evaluate(`(() => {
    const input = document.querySelector('#image-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'app');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(async () => !(await window.evaluate<string>("document.querySelector('#image-rows').textContent")).includes('<none>'), 'image search');
  failImageStart = true;
  await window.evaluate('document.querySelector(\'[aria-label="Run localhost:5000/app:latest"]\').click()');
  assert.equal(await window.evaluate<string>("document.querySelector('#create-local-image').value"), 'localhost:5000/app:latest');
  assert.equal(await window.evaluate<boolean>("document.querySelector('#create-local-image').readOnly"), true);
  assert.equal(await window.evaluate<number>("document.querySelectorAll('[name=image-source]').length"), 0);
  await window.evaluate(`(() => {
    const input = document.querySelector('#create-container-name');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'new-container');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#create-container-submit').click();
  })()`);
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.operation-dialog')?.textContent || ''")).includes('Starting the container'), 'local image operation progress');
  assert.equal(await window.evaluate<boolean>("document.querySelector('.app-content').inert"), true);
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('.create-container-dialog [role=alert]')?.textContent || ''")).includes('fixture image start failure'), 'image start error');
  assert.equal(await window.evaluate<boolean>("!document.querySelector('.operation-dialog') && !document.querySelector('.app-content').inert"), true);
  assert.match(await window.evaluate<string>("document.querySelector('.create-container-dialog [role=alert]').textContent"), new RegExp(createdId));
  assert.equal(await window.evaluate<string>("document.querySelector('#create-container-name').value"), 'new-container');
  await window.evaluate("document.querySelector('.create-container-dialog .dialog-actions .button').click()");
  await waitFor(() => window.evaluate<boolean>('document.activeElement?.getAttribute("aria-label") === "Run localhost:5000/app:latest"'), 'run dialog focus restoration');
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-images').disabled")), 'failed image run refresh');
  failImageStart = false;
  await window.evaluate('document.querySelector(\'[aria-label="Run localhost:5000/app:latest"]\').click()');
  await setCreateInput('#create-container-name', 'new-container');
  await switchCreateTab('network');
  await openEntry('#add-container-port');
  await setCreateInput('#entry-port-host', '8090');
  await setCreateInput('#entry-port-container', '80');
  await saveEntry();
  await switchCreateTab('environment');
  await openEntry('#add-container-environment');
  await setCreateInput('#entry-env-name', 'GREETING');
  await setCreateInput('#entry-env-value', 'hello=from=image');
  await saveEntry();
  await switchCreateTab('mounts');
  await window.evaluate("document.querySelector('#add-container-mount').click()");
  await setCreateInput('.create-mount-row .mount-source-field input', '/Users/example/image-data');
  await setCreateInput('.create-mount-row > label input:not([type=checkbox])', '/data');
  await window.evaluate("document.querySelector('.create-mount-row input[type=checkbox]').click()");
  await switchCreateTab('advanced');
  await setCreateInput('#create-command', 'echo\nhello from image');
  await switchCreateTab('preview');
  const runPreview = await window.evaluate<string>("document.querySelector('#create-command-preview').textContent");
  assert.match(runPreview, /run --detach --pull=never/);
  assert.match(runPreview, /--publish 127\.0\.0\.1:8090:80\/tcp/);
  assert.match(runPreview, /--env GREETING=hello=from=image/);
  assert.match(runPreview, /type=bind,source=\/Users\/example\/image-data,target=\/data,readonly/);
  assert.ok(runPreview.includes(imageId));
  const runsBeforeConfiguredRun = operations.filter((operation) => operation === `start:${createdId}`).length;
  await window.evaluate("document.querySelector('#create-container-submit').click()");
  await waitFor(() => operations.filter((operation) => operation === `start:${createdId}`).length > runsBeforeConfiguredRun, 'configured image run');
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('#create-container-title')"), 'configured run closes the shared dialog');
  assert.deepEqual(createdBodies.at(-1), {
    name: 'new-container',
    body: {
      Image: imageId, name: 'new-container', Env: ['GREETING=hello=from=image'], Cmd: ['echo', 'hello from image'],
      ExposedPorts: { '80/tcp': {} },
      HostConfig: {
        PortBindings: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8090' }] },
        Mounts: [{ Type: 'bind', Source: '/Users/example/image-data', Target: '/data', ReadOnly: true }]
      }
    }
  });
  assert.ok(operations.includes('create:new-container'));
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-images').disabled")), 'image run refresh');
  await window.evaluate('document.querySelector(\'[aria-label="Run localhost:5000/app:latest"]\').click()');
  await setCreateInput('#create-container-name', 'image-create-only');
  await window.evaluate("document.querySelector('#create-start').click()");
  assert.equal(await window.evaluate<string>("document.querySelector('#create-container-submit').textContent.trim()"), 'Create container');
  const startsBeforeCreateOnly = operations.filter((operation) => operation === `start:${createdId}`).length;
  await window.evaluate("document.querySelector('#create-container-submit').click()");
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('#create-container-title')"), 'image create-only closes the dialog');
  assert.equal(operations.filter((operation) => operation === `start:${createdId}`).length, startsBeforeCreateOnly);
  assert.equal(createdBodies.at(-1)?.name, 'image-create-only');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#images .notice')?.textContent.includes('was created')"), 'create-only notice does not claim the container was started');
  await window.evaluate(`(() => {
    const input = document.querySelector('#image-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await window.evaluate(`document.querySelector(${JSON.stringify(`[aria-label="Run ${otherImageId.slice(7, 19)}"]`)}).click()`);
  assert.equal(await window.evaluate<string>("document.querySelector('#create-local-image').value"), otherImageId);
  await window.evaluate("document.querySelector('#create-container-submit').click()");
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('#create-container-title')"), 'untagged image can run without a container name');
  assert.equal(createdBodies.at(-1)?.body.Image, otherImageId);
  assert.equal(createdBodies.at(-1)?.name, null);
  await window.evaluate('document.querySelector(\'[aria-label="Delete localhost:5000/app:v1"]\').click()');
  assert.match(await window.evaluate<string>("document.querySelector('[role=alertdialog]').textContent"), /app:v1/);
  await window.evaluate("document.querySelector('[role=alertdialog] .button').click()");
  assert.equal(operations.filter((operation) => operation.startsWith('delete-image:')).length, 0);
  failImageDelete = true;
  await window.evaluate('document.querySelector(\'[aria-label="Delete localhost:5000/app:v1"]\').click()');
  await window.evaluate("document.querySelector('[role=alertdialog] .button-danger').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#images [role=alert]')?.textContent || ''")).includes('fixture image delete conflict'), 'image delete conflict');
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-images').disabled")), 'failed image delete refresh');
  failImageDelete = false;
  await window.evaluate('document.querySelector(\'[aria-label="Delete localhost:5000/app:v1"]\').click()');
  await window.evaluate("document.querySelector('[role=alertdialog] .button-danger').click()");
  await waitFor(() => operations.includes('delete-image:localhost:5000/app:v1'), 'image tag deletion');
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-images').disabled")), 'image tag delete refresh');
  await window.evaluate('document.querySelector(\'[aria-label="Delete localhost:5000/app:latest"]\').click()');
  await window.evaluate("document.querySelector('[role=alertdialog] .button-danger').click()");
  await waitFor(() => operations.filter((operation) => operation.startsWith('delete-image:')).length === 2, 'individual image deletion');
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-images').disabled")), 'image delete refresh');
  assert.deepEqual(images.map((image) => image.Id), [otherImageId]);
  fail = true;
  await window.evaluate("document.querySelector('#refresh-images').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#images [role=alert]')?.textContent || ''")).includes('fixture docker failure'), 'image list error');
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('#image-rows').textContent"), /localhost:5000\/app/);
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-images').disabled")), 'failed image list refresh');
  fail = false;
  await window.evaluate("document.querySelector('#refresh-images').click()");
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-images').disabled")), 'image list recovery');
  assert.equal(await window.evaluate("document.querySelector('#images [role=alert]')"), null);
  await window.evaluate("document.querySelector('#nav-containers').click()");

  await window.evaluate("document.querySelector('#nav-instances').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('[aria-label=\"Stop default\"]:not(:disabled)')"), 'default instance stop action');
  await window.evaluate("document.querySelector('[aria-label=\"Stop default\"]').click()");
  await waitFor(() => {
    const log = environment.FAKE_COLIMA_LOG;
    if (!log || !fs.existsSync(log)) return false;
    return fs.readFileSync(log, 'utf8').split('\n').some((line) => {
      if (!line) return false;
      const command: { args: string[] } = JSON.parse(line);
      return command.args.join(' ') === 'stop --profile=default';
    });
  }, 'default instance stop command');
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-containers').disabled")), 'stop operation to finish');

  await window.evaluate(`(() => {
    const select = document.querySelector('#container-namespace');
    select.value = '*';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('alpine:latest'), 'remaining container');
  fail = true;
  await window.evaluate("document.querySelector('#refresh-containers').click()");
  const error = await waitFor(async () => {
    const text = await window.evaluate<string>("document.querySelector('#error-text')?.textContent || ''");
    return text.includes('fixture docker failure') && text;
  }, 'Docker error');
  assert.match(error, /fixture docker failure/);
  assert.match(await window.evaluate<string>("document.querySelector('#container-rows').textContent"), /alpine:latest/);
});

test('Electron manages volumes and preserves clone results across navigation', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-volume-e2e-'));
  const socketDirectory = path.join(directory, '.colima', 'default');
  fs.mkdirSync(socketDirectory, { recursive: true });
  const volumes = new Map([
    ['alpha', { Name: 'alpha', Driver: 'local', CreatedAt: '2026-01-01T00:00:00Z', Labels: {} as Record<string, string> }],
    ['busy', { Name: 'busy', Driver: 'local', CreatedAt: '2026-01-02T00:00:00Z', Labels: {} as Record<string, string> }],
    ['zeta', { Name: 'zeta', Driver: 'local', CreatedAt: '2026-01-03T00:00:00Z', Labels: {} as Record<string, string> }]
  ]);
  const helpers = new Map<string, string>();
  const operations: string[] = [];
  let helperIndex = 0;
  let failList = false;
  let failSizes = false;
  const copyState: { complete: (() => void) | null } = { complete: null };
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url ?? '', 'http://localhost');
      const body = Buffer.concat(chunks);
      response.setHeader('Content-Type', 'application/json');
      const running = {
        Id: '12345678901234567890', ImageID: `sha256:${'a'.repeat(64)}`, Names: ['/web'], Image: 'nginx',
        State: 'running', Status: 'Up', Labels: {}, Ports: [], Mounts: [
          { Type: 'volume', Name: 'busy' },
          { Type: 'bind', Source: '/host/downloads', Destination: '/data', RW: true }
        ]
      };
      const stopped = {
        Id: 'abcdef1234567890', ImageID: `sha256:${'a'.repeat(64)}`, Names: ['/worker'], Image: 'nginx',
        State: 'exited', Status: 'Exited', Labels: {}, Ports: [], Mounts: [
          { Type: 'bind', Source: '/host/downloads', Destination: '/backup', RW: false }
        ]
      };
      if (url.pathname === '/containers/json') {
        response.end(JSON.stringify([running, stopped, ...[...helpers.entries()].map(([id, name]) => ({
          Id: id, ImageID: `sha256:${'b'.repeat(64)}`, Names: ['/helper'], Image: 'busybox:latest',
          State: 'created', Status: 'Created', Labels: {}, Ports: [], Mounts: [{ Type: 'volume', Name: name }]
        }))]));
      } else if (url.pathname === '/info') {
        response.end(JSON.stringify({ NCPU: 2, MemTotal: 1048576 }));
      } else if (url.pathname.endsWith('/stats')) {
        response.end(JSON.stringify({
          cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 2000, online_cpus: 2 },
          precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
          memory_stats: { usage: 200, stats: { inactive_file: 50 } }
        }));
      } else if (url.pathname === '/volumes' && request.method === 'GET') {
        response.writeHead(failList ? 500 : 200);
        response.end(JSON.stringify(failList ? { message: 'fixture volume failure' } : { Volumes: [...volumes.values()], Warnings: [] }));
      } else if (url.pathname === '/system/df') {
        response.writeHead(failSizes ? 500 : 200);
        response.end(JSON.stringify(failSizes ? { message: 'fixture volume size failure' } :
          { VolumeUsage: { Items: [...volumes.values()].map((volume) => ({ Name: volume.Name, UsageData: { Size: 1024, RefCount: 0 } })) } }));
      } else if (url.pathname === '/images/busybox:latest/json') {
        response.end(JSON.stringify({ Id: 'helper' }));
      } else if (url.pathname === '/volumes/create') {
        const options: { Name: string; Driver: string; Labels: Record<string, string> } = JSON.parse(body.toString());
        const volume = volumes.get(options.Name) ?? { Name: options.Name, Driver: options.Driver, CreatedAt: '2026-01-04T00:00:00Z', Labels: options.Labels };
        volumes.set(options.Name, volume);
        response.writeHead(201);
        response.end(JSON.stringify(volume));
      } else if (url.pathname.startsWith('/volumes/')) {
        const name = decodeURIComponent(url.pathname.slice('/volumes/'.length));
        if (request.method === 'DELETE') {
          operations.push(`remove:${name}`);
          volumes.delete(name);
          response.writeHead(204);
          response.end();
        } else {
          const volume = volumes.get(name);
          response.writeHead(volume ? 200 : 404);
          response.end(JSON.stringify(volume ?? { message: 'missing volume' }));
        }
      } else if (url.pathname === '/containers/create') {
        const config: { HostConfig: { Binds: string[] } } = JSON.parse(body.toString());
        const id = (++helperIndex).toString(16).padStart(64, '0');
        helpers.set(id, config.HostConfig.Binds[0]?.split(':')[0] ?? '');
        response.writeHead(201);
        response.end(JSON.stringify({ Id: id }));
      } else if (url.pathname.endsWith('/archive') && request.method === 'GET') {
        response.setHeader('Content-Type', 'application/x-tar');
        response.end('volume data');
      } else if (url.pathname.endsWith('/archive') && request.method === 'PUT') {
        operations.push(`copy:${body.toString()}`);
        copyState.complete = () => response.end('{}');
      } else if (url.pathname.startsWith('/containers/') && request.method === 'DELETE') {
        helpers.delete(url.pathname.slice('/containers/'.length));
        response.writeHead(204);
        response.end();
      } else if (url.pathname.endsWith('/json')) {
        response.end(JSON.stringify({ Image: 'sha256:image', State: { StartedAt: '2026-01-01T00:00:00Z' } }));
      } else {
        response.writeHead(404);
        response.end(JSON.stringify({ message: 'not found' }));
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path.join(socketDirectory, 'docker.sock'), resolve);
  });
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: directory,
    PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
    FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n'
  };
  delete environment.FAKE_COLIMA_ERROR;
  const executable: string = require('electron');
  const child = spawn(executable, [path.join(root, 'test', 'fixtures', 'terminal-entry.cjs'), `--user-data-dir=${path.join(directory, 'profile')}`, '--remote-debugging-port=0'], {
    cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  t.after(async () => {
    if (copyState.complete) copyState.complete();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await waitForExit(child);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const window = await connectToWindow(child, () => output);
  t.after(() => window.socket.close());
  await waitFor(async () => (await window.evaluate<string | undefined>("document.querySelector('#total-count')?.textContent")) === '1', 'instance list');
  await changeLanguage(window, 'en-US');
  await window.evaluate("document.querySelector('#nav-volumes').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#volume-rows')?.textContent || ''")).includes('alpha'), 'volume list');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#volume-rows').textContent")).includes('1 KiB'), 'volume sizes');
  const binds = await window.evaluate<string[]>("[...document.querySelectorAll('#bind-mount-rows tr')].map(row => row.textContent)");
  assert.equal(binds.length, 2);
  assert.match(binds[0] ?? '', /\/host\/downloads.*web.*123456789012.*\/data.*Read \/ write/);
  assert.match(binds[1] ?? '', /\/host\/downloads.*worker.*abcdef123456.*\/backup.*Read only/);
  assert.equal(await window.evaluate<number>("document.querySelectorAll('#bind-mount-rows button').length"), 2);
  assert.equal(await window.evaluate<string>("document.querySelector('#bind-mount-rows button')?.getAttribute('aria-label')"), 'Container properties: web');
  assert.equal(await window.evaluate<boolean>("document.querySelector('[aria-label=\"Clone busy\"]').disabled"), true);
  failSizes = true;
  await window.evaluate("document.querySelector('#refresh-volumes').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#volumes [role=alert]')?.textContent || ''")).includes('fixture volume size failure'), 'volume size error');
  assert.match(await window.evaluate<string>("document.querySelector('#volume-rows').textContent"), /alpha/);
  failSizes = false;
  await window.evaluate("document.querySelector('#refresh-volumes').click()");
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-volumes').disabled")), 'volume size refresh');
  await waitFor(async () => !(await window.evaluate<boolean>("!!document.querySelector('#volumes [role=alert]')")), 'volume size recovery');
  await window.evaluate("document.querySelector('#volumes .column-picker summary').click(); document.querySelector('#volumes .column-picker input').click()");
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('#volumes thead').textContent"), /Created/);
  await window.evaluate("document.querySelector('#volumes .column-picker input').click(); document.querySelector('#volumes .column-picker summary').click()");
  await assertColumnPickerDismissal(window, '#volumes');
  await window.evaluate(`(() => {
    const select = document.querySelector('#volume-filter');
    select.value = 'used'; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(async () => !(await window.evaluate<string>("document.querySelector('#volume-rows').textContent")).includes('alpha'), 'volume usage filter');
  await window.evaluate(`(() => {
    const select = document.querySelector('#volume-filter');
    select.value = 'all'; select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await window.evaluate('document.querySelector(\'[aria-label="Clone alpha"]\').click()');
  assert.match(await window.evaluate<string>("document.querySelector('[role=dialog]').textContent"), /busybox:latest/);
  await window.evaluate("document.querySelector('#volumes form button[type=submit]').click()");
  await waitFor(() => operations.includes('copy:volume data'), 'volume archive transfer');
  await window.evaluate("document.querySelector('#nav-instances').click()");
  const finishCopy = copyState.complete;
  if (!finishCopy) throw new Error('Clone response was not created');
  finishCopy();
  copyState.complete = null;
  await waitFor(() => helpers.size === 0, 'clone helper cleanup');
  await window.evaluate("document.querySelector('#nav-volumes').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#volumes [role=status]')?.textContent || ''")).includes('Cloned volume alpha-copy'), 'clone result after navigation');
  assert.equal(volumes.has('alpha-copy'), true);
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-volumes').disabled")), 'clone refresh');
  await window.evaluate(`(() => {
    const input = document.querySelector('#volume-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'zeta');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(async () => !(await window.evaluate<string>("document.querySelector('#volume-rows').textContent")).includes('alpha'), 'volume search');
  await window.evaluate('document.querySelector(\'[aria-label="Select all filtered volumes"]\').click()');
  await window.evaluate("document.querySelector('#volumes .volume-bulk-delete').click()");
  await window.evaluate("document.querySelector('[role=alertdialog] .button').click()");
  assert.equal(operations.filter((operation) => operation.startsWith('remove:')).length, 0);
  await window.evaluate("document.querySelector('#volumes .volume-bulk-delete').click()");
  await window.evaluate("document.querySelector('[role=alertdialog] .button-danger').click()");
  await waitFor(() => operations.includes('remove:zeta'), 'filtered volume deletion');
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-volumes').disabled")), 'volume delete refresh');
  assert.equal(volumes.has('alpha'), true);
  failList = true;
  await window.evaluate("document.querySelector('#refresh-volumes').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#volumes [role=alert]')?.textContent || ''")).includes('fixture volume failure'), 'volume list error');
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-volumes').disabled")), 'failed volume refresh');
  failList = false;
  await window.evaluate("document.querySelector('#refresh-volumes').click()");
  await waitFor(async () => !(await window.evaluate<boolean>("document.querySelector('#refresh-volumes').disabled")), 'volume list recovery');
  assert.equal(await window.evaluate("document.querySelector('#volumes [role=alert]')"), null);
  volumes.clear();
  await window.evaluate("document.querySelector('#refresh-volumes').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#volume-rows').textContent")).includes('No volumes'), 'empty named volumes');
  assert.match(await window.evaluate<string>("document.querySelector('#bind-mount-rows').textContent"), /\/host\/downloads.*worker/);
});

test('Electron builds from a Dockerfile, streams output, and shows image names and tags in history', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-build-'));
  const context = path.join(directory, 'source directory');
  const dockerfile = path.join(context, 'Web Dockerfile');
  const profile = path.join(directory, '.colima', 'default');
  const socket = path.join(profile, 'docker.sock');
  const built = path.join(directory, 'built');
  const finish = path.join(directory, 'finish');
  const profiles = path.join(directory, 'profiles.jsonl');
  const brokenHistory = path.join(directory, 'broken-history');
  const builderReady = path.join(directory, 'builder-ready');
  let hideBuiltImage = false;
  let engineReachable = false;
  let child: ChildProcess | undefined;
  const daemon = http.createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (pathname === '/_ping') {
      response.statusCode = engineReachable ? 200 : 503;
      response.end(engineReachable ? 'OK' : '{"message":"fixture engine offline"}');
      return;
    }
    const images = fs.existsSync(built) ? [
      ...hideBuiltImage ? [] : [{ Id: `sha256:${'a'.repeat(64)}`, RepoTags: ['demo/web:v1'], Created: 1700000000, Size: 100 }],
      { Id: `sha256:${'b'.repeat(64)}`, RepoTags: ['demo/web:v10'], Created: 1700000000, Size: 100 }
    ] : [];
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(pathname.endsWith('/images/json') ? images :
      pathname.endsWith('/info') ? { NCPU: 2, MemTotal: 1048576 } : []));
  });
  t.after(async () => {
    fs.writeFileSync(finish, '');
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    if (child) await waitForExit(child);
    if (daemon.listening) await new Promise<void>((resolve, reject) => daemon.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  fs.mkdirSync(context);
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'colima.yaml'), 'cpu: 2\nmemory: 2\ndisk: 100\nruntime: docker\n');
  fs.writeFileSync(dockerfile, 'INVALID\n');
  const setProfileStatus = (status: 'Stopped' | 'Running') =>
    fs.writeFileSync(profiles, `${JSON.stringify({ name: 'default', status, runtime: 'docker', arch: 'aarch64', cpus: 2 })}\n`);
  setProfileStatus('Stopped');
  await new Promise<void>((resolve, reject) => {
    daemon.once('error', reject);
    daemon.listen(socket, resolve);
  });
  fs.writeFileSync(path.join(directory, 'docker'), `#!/usr/bin/env node
const fs = require('node:fs');
const assert = require('node:assert/strict');
const socket = ${JSON.stringify(socket)};
const originalArgs = process.argv.slice(2);
const args = ['--host', '--context'].includes(originalArgs[0]) ? originalArgs.slice(2) : originalArgs;
if (args[1] !== 'version') {
  const namedContext = args.includes('--builder') && args[args.indexOf('--builder') + 1] === 'colima';
  assert.deepEqual(originalArgs.slice(0, 2), namedContext ? ['--context', 'colima'] : ['--host', 'unix://' + socket]);
}
const dockerfile = ${JSON.stringify(dockerfile)};
const built = ${JSON.stringify(built)};
if (args[0] === 'context') {
  assert.equal(args[1], 'ls');
  console.log(JSON.stringify({ Name: 'colima', DockerEndpoint: 'unix://' + socket }));
  console.log(JSON.stringify({ Name: 'desktop-linux', DockerEndpoint: 'unix:///missing-desktop.sock' }));
} else if (args[1] === 'version') {
  console.log('github.com/docker/buildx v0.39.1');
} else if (args[1] === 'ls') {
  if (!fs.existsSync(${JSON.stringify(builderReady)})) {
    console.error('fixture builder still starting');
    process.exitCode = 1;
  } else {
    console.log([
      { Name: 'colima', Current: false, Driver: 'docker' },
      { Name: 'desktop-linux', Current: true, Driver: 'docker' },
      { Name: 'local-cache', Driver: 'docker-container', Nodes: [{ Endpoint: 'colima' }] },
      { Name: 'remote-cache', Driver: 'docker-container', Nodes: [{ Endpoint: 'ssh://remote' }] }
    ].map(row => JSON.stringify(row)).join('\\n'));
  }
} else if (args[2] === 'inspect') {
  assert.equal(args[1], 'history');
  assert.equal(args.at(-1), 'demobuild');
  console.log('application/vnd.oci.image.index.v1+json sha256:' + 'a'.repeat(64));
} else if (args[1] === 'history') {
  const builder = args.at(-1);
  assert.ok(builder === 'colima' || builder === 'local-cache');
  if (fs.existsSync(${JSON.stringify(brokenHistory)})) {
    console.error('fixture history unavailable');
    process.exitCode = 1;
  } else if (fs.existsSync(built)) console.log(JSON.stringify({
    ref: builder + '/node/demobuild', name: 'source directory', status: 'Completed',
    created_at: '2026-01-01T00:00:00Z', completed_at: '2026-01-01T00:00:01Z'
  }));
} else {
  assert.deepEqual(args.slice(0, 4), ['buildx', 'build', '--builder', 'local-cache']);
  assert.equal(args[args.indexOf('--file') + 1], dockerfile);
  assert.equal(fs.realpathSync(process.cwd()), fs.realpathSync(${JSON.stringify(context)}));
  assert.equal(args.at(-1), '.');
  assert.equal(args.filter(arg => arg === '--build-arg').length, 1);
  assert.equal(args[args.indexOf('--build-arg') + 1], 'PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple');
  if (args.includes('--check')) {
    assert.equal(args[args.indexOf('--platform') + 1], 'linux/arm64');
    if (fs.readFileSync(dockerfile, 'utf8').startsWith('INVALID')) {
      process.stderr.write('#1 Loading the build definition and resolving base image metadata\\n'.repeat(70));
      console.error('Dockerfile:1: unknown instruction: INVALID');
      process.exitCode = 1;
    }
  } else {
    assert.equal(args[args.indexOf('--platform') + 1], 'linux/amd64');
    assert.equal(args[args.indexOf('--tag') + 1], 'demo/web:v1');
    assert.ok(args.includes('--load'));
    console.error('#1 Building demo/web:v1');
    const wait = setInterval(() => {
      if (fs.existsSync(${JSON.stringify(finish)})) {
        clearInterval(wait);
        fs.writeFileSync(built, '');
      }
    }, 50);
  }
}
`, { mode: 0o755 });

  child = spawn(require('electron') as string, [
    path.join(root, 'test', 'fixtures', 'terminal-entry.cjs'),
    `--user-data-dir=${path.join(directory, 'app')}`, '--remote-debugging-port=0'
  ], {
    cwd: root,
    env: { ...process.env, HOME: directory, COLIMA_HOME: path.dirname(profile), FAKE_COLIMA_ERROR: '',
      FAKE_COLIMA_LIST_FILE: profiles, TEST_DOCKERFILE: dockerfile,
      PATH: [directory, path.join(root, 'test', 'fixtures'), process.env.PATH].join(path.delimiter) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout?.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr?.on('data', (data: Buffer) => { output += data.toString(); });
  const window = await connectToWindow(child, () => output);
  t.after(() => window.socket.close());
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#open-settings')"), 'app mounted');
  await changeLanguage(window, 'en-US');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.topbar-status')?.textContent.includes('Stopped')"), 'stopped Colima instance');
  await window.evaluate("document.querySelector('#nav-builds').click()");
  const newBuild = '.build-heading-actions .button-primary:first-of-type';
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#builds [role=status]')?.textContent.includes('Start a Colima instance')"),
    'stopped instance guidance');
  assert.equal(await window.evaluate<boolean>(`document.querySelector(${JSON.stringify(newBuild)}).disabled`), true);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#builds > [role=tablist]')"), false);
  setProfileStatus('Running');
  await window.evaluate("document.querySelector('#refresh').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#builds [role=alert]')?.textContent.includes('fixture engine offline')"),
    'running instance with unreachable engine');
  assert.equal(await window.evaluate<boolean>(`document.querySelector(${JSON.stringify(newBuild)}).disabled`), true);
  engineReachable = true;
  fs.writeFileSync(brokenHistory, '');
  await waitFor(() => window.evaluate<boolean>(`(() => {
    const alerts = [...document.querySelectorAll('#builds [role=alert]')].map(alert => alert.textContent);
    return !alerts.some(text => text.includes('fixture engine offline')) &&
      alerts.some(text => text.includes('fixture builder still starting'));
  })()`), 'Docker is ready while Buildx is still starting');
  fs.writeFileSync(builderReady, '');
  await waitFor(() => window.evaluate<boolean>(`!document.querySelector(${JSON.stringify(newBuild)}).disabled &&
    document.querySelector('#builds [role=alert]')?.textContent.includes('fixture history unavailable')`),
  'Docker and Buildx enable New build after starting without manual refresh');
  const refreshBuilds = async () => {
    const selector = 'button[aria-label="Refresh build history"]:not(:disabled)';
    await waitFor(() => window.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(selector)})`), 'build history refresh enabled');
    await window.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };
  fs.unlinkSync(brokenHistory);
  await refreshBuilds();
  await waitFor(() => window.evaluate<boolean>(`!document.querySelector(${JSON.stringify(newBuild)}).disabled &&
    document.querySelector('.build-table tbody').textContent.includes('No builds recorded yet')`), 'empty history keeps New build enabled');
  assert.equal(await window.evaluate<string>("document.querySelector('.build-selected-builder span').textContent"), 'colima');
  assert.equal(await window.evaluate<number>("document.querySelectorAll('.build-heading-actions button').length"), 1);
  await window.evaluate("document.querySelector('#open-settings').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#settings-nav-builders')"), 'advanced builder settings');
  await window.evaluate("document.querySelector('#settings-nav-builders').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.build-builder-list')?.textContent.includes('local-cache')"), 'compatible builders');
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('.build-builder-list').textContent"), /desktop-linux|remote-cache/);
  await window.evaluate(`(() => {
    const row = [...document.querySelectorAll('.build-builder-option')].find(item => item.querySelector('strong').textContent === 'local-cache');
    row.querySelector('button').click();
  })()`);
  await waitFor(() => window.evaluate<boolean>(`[...document.querySelectorAll('.build-builder-option')].some(item =>
    item.querySelector('strong').textContent === 'local-cache' && !item.querySelector('button'))`), 'app-only builder selection');
  await window.evaluate("document.querySelector('#settings-close').click()");
  await waitFor(() => window.evaluate<boolean>(`!document.querySelector(${JSON.stringify(newBuild)}).disabled &&
    document.querySelector('.build-selected-builder span')?.textContent === 'local-cache'`), 'build page uses saved instance selection');
  await window.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false });
  await window.evaluate("document.querySelector('.build-heading-actions .button-primary').click()");
  async function clickButton(text: string) {
    const point = await window.evaluate<{ x: number; y: number } | null>(`(() => {
      const button = [...document.querySelectorAll('.dockerfile-build-dialog button')]
        .find(button => button.textContent === ${JSON.stringify(text)} && !button.matches(':disabled'));
      if (!button?.getClientRects().length) return null;
      const rect = button.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      return document.elementFromPoint(x, y)?.closest('button') === button ? { x, y } : null;
    })()`);
    assert.ok(point, `${text} is visible and clickable`);
    await window.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    await window.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
  }
  await clickButton('Choose Dockerfile');
  await waitFor(() => window.evaluate<boolean>(`document.querySelector('[aria-label="Dockerfile"]')?.value === ${JSON.stringify(dockerfile)}`), 'Dockerfile path');
  assert.equal(await window.evaluate<string>("document.querySelectorAll('.dockerfile-build-dialog input')[1].value"), context);
  await waitFor(() => window.evaluate<boolean>(`[...document.querySelectorAll('.dockerfile-build-dialog button')].some(button =>
    button.textContent === 'Check Dockerfile' && !button.disabled)`), 'Dockerfile checks available');
  await window.evaluate(`document.querySelector('#dockerfile-build-tab-basic').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
  assert.equal(await window.evaluate<string>("document.querySelector('.dockerfile-build-tabs [aria-selected=true]').textContent"), 'Build arguments');
  await clickButton('Add build argument');
  await clickButton('Add build argument');
  await window.evaluate(`(() => {
    const names = document.querySelectorAll('.dockerfile-build-argument-row input[id]');
    const value = document.querySelector('.dockerfile-build-argument-row input:not([id])');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const [input, text] of [[names[0], 'PIP_INDEX_URL'], [names[1], 'PIP_INDEX_URL'], [value, 'https://pypi.tuna.tsinghua.edu.cn/simple']]) {
      set.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  })()`);
  await clickButton('Basic settings');
  await clickButton('Check Dockerfile');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#dockerfile-build-panel-arguments:not([hidden]) [role=alert]')?.textContent.includes('unique argument names')"),
    'invalid build arguments return to their tab');
  await window.evaluate(`(() => {
    const button = document.querySelector('.dockerfile-build-argument-row:last-of-type button');
    if (!button?.getClientRects().length) throw new Error('Remove argument button is not visible');
    button.click();
  })()`);
  await clickButton('Basic settings');
  const dialogLayout = () => window.evaluate<{
    footerBottom: number; footerVisible: boolean; bodyOverflow: number; logScrollable: boolean
  }>(`(() => {
    const dialog = document.querySelector('.dockerfile-build-dialog');
    const footer = dialog.querySelector('.dialog-actions');
    const body = dialog.querySelector('.dockerfile-build-body');
    const log = dialog.querySelector('.dockerfile-build-log');
    return {
      footerBottom: footer.getBoundingClientRect().bottom,
      footerVisible: [...footer.querySelectorAll('button')].every(button => {
        const rect = button.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight &&
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button') === button;
      }),
      bodyOverflow: body.scrollHeight - body.clientHeight,
      logScrollable: log.scrollHeight > log.clientHeight
    };
  })()`);
  const initialLayout = await dialogLayout();
  await clickButton('Check Dockerfile');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.dockerfile-build-dialog [role=alert]')?.textContent.includes('unknown instruction')"), 'syntax error');
  assert.deepEqual(await dialogLayout(), { ...initialLayout, footerVisible: true, bodyOverflow: 0, logScrollable: true });
  await window.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 480, deviceScaleFactor: 1, mobile: false });
  const shortLayout = await dialogLayout();
  assert.equal(shortLayout.footerVisible, true);
  assert.ok(shortLayout.bodyOverflow > 0);
  await window.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 680, deviceScaleFactor: 1, mobile: false });
  fs.writeFileSync(dockerfile, 'FROM scratch\n');
  await clickButton('Check Dockerfile');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.dockerfile-build-output [role=status]')?.textContent.includes('checks passed')"), 'clean check');
  await clickButton('Build arguments');
  await clickButton('Build image');
  await waitFor(() => window.evaluate<boolean>(`(() => {
    const panel = document.querySelector('#dockerfile-build-panel-basic:not([hidden])');
    return panel?.querySelector('[role=alert]')?.textContent.includes('image name and tag') &&
      document.activeElement === panel.querySelector('input[placeholder="my-image"]');
  })()`), 'missing image details prompt after a successful check');
  assert.equal(fs.existsSync(built), false);
  await window.evaluate(`(() => {
    const form = document.querySelector('.dockerfile-build-dialog');
    const arch = form.querySelector('select');
    arch.value = 'amd64';
    arch.dispatchEvent(new Event('change', { bubbles: true }));
    const [image, tag] = [...form.querySelectorAll('input[required]')];
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(image, 'demo/web');
    image.dispatchEvent(new Event('input', { bubbles: true }));
    set.call(tag, 'v1');
    tag.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await clickButton('Build arguments');
  await clickButton('Build image');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.dockerfile-build-output pre')?.textContent.includes('#1 Building')"), 'live build output');
  assert.equal(fs.existsSync(built), false);
  await clickButton('Cancel');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.dockerfile-build-output [role=status]')?.textContent.includes('Operation canceled')"), 'canceled build');
  await clickButton('Build image');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.dockerfile-build-output pre')?.textContent.includes('#1 Building')"), 'retried build output');
  fs.writeFileSync(finish, '');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.dockerfile-build-output [role=status]')?.textContent.includes('Build succeeded')"), 'successful build');
  await clickButton('Close');
  await waitFor(() => window.evaluate<boolean>(`(() => {
    const table = document.querySelector('.build-table table');
    const columns = [...table.querySelectorAll('thead th')].map(cell => cell.textContent);
    const row = table.querySelector('tbody tr');
    return row?.cells[columns.indexOf('Image name')]?.textContent === 'demo/web' &&
      row.cells[columns.indexOf('Tag')]?.textContent === 'v1' &&
      !row.textContent.includes('source directory');
  })()`), 'build history refresh with image name and tag in separate columns');
  assert.equal(await window.evaluate<boolean>("document.querySelector('.build-table thead')?.textContent.includes('Author')"), false);
  assert.equal(await window.evaluate<boolean>("document.querySelector('.build-column-picker')?.textContent.includes('Author')"), false);
  assert.equal(await window.evaluate<boolean>("document.querySelector('.build-tools')?.textContent.includes('Show only my builds')"), false);
  assert.equal(await window.evaluate<string>("document.querySelector('#builds .notice a').textContent"), 'demo/web:v1');
  await window.evaluate("document.querySelector('#builds .notice a').click()");
  async function assertImageTarget() {
    await waitFor(() => window.evaluate<boolean>(`(() => {
      const row = document.querySelector('#image-rows .image-target-row');
      return document.querySelector('#nav-images').getAttribute('aria-current') === 'page' &&
        document.querySelector('#image-search')?.value === 'demo/web:v1' &&
        row?.textContent.includes('demo/web') && row.cells[1].textContent === 'v1' &&
        document.querySelectorAll('#image-rows tr').length === 1 && document.activeElement === row &&
        !row.querySelector('button[title="Push image"]').disabled;
    })()`), 'exact image and tag focused on the local Images page');
  }
  await assertImageTarget();
  await window.evaluate("document.querySelector('#image-rows button[title=\"Push image\"]').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#image-push-submit') && document.querySelector('.confirm-dialog .font-mono')?.textContent.includes('demo/web:v1')"), 'push dialog for the linked tag');
  await window.evaluate(`([...document.querySelectorAll('.confirm-dialog button')].find(button => button.textContent === 'Cancel')).click()`);
  await window.evaluate(`(() => {
    const input = document.querySelector('#image-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(() => window.evaluate<boolean>("document.querySelectorAll('#image-rows tr').length === 2"), 'clearing the linked search restores other tags');
  await window.evaluate("document.querySelector('#nav-builds').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('.build-table .build-image-link')"), 'build history image link');
  await window.evaluate("document.querySelector('.build-table .build-image-link').click()");
  await assertImageTarget();
  await window.evaluate("document.querySelector('#nav-builds').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('.build-table .build-image-link')"), 'history before image removal');
  hideBuiltImage = true;
  await window.evaluate("document.querySelector('.build-table .build-image-link').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#image-rows')?.textContent.includes('No images match')"), 'removed image does not select a different tag');
});

test('Electron isolates local instance data and safely creates and deletes profiles', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 90_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-profiles-'));
  stubInstanceDependencies(directory);
  const colimaHome = path.join(directory, 'colima');
  const dockerfile = path.join(directory, 'Dockerfile');
  fs.writeFileSync(dockerfile, 'FROM scratch\n');
  const listFile = path.join(directory, 'list.jsonl');
  const commandLog = path.join(directory, 'colima.log');
  const dockerLog = path.join(directory, 'docker.log');
  const servers: http.Server[] = [];
  const profilePulls: string[] = [];
  let child: ChildProcess | undefined;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    if (child) await waitForExit(child);
    await Promise.all(servers.map((server) => new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()))));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const profiles = [
    { name: 'default', status: 'Running', runtime: 'docker+k3s', cpus: 2 },
    { name: 'dev', status: 'Running', runtime: 'docker', cpus: 3 },
    { name: 'containerd', status: 'Running', runtime: 'containerd', cpus: 2 },
    { name: 'Dev_1', status: 'Stopped', runtime: 'docker', cpus: 2 }
  ];
  const writeList = () => fs.writeFileSync(listFile, profiles.map((profile) => JSON.stringify(profile)).join('\n') + '\n');
  writeList();
  for (const [name, digit, cpu] of [['default', 'a', 2], ['dev', 'b', 3], ['sandbox', 'c', 2]] as const) {
    const profileDir = path.join(colimaHome, name);
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, 'colima.yaml'),
      `cpu: ${cpu}\nmemory: 2\ndisk: 100\nruntime: ${name === 'sandbox' ? 'containerd' : 'docker'}\nkubernetes:\n  enabled: ${name === 'default'}\n`);
    const id = digit.repeat(64);
    const server = http.createServer((request, response) => {
      const url = new URL(request.url || '/', 'http://localhost');
      response.setHeader('Content-Type', 'application/json');
      if (url.pathname.endsWith('/containers/json')) {
        response.end(JSON.stringify(url.searchParams.get('all') === 'true'
          ? [{ Id: id, ImageID: `sha256:${id}`, Names: [`/${name}-container`], Image: 'nginx:latest',
            State: 'running', Status: 'Up', Labels: {}, Ports: [], Mounts: [] }]
          : []));
      } else if (url.pathname.endsWith('/images/create')) {
        profilePulls.push(`${name}:${url.searchParams.get('fromImage')}:${url.searchParams.get('tag')}`);
        response.end('{"status":"Downloaded"}\n');
      } else if (url.pathname.endsWith('/images/json')) {
        response.end(JSON.stringify([{ Id: `sha256:${id}`, RepoTags: [`${name}:latest`], Created: 1700000000, Size: 100 }]));
      } else if (url.pathname.endsWith('/volumes')) {
        response.end(JSON.stringify({ Volumes: [{ Name: `${name}-volume`, Driver: 'local' }], Warnings: [] }));
      } else if (url.pathname.endsWith('/system/df')) {
        response.end(JSON.stringify({ Volumes: [] }));
      } else if (url.pathname.endsWith('/info')) {
        response.end(JSON.stringify({ NCPU: 2, MemTotal: 1048576 }));
      } else if (url.pathname.endsWith('/json')) {
        response.end(JSON.stringify({ State: {} }));
      } else {
        response.writeHead(404);
        response.end('{}');
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path.join(profileDir, 'docker.sock'), resolve);
    });
    servers.push(server);
  }
  fs.writeFileSync(path.join(directory, 'docker'), [
    '#!/bin/sh',
    'if [ "$1" = "buildx" ]; then echo "github.com/docker/buildx v0.39.1"; exit 0; fi',
    'if [ "$1" = "--version" ]; then echo "Docker version 29.0.0"; exit 0; fi',
    'printf "%s\\n" "$@" > "$TEST_DOCKER_LOG"',
    'exec /bin/sh'
  ].join('\n'), { mode: 0o755 });
  child = spawn(require('electron') as string, [
    path.join(root, 'test', 'fixtures', 'terminal-entry.cjs'),
    `--user-data-dir=${path.join(directory, 'app')}`, '--remote-debugging-port=0'
  ], {
    cwd: root,
    env: { ...process.env, HOME: directory, COLIMA_HOME: colimaHome, FAKE_COLIMA_ERROR: '',
      FAKE_COLIMA_LIST_FILE: listFile, FAKE_COLIMA_LOG: commandLog, FAKE_COLIMA_PROGRESS: 'Working',
      FAKE_COLIMA_DELAY: '700', TEST_DOCKER_LOG: dockerLog, FAKE_CONTAINERD_TEST: '1', TEST_DOCKERFILE: dockerfile,
      PATH: [directory, path.join(root, 'test', 'fixtures'), process.env.PATH].join(path.delimiter) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout?.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr?.on('data', (data: Buffer) => { output += data.toString(); });
  const window = await connectToWindow(child, () => output);
  t.after(() => window.socket.close());
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#total-count')?.textContent === '4'"), 'instances loaded');
  for (const locale of ['zh-CN', 'zh-TW', 'en-US', 'fr-FR', 'es-ES']) {
    await changeLanguage(window, locale);
    for (const width of [1024, 1440]) {
      await window.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      const layout = await window.evaluate<{ topbarFits: boolean; headingFits: boolean; guidesFit: boolean }>(`(() => {
        const brand = document.querySelector('.brand').getBoundingClientRect();
        const controls = document.querySelector('.topbar-right').getBoundingClientRect();
        const title = document.querySelector('.page-heading > div:first-child').getBoundingClientRect();
        const actions = document.querySelector('.instance-heading-actions').getBoundingClientRect();
        const cards = [...document.querySelectorAll('.guide-card')];
        return { topbarFits: brand.right <= controls.left && controls.right <= innerWidth,
          headingFits: title.right <= actions.left && actions.right <= innerWidth,
          guidesFit: cards.length === 4 && cards.every((card) => {
            const bounds = card.getBoundingClientRect();
            const button = card.querySelector('button').getBoundingClientRect();
            return button.left >= bounds.left && button.right <= bounds.right && bounds.right <= innerWidth;
          }) };
      })()`);
      assert.deepEqual(layout, { topbarFits: true, headingFits: true, guidesFit: true }, `${locale} instance controls and guides fit at ${width}px`);
    }
  }
  await window.send('Emulation.clearDeviceMetricsOverride');
  await changeLanguage(window, 'en-US');
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('.topbar select')"), false);
  assert.equal(await window.evaluate<string>("document.querySelector('.topbar-profile-name').textContent"), 'default');
  assert.equal(await window.evaluate<string>("document.querySelector('.topbar-profile').title"), 'default (docker)');
  await window.evaluate("document.querySelector('#nav-containers').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('default-container'), 'default containers');

  async function select(name: string) {
    const previous = await window.evaluate<string>("document.querySelector('.sidebar nav [aria-current=\"page\"]').id");
    await window.evaluate("document.querySelector('#nav-instances').click()");
    const selector = `[aria-label=${JSON.stringify(`Use ${name}`)}]`;
    await waitFor(() => window.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(`${selector}:not(:disabled)`)})`), `instance ${name} action`);
    await window.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await waitFor(() => window.evaluate<boolean>(`document.querySelector('.topbar-profile-name').textContent === ${JSON.stringify(name)} && !document.querySelector('.operation-dialog')`), `select ${name}`);
    if (previous !== 'nav-instances') await window.evaluate(`document.getElementById(${JSON.stringify(previous)}).click()`);
  }
  await select('dev');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('dev-container'), 'dev containers');
  assert.doesNotMatch(await window.evaluate<string>("document.querySelector('#container-rows').textContent"), /default-container/);
  assert.equal((await window.evaluate<{ error?: unknown }>("window.desktop.pullPublicHubImage('nginx', 'v1')")).error, undefined);
  assert.deepEqual(profilePulls, ['dev:docker.io/nginx:v1']);
  const details = await window.evaluate<{ images: string[]; volumes: string[]; cpu: number }>(`(async () => {
    const images = await window.desktop.listImages();
    const volumes = await window.desktop.listVolumes();
    const settings = await window.desktop.getColimaSettings();
    if (images.error || volumes.error || settings.error || !settings.value) throw Error('profile data unavailable');
    return { images: images.value.map(x => x.reference), volumes: volumes.value.volumes.map(x => x.name), cpu: settings.value.cpu };
  })()`);
  assert.deepEqual(details, { images: ['dev:latest'], volumes: ['dev-volume'], cpu: 3 });
  const saved = await window.evaluate<{ value?: { cpu: number }; error?: unknown }>(`(async () => {
    const settings = await window.desktop.getColimaSettings();
    return window.desktop.saveColimaSettings(settings.value.revision, {cpu: 1});
  })()`);
  assert.equal(saved.value?.cpu, 1);
  assert.match(fs.readFileSync(path.join(colimaHome, 'default', 'colima.yaml'), 'utf8'), /cpu: 2/);
  assert.match(fs.readFileSync(path.join(colimaHome, 'dev', 'colima.yaml'), 'utf8'), /cpu: 1/);
  const invalid = await window.evaluate<{ error: { key: string } }>("window.desktop.perform('delete', 'dev')");
  assert.equal(invalid.error.key, 'errorProfileMustStop');
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.operation-dialog')"), 'failed deletion refresh');
  const duplicate = await window.evaluate<{ error: { key: string } }>("window.desktop.perform('create', 'dev', 'containerd')");
  assert.equal(duplicate.error.key, 'errorProfileExists');
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.operation-dialog')"), 'duplicate creation refresh');
  const runtimeChange = await window.evaluate<{ error: { key: string } }>("window.desktop.perform('start', 'containerd', 'docker')");
  assert.equal(runtimeChange.error.key, 'errorInvalidRuntime');
  const unsupportedRuntime = await window.evaluate<{ error: { key: string } }>("window.desktop.perform('create', 'cannot-create', 'incus')");
  assert.equal(unsupportedRuntime.error.key, 'errorInvalidRuntime');
  await chooseContainerMenuAction(window, 'dev-container', 'shell');
  await waitFor(() => fs.existsSync(dockerLog) && fs.readFileSync(dockerLog, 'utf8').includes(path.join(colimaHome, 'dev', 'docker.sock')), 'dev terminal socket');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.terminal-session-name')?.textContent.includes('dev-container (dev)')"), 'terminal instance label');
  await select('default');
  assert.match(await window.evaluate<string>("document.querySelector('.terminal-session-name').textContent"), /dev-container \(dev\)/);
  const stale = await window.evaluate<{ error: { key: string } }>(`window.desktop.startTerminal(100, {kind:'container', containerId:${JSON.stringify('b'.repeat(64))}, profile:'dev'}, {cols:80, rows:24})`);
  assert.equal(stale.error.key, 'errorTerminal');
  assert.equal((await window.evaluate<{ error?: unknown }>("window.desktop.writeTerminal(1, 'exit\\n')")).error, undefined);
  await select('containerd');
  assert.equal(await window.evaluate<string>("document.querySelector('.topbar-profile-runtime').textContent.trim()"), '(containerd)');
  const sidebarHas = (label: string, text: string) => window.evaluate<boolean>(`[...document.querySelectorAll('.sidebar-components > div')].some(row =>
    row.querySelector('dt')?.textContent === ${JSON.stringify(label)} && row.querySelector('dd')?.textContent.trim() === ${JSON.stringify(text)})`);
  await waitFor(() => sidebarHas('containerd', 'v2.3.1'), 'selected containerd server version');
  assert.equal(await window.evaluate<boolean>("[...document.querySelectorAll('.sidebar-components dt')].some(dt => dt.textContent === 'Buildx')"), false);
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('worker-container'), 'containerd containers');
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#container-rows').textContent.includes('1.25%')"), 'containerd CPU statistics');
  await window.evaluate("document.querySelector('button[aria-label=\"Container properties: worker-container\"]').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#properties-tab-advanced')"), 'containerd properties');
  await window.evaluate("document.querySelector('#properties-tab-advanced').click()");
  assert.match(await window.evaluate<string>("document.querySelector('#properties-panel-advanced').textContent"), /"sleep"/);
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#properties-save, #properties-tab-resources')"), true);
  await window.evaluate("document.querySelector('.container-properties-dialog .dialog-actions button').click()");
  await waitFor(() => window.evaluate<boolean>(
    "document.activeElement?.getAttribute('aria-label') === 'Container properties: worker-container'"),
  'containerd properties focus restored');
  await chooseContainerMenuAction(window, 'worker-container', 'logs');
  const logOutput = (text: string) => window.evaluate<boolean>(
    `document.querySelector('.container-logs-output')?.textContent.includes(${JSON.stringify(text)})`);
  await waitFor(() => logOutput('live-containerd-output'), 'containerd live logs');
  await window.evaluate("[...document.querySelectorAll('.container-logs-dialog button')].find(button => button.textContent === 'Load earlier logs').click()");
  await waitFor(() => logOutput('earlier-containerd-output'), 'containerd earlier logs');
  await window.evaluate("[...document.querySelectorAll('.container-logs-dialog button')].find(button => button.textContent === 'Close').click()");
  await waitFor(() => window.evaluate<boolean>("document.activeElement?.getAttribute('aria-label') === 'More actions for worker-container'"),
    'containerd log focus restored');
  await chooseContainerMenuAction(window, 'worker-container', 'shell');
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#terminal-session-2 .xterm-helper-textarea')"), 'containerd shell session');
  const rejectedShell = await window.evaluate<{ error: { key: string } }>(
    "window.desktop.startTerminal(100, {kind:'container', containerId:'--help', profile:'containerd'}, {cols:80, rows:24})");
  assert.equal(rejectedShell.error.key, 'errorTerminal');
  assert.equal((await window.evaluate<{ error?: unknown }>("window.desktop.writeTerminal(2, 'printf \"runtime-shell-ok\\\\n\"\\n')")).error, undefined);
  const shellOutput = (expected: string) => window.evaluate<boolean>(
    `[...document.querySelectorAll('#terminal-session-2 .xterm-rows > div')].some(row => row.textContent.trim() === ${JSON.stringify(expected)})`);
  await waitFor(() => shellOutput('runtime-shell-ok'), 'interactive containerd shell output');
  await window.evaluate("document.querySelector('#nav-images').click()");
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#images')?.textContent.includes('docker.io/library/alpine')"), 'containerd images');
  assert.equal(await window.evaluate<boolean>("!!document.querySelector('#my-hub-tab')"), true);
  await window.evaluate(`(() => {
    document.querySelector('#pull-image').click();
  })()`);
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#pull-hub-search')"), 'containerd Hub search');
  await window.evaluate(`(() => {
    const field = document.querySelector('#pull-hub-search');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'nginx');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await window.evaluate("document.querySelector('#pull-hub-search-button').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('.pull-image-dialog input[value=\"nginx\"][type=radio]')"), 'containerd Hub result');
  await window.evaluate("document.querySelector('.pull-image-dialog input[value=\"nginx\"][type=radio]').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#pull-image-submit:not(:disabled)')"), 'containerd Hub tags');
  await window.evaluate("document.querySelector('#pull-image-submit').click()");
  await waitFor(() => window.evaluate<boolean>(
    "document.querySelector('.operation-bar')?.value === 1572864 && document.querySelector('.operation-bar')?.max === 4194304"),
  'containerd measured progress after an unmeasured status line');
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.operation-dialog') && !document.querySelector('.pull-image-dialog')"), 'containerd public pull completion');
  const privatePull = await window.evaluate<{ error?: unknown }>(`(async () => {
    const login = await window.desktop.loginHubWithToken('alice', 'fixture-token');
    if (login.error) return login;
    return window.desktop.pullMyHubImage('alice/private-app', 'latest');
  })()`);
  assert.equal(privatePull.error, undefined);
  assert.doesNotMatch(fs.readFileSync(commandLog, 'utf8'), /fixture-token|YWxpY2U6Zml4dHVyZS10b2tlbg==/);
  await window.evaluate("document.querySelector('#nav-builds').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('.build-heading-actions .button-primary:not(:disabled)')"), 'containerd build readiness');
  const result = await window.evaluate<{ error?: unknown }>(`(async () => {
    await window.desktop.chooseDockerfile();
    return window.desktop.runDockerfile('build', { builder: 'containerd', architecture: 'arm64', image: 'ct-test', tag: 'latest', buildArgs: [] });
  })()`);
  assert.equal(result.error, undefined);
  const history = await window.evaluate<{ value: { builds: { imageReferences: string[] }[] } }>("window.desktop.listBuildHistory()");
  assert.deepEqual(history.value.builds.map((record) => record.imageReferences), [['docker.io/library/ct-test:latest']]);
  const commandArgs: Array<{ args: string[] }> = fs.readFileSync(commandLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(commandArgs.some(({ args }) => JSON.stringify(args) === JSON.stringify([
    'nerdctl', '--profile=containerd', '--', '--address=/run/containerd/containerd.sock', '--namespace=default',
    'exec', '-it', '--', 'd'.repeat(64), '/bin/sh'
  ])));
  assert.ok(commandArgs.some(({ args }) => args.slice(0, 5).join(' ') === 'ssh --profile=containerd -- sudo systemd-run' &&
    args.slice(args.indexOf('nerdctl'), args.indexOf('nerdctl') + 4).join(' ') ===
    'nerdctl --address=/run/containerd/containerd.sock --namespace=default build'));
  await window.evaluate("document.querySelector('#nav-containers').click()");
  assert.equal(await window.evaluate<boolean>("document.querySelector('#error').hidden"), true);
  await select('Dev_1');
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('Start the selected instance'), 'externally named instance');
  const continuedOutput = await window.evaluate<string>(`new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => { unsubscribe(); reject(new Error('No output from original session: ' + output)); }, 5000);
    const finish = (error) => { clearTimeout(timer); unsubscribe(); if (error) reject(error); else resolve(output); };
    const unsubscribe = window.desktop.onTerminalEvent(event => {
      if (event.id !== 2) return;
      if (event.type === 'exit') { finish(new Error('Original shell exited: ' + event.exitCode)); return; }
      output += event.data;
      if (output.includes('runtime-shell-still-live')) finish();
    });
    window.desktop.writeTerminal(2, 'printf \"runtime-shell-%s\\\\n\" still-live\\n').then(result => {
      if (result.error) finish(new Error(result.error.key));
    }, finish);
  })`);
  assert.match(continuedOutput, /runtime-shell-still-live/);
  assert.equal((await window.evaluate<{ error?: unknown }>("window.desktop.writeTerminal(2, 'exit\\n')")).error, undefined);
  const defaultProfile = profiles.find((profile) => profile.name === 'default');
  assert.ok(defaultProfile);
  profiles.splice(profiles.indexOf(defaultProfile), 1);
  writeList();
  await window.evaluate("document.querySelector('#nav-instances').click(); document.querySelector('#refresh').click()");
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('#use-default-instance') && document.querySelector('.topbar-profile-name').textContent === 'Dev_1'"), 'missing default stays selected');
  assert.doesNotMatch(fs.readFileSync(commandLog, 'utf8'), /"start","--profile=default"/);
  profiles.unshift(defaultProfile);
  writeList();
  await window.evaluate("document.querySelector('#refresh').click()");
  await waitFor(() => window.evaluate<boolean>("[...document.querySelectorAll('.instance-name')].some((item) => item.textContent === 'default')"), 'default instance restored');
  await window.evaluate("document.querySelector('#nav-instances').click(); document.querySelector('#create-instance').click()");
  assert.deepEqual(await window.evaluate<string[]>("[...document.querySelector('#profile-runtime').options].map(option => option.value)"),
    ['docker', 'containerd']);
  assert.equal(await window.evaluate<string>("document.querySelector('#profile-runtime').value"), 'docker');
  await window.evaluate(`(() => {
    const input = document.querySelector('#instance-dialog-title').parentElement.querySelector('input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'dev');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  assert.equal(await window.evaluate<boolean>("document.querySelector('#instance-dialog-title').parentElement.querySelector('[type=submit]').disabled"), true);
  await window.evaluate(`(() => {
    const input = document.querySelector('#instance-dialog-title').parentElement.querySelector('input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'sandbox');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const runtime = document.querySelector('#profile-runtime');
    runtime.value = 'containerd';
    runtime.dispatchEvent(new Event('change', { bubbles: true }));
    const set = (id, value) => {
      const field = document.querySelector(id);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('#profile-cpu', '1');
    set('#profile-memory', '1');
    set('#profile-disk', '40');
  })()`);
  await waitFor(() => window.evaluate<boolean>("document.querySelector('#profile-cpu').value === '1' && document.querySelector('#profile-disk').value === '40' && !document.querySelector('#instance-dialog-title').parentElement.querySelector('[type=submit]').disabled"), 'create resources');
  await window.evaluate("document.querySelector('#instance-dialog-title').parentElement.querySelector('[type=submit]').click()");
  await waitFor(() => fs.existsSync(commandLog) && fs.readFileSync(commandLog, 'utf8').includes('"start","--profile=sandbox","--runtime=containerd","--cpus=1","--memory=1","--disk=40"]'), 'create command');
  profiles.push({ name: 'sandbox', status: 'Running', runtime: 'containerd', cpus: 2 });
  writeList();
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.topbar-profile-name').textContent === 'sandbox' && !document.querySelector('.operation-dialog')"), 'created instance selection');
  assert.equal(await window.evaluate<string>("document.querySelector('.topbar-profile').title"), 'sandbox (containerd)');
  await waitFor(() => sidebarHas('containerd', 'v2.4.0'), 'new instance has its own server version');
  await window.evaluate("document.querySelector('[aria-label=\"Stop sandbox\"]').click()");
  await waitFor(() => fs.readFileSync(commandLog, 'utf8').includes('"stop","--profile=sandbox"'), 'stop command');
  const sandbox = profiles.find((profile) => profile.name === 'sandbox');
  assert.ok(sandbox);
  sandbox.status = 'Stopped';
  writeList();
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.operation-dialog')"), 'stop refresh');
  await waitFor(() => sidebarHas('containerd', 'Stopped'), 'stopped instance does not show a stale version');
  await window.evaluate("document.querySelector('[aria-label=\"Delete instance sandbox\"]').click()");
  assert.match(await window.evaluate<string>("document.querySelector('[role=alertdialog]').textContent"), /containers, images, and volumes/);
  await window.evaluate("document.querySelector('[role=alertdialog] .button:not(.button-danger)').click()");
  assert.doesNotMatch(fs.readFileSync(commandLog, 'utf8'), /"delete","--profile=sandbox"/);
  await window.evaluate("document.querySelector('[aria-label=\"Delete instance sandbox\"]').click()");
  await window.evaluate("document.querySelector('[role=alertdialog] .button-danger').click()");
  await waitFor(() => fs.readFileSync(commandLog, 'utf8').includes('"delete","--profile=sandbox","--data","--force"'), 'delete command');
  profiles.splice(profiles.indexOf(sandbox), 1);
  writeList();
  await waitFor(() => window.evaluate<boolean>("document.querySelector('.topbar-profile-name').textContent === 'default' && !document.querySelector('.operation-dialog')"), 'fallback after deletion');
  profiles.push({ name: 'broken', status: 'Broken', runtime: 'docker', cpus: 2 });
  writeList();
  await window.evaluate("document.querySelector('#refresh').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('[aria-label=\"Delete instance broken\"]:not(:disabled)')"), 'broken instance deletion');
  await window.evaluate("document.querySelector('[aria-label=\"Delete instance broken\"]').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('[role=alertdialog] .button-danger')"), 'broken deletion confirmation');
  await window.evaluate("document.querySelector('[role=alertdialog] .button-danger').click()");
  await waitFor(() => fs.readFileSync(commandLog, 'utf8').includes('"delete","--profile=broken","--data","--force"'), 'broken instance delete command');
  profiles.splice(profiles.findIndex((profile) => profile.name === 'broken'), 1);
  writeList();
  await waitFor(() => window.evaluate<boolean>("!document.querySelector('.operation-dialog')"), 'broken instance deleted');
  await window.evaluate("document.querySelector('#create-instance').click()");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#instance-dialog-title')"), 'create dialog');
  await window.evaluate(`(() => {
    const input = document.querySelector('#instance-dialog-title').parentElement.querySelector('input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'orphan');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#instance-dialog-title').parentElement.querySelector('[type=submit]').click();
  })()`);
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#notice').textContent")).includes('was created, but could not be selected'), 'partial creation notice');
  assert.equal(await window.evaluate<string>("document.querySelector('.topbar-profile-name').textContent"), 'default');
  await window.evaluate("void window.desktop.perform('start', 'default')");
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('.operation-dialog')"), 'operation before renderer reload');
  await window.send('Page.reload');
  await waitFor(() => window.evaluate<boolean>("!!document.querySelector('#create-instance:not(:disabled)') && !document.querySelector('.operation-dialog')"), 'profile initialization after ongoing operation');
  await window.evaluate("document.querySelector('#nav-containers').click()");
  await waitFor(async () => (await window.evaluate<string>("document.querySelector('#container-rows').textContent")).includes('default-container'), 'container access after initialization retry');
});
