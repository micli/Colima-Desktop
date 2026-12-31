// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { trayMenuTemplate } from '../src/tray';
import type { TrayState } from '../src/tray';
import type { ColimaAction } from '../src/types';

test('tray menu reflects the default instance and can stop it', () => {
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
  assert.equal(stopped[5]?.label, 'Stop default instance');
  assert.equal(stopped[5]?.enabled, false);
  stopped[3]?.click?.({} as never, {} as never, {} as never);
  assert.deepEqual(calls, ['settings']);

  const running = trayMenuTemplate('zh-CN', ready('Running'), false, actions);
  assert.equal(running[0]?.label, '默认实例: 运行中');
  assert.equal(running[5]?.label, '停止默认实例');
  assert.equal(running[5]?.enabled, true);
  running[5]?.click?.({} as never, {} as never, {} as never);
  assert.deepEqual(calls, ['settings', 'stop']);
  assert.equal(trayMenuTemplate('en-US', ready(), false, actions)[0]?.label, 'Default instance: No instances');
  assert.equal(trayMenuTemplate('en-US', ready(), false, actions)[5]?.enabled, false);
  for (const state of [ready('Starting'), { kind: 'loading' }, { kind: 'unavailable' }] satisfies TrayState[]) {
    assert.equal(trayMenuTemplate('en-US', state, false, actions)[5]?.enabled, false);
  }
  assert.equal(trayMenuTemplate('en-US', ready('Running'), true, actions)[5]?.enabled, false);
  const stoppedIncus = trayMenuTemplate('en-US', {
    kind: 'ready', snapshot: { instances: [{ name: 'default', status: 'Stopped', runtime: 'incus' }], version: '' }
  }, false, actions);
  assert.equal(stoppedIncus[5]?.enabled, false);
  const runningIncus = trayMenuTemplate('en-US', {
    kind: 'ready', snapshot: { instances: [{ name: 'default', status: 'Running', runtime: 'incus' }], version: '' }
  }, false, actions);
  assert.equal(runningIncus[5]?.enabled, true);
});

test('tray menu follows the selected instance rather than a profile named default', () => {
  const calls: string[] = [];
  const actions = {
    open: () => calls.push('open'),
    settings: () => calls.push('settings'),
    about: () => calls.push('about'),
    perform: (action: ColimaAction) => calls.push(action),
    quit: () => calls.push('quit')
  };
  const running: TrayState = {
    kind: 'ready',
    snapshot: {
      instances: [
        { name: 'windows-containerd', status: 'Running' },
        { name: 'windows-validation', status: 'Running' }
      ],
      version: ''
    }
  };
  const selected = trayMenuTemplate('zh-CN', running, false, actions, 'windows-validation');
  assert.equal(selected[0]?.label, '默认实例: windows-validation · 运行中');
  assert.equal(selected[5]?.label, '停止默认实例');
  assert.equal(selected[5]?.enabled, true);
  selected[5]?.click?.({} as never, {} as never, {} as never);
  assert.deepEqual(calls, ['stop']);

  const stopped = trayMenuTemplate('en-US', {
    kind: 'ready',
    snapshot: {
      instances: [
        { name: 'windows-validation', status: 'Stopped' },
        { name: 'windows-containerd', status: 'Running' }
      ],
      version: ''
    }
  }, false, actions, 'windows-validation');
  assert.equal(stopped[0]?.label, 'Default instance: windows-validation · Stopped');
  assert.equal(stopped[5]?.enabled, false);
  assert.equal(trayMenuTemplate('zh-CN', running, true, actions, 'windows-validation')[5]?.enabled, false);
  assert.equal(trayMenuTemplate('zh-CN', { kind: 'loading' }, false, actions, 'windows-validation')[0]?.label,
    '默认实例: windows-validation · 正在读取 Colima 状态…');
});
