// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDesktopPreferences } from '../src/main/services/desktopPreferences';
import { createQuitHandler, stopOnQuitEnabled } from '../src/main/services/quitHandler';

test('persists the stop-on-quit preference and reports invalid data', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-preferences-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const preferences = createDesktopPreferences(directory);
  assert.equal(preferences.getStopOnQuit(), false);
  assert.equal(preferences.setStopOnQuit(true), true);
  assert.equal(createDesktopPreferences(directory).getStopOnQuit(), true);
  assert.throws(() => preferences.setStopOnQuit('true'), /Invalid/);
  assert.equal(preferences.setStopOnQuit(false), false);
  assert.equal(createDesktopPreferences(directory).getStopOnQuit(), false);
  fs.writeFileSync(path.join(directory, 'desktop-preferences.json'), '{"stopOnQuit":"true"}');
  assert.throws(() => preferences.getStopOnQuit(), /Invalid desktop preferences/);
  fs.writeFileSync(path.join(directory, 'desktop-preferences.json'), '{"stopOnQuit":');
  assert.throws(() => preferences.getStopOnQuit(), /Invalid desktop preferences/);
});

test('does not block quit when the stop-on-quit preference cannot be read', () => {
  assert.equal(stopOnQuitEnabled(() => { throw new Error('Invalid desktop preferences'); }), false);
  assert.equal(stopOnQuitEnabled(() => true), true);
  assert.equal(stopOnQuitEnabled(() => false), false);
});

test('persists builder preferences per instance and can reset one to automatic', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-preferences-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const preferences = createDesktopPreferences(directory);
  preferences.setStopOnQuit(true);
  preferences.setBuildBuilder('default', 'local-cache');
  preferences.setBuildBuilder('dev', 'dev-cache');
  const restored = createDesktopPreferences(directory);
  assert.equal(restored.getStopOnQuit(), true);
  assert.equal(restored.getBuildBuilder('default'), 'local-cache');
  assert.equal(restored.getBuildBuilder('dev'), 'dev-cache');
  restored.setBuildBuilder('default', null);
  restored.setStopOnQuit(false);
  assert.equal(restored.getBuildBuilder('default'), null);
  assert.equal(restored.getBuildBuilder('dev'), 'dev-cache');
});

test('waits for shutdown, ignores repeated quit requests, and permits the final quit', async () => {
  let busy = false;
  let stopped = 0;
  let quits = 0;
  let prevented = 0;
  let finish: () => void = () => {};
  const stopping = new Promise<void>((resolve) => { finish = resolve; });
  const handler = createQuitHandler({
    enabled: () => true, busy: () => busy, busyError: () => new Error('busy'),
    setBusy: (value) => { busy = value; }, stopAll: () => { stopped++; return stopping; },
    showError: (error) => { throw error; }, quit: () => { quits++; }
  });
  const event = { preventDefault: () => { prevented++; } };
  assert.equal(handler.handle(event), true);
  assert.equal(handler.handle(event), true);
  assert.equal(prevented, 2);
  assert.equal(stopped, 1);
  assert.equal(busy, true);
  assert.equal(quits, 0);
  finish();
  await stopping;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(quits, 1);
  assert.equal(handler.isStopping(), false);
  assert.equal(handler.handle(event), false);
});

test('leaves the application open on errors or busy operations and allows retry', async () => {
  let enabled = false;
  let busy = false;
  let fails = true;
  let quits = 0;
  const errors: string[] = [];
  const handler = createQuitHandler({
    enabled: () => enabled, busy: () => busy, busyError: () => new Error('busy'),
    setBusy: (value) => { busy = value; },
    stopAll: async () => { if (fails) throw new Error('stop failed'); },
    showError: (error) => { errors.push(String(error)); }, quit: () => { quits++; }
  });
  const event = { preventDefault: () => {} };
  assert.equal(handler.handle(event), false);
  enabled = true;
  busy = true;
  assert.equal(handler.handle(event), true);
  assert.match(errors[0] ?? '', /busy/);
  busy = false;
  assert.equal(handler.handle(event), true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(busy, false);
  assert.equal(quits, 0);
  assert.match(errors[1] ?? '', /stop failed/);
  fails = false;
  assert.equal(handler.handle(event), true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(quits, 1);
});
