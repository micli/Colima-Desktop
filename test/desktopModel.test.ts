// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleOperation } from '../src/renderer/src/desktop/model';

test('a main-process operation replaces the local banner and a finished one shows refresh', () => {
  const local = { message: { key: 'starting' as const, parameters: {} } };
  assert.equal(visibleOperation(null, [], local, false), local);
  assert.equal(visibleOperation(null, [], null, true)?.message.key, 'refreshingOperation');
  const quit = visibleOperation({ action: 'quit', profile: 'default', detail: 'stopping' }, ['default: stopping'], null, false);
  assert.equal(quit?.message.key, 'stoppingOnQuit');
  assert.equal(quit?.detail, 'default: stopping');
  assert.deepEqual(quit?.lines, ['default: stopping']);
});
