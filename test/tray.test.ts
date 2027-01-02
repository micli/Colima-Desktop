// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { trayMenuTemplate } from '../src/tray';
import type { TrayState } from '../src/tray';

test('tray menu shows the current instance status and basic actions', () => {
  const calls: string[] = [];
  const actions = {
    open: () => calls.push('open'),
    settings: () => calls.push('settings'),
    about: () => calls.push('about'),
    quit: () => calls.push('quit')
  };
  const ready = (status?: string): TrayState => ({
    kind: 'ready',
    snapshot: { instances: status ? [{ name: 'default', status }, { name: 'other', status: 'Running' }] : [], version: '' }
  });
  const stopped = trayMenuTemplate('en-US', ready('Stopped'), actions);
  assert.equal(stopped[0]?.label, 'Current instance: Stopped');
  assert.equal(stopped.length, 7);
  assert.equal(stopped.some((item) => 'label' in item && item.label === 'Stop default instance'), false);
  stopped[3]?.click?.({} as never, {} as never, {} as never);
  assert.deepEqual(calls, ['settings']);

  const running = trayMenuTemplate('zh-CN', ready('Running'), actions);
  assert.equal(running[0]?.label, '当前实例: 运行中');
  assert.equal(trayMenuTemplate('en-US', ready(), actions)[0]?.label, 'Current instance: No instances');
});

test('tray menu follows the selected instance rather than a profile named default', () => {
  const actions = {
    open: () => {},
    settings: () => {},
    about: () => {},
    quit: () => {}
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
  const selected = trayMenuTemplate('zh-CN', running, actions, 'windows-validation');
  assert.equal(selected[0]?.label, '当前实例: windows-validation · 运行中');

  const stopped = trayMenuTemplate('en-US', {
    kind: 'ready',
    snapshot: {
      instances: [
        { name: 'windows-validation', status: 'Stopped' },
        { name: 'windows-containerd', status: 'Running' }
      ],
      version: ''
    }
  }, actions, 'windows-validation');
  assert.equal(stopped[0]?.label, 'Current instance: windows-validation · Stopped');
  assert.equal(trayMenuTemplate('zh-CN', { kind: 'loading' }, actions, 'windows-validation')[0]?.label,
    '当前实例: windows-validation · 正在读取 Colima 状态…');
});
