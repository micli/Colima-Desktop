const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { acquireSingleInstanceLock, showOrCreateWindow } = require('../src/single-instance');

test('all profiles use the same lock directory and restore their user data path', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-desktop-lock-'));
  const originalUserInfo = os.userInfo;
  os.userInfo = () => ({ homedir: home });
  try {
    function fakeApp(profile, outcome) {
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
    assert.ok(fs.existsSync(first.paths[0]));

    const failing = fakeApp('/profile-c', new Error('lock failure'));
    assert.throws(() => acquireSingleInstanceLock(failing), /lock failure/);
    assert.equal(failing.paths[1], '/profile-c');
  } finally {
    os.userInfo = originalUserInfo;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a repeated launch restores, shows, and focuses the existing window', () => {
  const calls = [];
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

test('a repeated launch recreates a window only when none exists', () => {
  let created = 0;
  showOrCreateWindow({ getAllWindows: () => [] }, () => { created++; });
  assert.equal(created, 1);
});
