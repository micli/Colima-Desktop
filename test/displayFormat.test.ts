// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { isAnonymousVolume, stringLabels, volumeInActiveUse, volumeName } from '../src/volumes';
import { formatBytes, relativeTime } from '../src/renderer/src/format';
import { filterVolumes, volumeBytes } from '../src/renderer/src/volumeUtils';
import { localizedError, unwrap } from '../src/renderer/src/uiUtils';
import { appendLine, initialLanguage, initialTheme, LocalizedError, transferState, unwrap as unwrapDesktop } from '../src/renderer/src/desktop/model';
import type { VolumeSummary } from '../src/types';

function volume(name: string): VolumeSummary {
  return {
    name, driver: 'local', created: null, inUse: false, active: false, anonymous: false,
    labels: {}, mountpoint: null, scope: null, options: null, containers: []
  };
}

test('byte and relative time formatting keep empty and invalid values distinct', () => {
  assert.equal(formatBytes(0, 'en-US'), '0 B');
  assert.equal(formatBytes(1536, 'en-US'), '1.5 KiB');
  assert.equal(relativeTime(null, 'en-US'), '—');
  assert.equal(relativeTime('', 'en-US'), '—');
  assert.equal(relativeTime('not-a-date', 'en-US'), '—');
  assert.match(relativeTime(Date.now() - 2 * 60 * 60 * 1000, 'en-US'), /hour/);
});

test('volume names, labels, and unknown sizes follow the displayed rules', () => {
  assert.equal(volumeName('Data_1.old'), 'Data_1.old');
  assert.throws(() => volumeName('../data'), /Invalid volume name/);
  assert.deepEqual(stringLabels('project=shop,tier=web'), { project: 'shop', tier: 'web' });
  assert.throws(() => stringLabels('project'), /Invalid volume labels/);
  assert.throws(() => stringLabels({ project: 1 }), /Invalid volume labels/);
  assert.equal(isAnonymousVolume('a'.repeat(64), {}), true);
  assert.equal(isAnonymousVolume('data', { 'nerdctl/anonymous-volumes': '' }), true);
  assert.equal(volumeInActiveUse(['exited', 'dead']), false);
  assert.equal(volumeInActiveUse(['exited', 'running']), true);

  const sizes = { alpha: 8, beta: null as number | null };
  assert.deepEqual(volumeBytes([volume('alpha'), volume('beta'), volume('gamma')], sizes), { known: 8, unknown: 2 });
  assert.deepEqual(filterVolumes([volume('beta'), volume('alpha')], '', 'all', 'size', true, sizes).map((item) => item.name), ['alpha', 'beta']);
});

test('renderer errors and operation lines keep their identity and bounds', () => {
  assert.equal(unwrap({ value: 3 }), 3);
  assert.throws(() => unwrap({ error: { key: 'errorBusy', parameters: {} } }), (error: unknown) =>
    error instanceof Error && error.message === 'errorBusy');
  assert.equal(localizedError(new Error('disk full')).parameters.detail, 'disk full');
  assert.throws(() => unwrapDesktop({ error: { key: 'errorBridge', parameters: {} } }), (error: unknown) =>
    error instanceof LocalizedError && error.localizedMessage.key === 'errorBridge');

  assert.deepEqual(appendLine(['same'], 'same'), ['same']);
  assert.equal(appendLine(Array.from({ length: 500 }, (_, index) => String(index)), 'next').length, 500);
  assert.equal(appendLine(Array.from({ length: 500 }, (_, index) => String(index)), 'next')[499], 'next');
  assert.equal(transferState({ status: 'waiting', layer: 'kept', current: 1, total: 4 }).transferMeasurement?.current, 1);
  assert.equal(transferState({ status: 'waiting' }).transferMeasurement, undefined);
  assert.deepEqual(transferState({ status: 'downloading', layer: 'layer', current: 2, total: 4 }).transferMeasurement, { layer: 'layer', current: 2, total: 4 });
});

test('saved language and theme preferences fall back without dropping the session', () => {
  const store = new Map<string, string>();
  const windowStub = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); }
    }
  };
  const previousWindow = globalThis.window;
  Object.assign(globalThis, { window: windowStub });
  try {
    store.set('colima-desktop-language', 'zh_TW');
    assert.equal(initialLanguage().locale, 'zh-TW');
    store.set('colima-desktop-theme', 'blue');
    const theme = initialTheme();
    assert.equal(theme.value, 'system');
    assert.equal(theme.error?.key, 'errorThemePreference');
    store.delete('colima-desktop-theme');
    assert.deepEqual(initialTheme(), { value: 'system', error: null });
  } finally {
    Object.assign(globalThis, { window: previousWindow });
  }
});
