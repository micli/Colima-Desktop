// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRefreshResult, showLoadingPlaceholder } from '../src/renderer/src/quietRefresh';

test('scheduled refresh keeps the current list instead of showing a loading placeholder', () => {
  assert.equal(showLoadingPlaceholder(false, true), true);
  assert.equal(showLoadingPlaceholder(true, true), false);
  assert.equal(showLoadingPlaceholder(false, false), false);
  assert.equal(showLoadingPlaceholder(true, false), false);
});

test('a failed refresh keeps the last payload and a successful one can replace it with an empty list', () => {
  assert.deepEqual(applyRefreshResult(['current'], ['next'], false), ['next']);
  assert.deepEqual(applyRefreshResult(['current'], [], false), []);
  assert.deepEqual(applyRefreshResult(['current'], null, true), ['current']);
  assert.equal(applyRefreshResult(null, null, true), null);
});
