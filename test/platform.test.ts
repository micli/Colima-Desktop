// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { hostCommand, joinPathEntries, pathDelimiter, toWslPath, windowsProcessEnvironment } from '../src/platform';

test('path primitives follow the target platform rather than the host', () => {
  assert.equal(pathDelimiter('win32'), ';');
  assert.equal(pathDelimiter('linux'), ':');
  assert.equal(joinPathEntries('darwin', ['/usr/bin', '/opt/homebrew/bin', false, undefined]),
    '/usr/bin:/opt/homebrew/bin');
  assert.equal(joinPathEntries('win32', ['C:\\Windows', 'C:\\Tools']), 'C:\\Windows;C:\\Tools');
});

test('maps only Windows drive paths into WSL and wraps bare commands', () => {
  assert.equal(toWslPath('C:\\Users\\micl\\colima'), '/mnt/c/Users/micl/colima');
  assert.equal(toWslPath('E:/Colima Desktop/bin/colima'), '/mnt/e/Colima Desktop/bin/colima');
  assert.throws(() => toWslPath('colima'), /Cannot map/);
  assert.throws(() => toWslPath('\\\\server\\share\\colima'), /Cannot map/);

  assert.deepEqual(hostCommand('linux', 'colima', ['version']), { file: 'colima', args: ['version'] });
  assert.deepEqual(hostCommand('win32', 'colima', ['version']), {
    file: 'wsl.exe', args: ['--', 'colima', 'version']
  });
  assert.deepEqual(hostCommand('win32', 'colima', ['version'], { COLIMA_WSL_DISTRO: 'Ubuntu-26.04' }), {
    file: 'wsl.exe', args: ['--distribution', 'Ubuntu-26.04', '--', 'colima', 'version']
  });
  assert.equal(windowsProcessEnvironment({ PATH: 'C:\\Windows' }).WSL_UTF8, '1');
  assert.equal(windowsProcessEnvironment({ WSL_UTF8: '1' }).WSL_UTF8, '1');
  assert.deepEqual(hostCommand('win32', 'C:\\fixture\\colima', ['version']), {
    file: 'C:\\fixture\\colima', args: ['version']
  });
  assert.throws(() => hostCommand('win32', 'colima', [], { COLIMA_WSL_DISTRO: '../Ubuntu' }), /Invalid WSL distribution/);
});
