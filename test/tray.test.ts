// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { trayMenuTemplate } from '../src/tray';
import type { TrayState } from '../src/tray';
import type { ColimaAction } from '../src/types';

test('tray menu reflects the default instance and dispatches its actions', () => {
  const calls: string[] = [];
  const actions = {
    open: () => calls.push('open'),
    settings: () => calls.push('settings'),
    about: () => calls.push('about'),
    perform: (action: ColimaAction) => calls.push(action),
    quit: () => calls.push('quit')
  };
  const ready = (status?: string): TrayState => ({
    kind: 'ready',
    snapshot: { instances: status ? [{ name: 'default', status }, { name: 'other', status: 'Running' }] : [], version: '' }
  });
  const stopped = trayMenuTemplate('en-US', ready('Stopped'), false, actions);
  assert.equal(stopped[0]?.label, 'Default instance: Stopped');
  assert.equal(stopped[5]?.enabled, true);
  assert.equal(stopped[6]?.enabled, false);
  stopped[5]?.click?.({} as never, {} as never, {} as never);
  stopped[3]?.click?.({} as never, {} as never, {} as never);
  assert.deepEqual(calls, ['start', 'settings']);

  const running = trayMenuTemplate('zh-CN', ready('Running'), false, actions);
  assert.equal(running[0]?.label, '默认实例: 运行中');
  assert.equal(running[5]?.enabled, false);
  assert.equal(running[6]?.enabled, true);
  assert.equal(trayMenuTemplate('en-US', ready(), false, actions)[5]?.enabled, true);
  for (const state of [ready('Starting'), { kind: 'loading' }, { kind: 'unavailable' }] satisfies TrayState[]) {
    const menu = trayMenuTemplate('en-US', state, false, actions);
    assert.equal(menu[5]?.enabled, false);
    assert.equal(menu[6]?.enabled, false);
  }
  assert.equal(trayMenuTemplate('en-US', ready('Running'), true, actions)[6]?.enabled, false);
  const stoppedIncus = trayMenuTemplate('en-US', {
    kind: 'ready', snapshot: { instances: [{ name: 'default', status: 'Stopped', runtime: 'incus' }], version: '' }
  }, false, actions);
  assert.equal(stoppedIncus[5]?.enabled, false);
  assert.equal(stoppedIncus[6]?.enabled, false);
  const runningIncus = trayMenuTemplate('en-US', {
    kind: 'ready', snapshot: { instances: [{ name: 'default', status: 'Running', runtime: 'incus' }], version: '' }
  }, false, actions);
  assert.equal(runningIncus[5]?.enabled, false);
  assert.equal(runningIncus[6]?.enabled, true);
});
