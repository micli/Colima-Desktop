// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';
import type { App } from 'electron';
import { acquireSingleInstanceLock, showOrCreateWindow, windowCloseAction } from '../src/single-instance';

test('all profiles use the same lock directory and restore their user data path', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-desktop-lock-'));
  const user = os.userInfo();
  const mocked = mock.method(os, 'userInfo', () => ({ ...user, homedir: home }));
  try {
    function fakeApp(profile: string, outcome: boolean | Error): Pick<App, 'getPath' | 'setPath' | 'requestSingleInstanceLock'> & { paths: string[] } {
      return {
        paths: [],
        getPath: () => profile,
        setPath(_name, value) { this.paths.push(value); },
        requestSingleInstanceLock() {
          if (outcome instanceof Error) throw outcome;
          return outcome;
        }
      };
    }
    const first = fakeApp('/profile-a', true);
    const second = fakeApp('/profile-b', false);
    assert.equal(acquireSingleInstanceLock(first), true);
    assert.equal(acquireSingleInstanceLock(second), false);
    assert.equal(first.paths[0], second.paths[0]);
    assert.equal(first.paths[1], '/profile-a');
    assert.equal(second.paths[1], '/profile-b');
    assert.ok(first.paths[0]);
    assert.ok(fs.existsSync(first.paths[0]));

    const failing = fakeApp('/profile-c', new Error('lock failure'));
    assert.throws(() => acquireSingleInstanceLock(failing), /lock failure/);
    assert.equal(failing.paths[1], '/profile-c');
  } finally {
    mocked.mock.restore();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a repeated launch restores, shows, and focuses the existing window', () => {
  const calls: string[] = [];
  const window = {
    isMinimized: () => true,
    isVisible: () => false,
    restore: () => calls.push('restore'),
    show: () => calls.push('show'),
    focus: () => calls.push('focus')
  };
  showOrCreateWindow({ getAllWindows: () => [window] }, () => calls.push('create'));
  assert.deepEqual(calls, ['restore', 'show', 'focus']);
});

test('the title-bar close hides the window so the tray can show it again', () => {
  assert.equal(windowCloseAction(false, false, true), 'hide');
  assert.equal(windowCloseAction(true, false, true), 'close');
  assert.equal(windowCloseAction(false, true, true), 'block');
  assert.equal(windowCloseAction(false, false, false), 'close');
});

test('a repeated launch recreates a window only when none exists', () => {
  let created = 0;
  showOrCreateWindow({ getAllWindows: () => [] }, () => { created++; });
  assert.equal(created, 1);
});
