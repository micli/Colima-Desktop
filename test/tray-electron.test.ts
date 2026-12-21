// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = process.env.COLIMA_TEST_ROOT || path.resolve(__dirname, '../../..');

test('Electron tray opens settings, survives window close, and starts the default instance', {
  skip: process.env.COLIMA_DESKTOP_E2E !== '1' ? 'set COLIMA_DESKTOP_E2E=1 with a graphical desktop' : false,
  timeout: 60_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-tray-e2e-'));
  const colimaHome = path.join(directory, 'colima');
  fs.mkdirSync(colimaHome);
  const child = spawn(require('electron') as string, [
    path.join(root, 'test', 'fixtures', 'tray-entry.cjs'),
    `--user-data-dir=${path.join(directory, 'profile')}`
  ], {
    cwd: root,
    env: {
      ...process.env,
      HOME: directory,
      COLIMA_HOME: colimaHome,
      PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
      FAKE_COLIMA_LIST: '{"name":"default","status":"Stopped"}\n',
      FAKE_COLIMA_ERROR: '',
      FAKE_COLIMA_PROGRESS: 'Starting virtual machine',
      FAKE_COLIMA_DELAY: '2500',
      FAKE_COLIMA_LIST_DELAY: '600',
      FAKE_COLIMA_LOG: path.join(directory, 'commands.log')
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exit;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const result = await exit;
  assert.equal(result.code, 0, output);
  assert.match(output, /TRAY_E2E_OK/);
});
