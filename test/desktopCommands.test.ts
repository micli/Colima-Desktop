// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesktopCommands } from '../src/renderer/src/desktop/commands';
import type { DesktopControls } from '../src/renderer/src/desktop/useInstanceSession';
import type { ColimaResult, DesktopBridge, LocalizedMessage } from '../src/types';

function harness(bridge: Partial<DesktopBridge> = {}) {
  const notices: Array<LocalizedMessage | null> = [];
  const errors: Array<LocalizedMessage | null> = [];
  const operations: string[] = [];
  const profiles: string[] = [];
  const calls: string[] = [];
  const controls = {
    bridge: bridge as DesktopBridge,
    busyRef: { current: false },
    externalBusyRef: { current: false },
    mountedRef: { current: true },
    requestRef: { current: 0 },
    componentsRequestRef: { current: 0 },
    activeProfileRef: { current: 'default' },
    socketPathRef: { current: '/tmp/default.sock' },
    setActiveProfile: (profile: string) => { profiles.push(profile); },
    setSocketPath: (socket: string) => { calls.push(`socket:${socket}`); },
    setContainers: (value: null) => { calls.push(`containers:${String(value)}`); },
    setMetrics: () => undefined,
    setContainerError: () => undefined,
    setMetricsError: () => undefined,
    setActionError: (error: LocalizedMessage | null) => { errors.push(error); },
    setGuideError: (error: LocalizedMessage | null) => { errors.push(error); },
    setInstallError: (error: LocalizedMessage | null) => { errors.push(error); },
    setInstallNotice: (notice: LocalizedMessage | null) => { notices.push(notice); },
    setInstalling: () => undefined,
    setNotice: (notice: LocalizedMessage | null) => { notices.push(notice); },
    setBusy: () => undefined,
    setOperation: (operation: { message: LocalizedMessage } | null | ((current: { message: LocalizedMessage } | null) => { message: LocalizedMessage } | null)) => {
      const next = typeof operation === 'function' ? operation(null) : operation;
      operations.push(next?.message.key ?? 'cleared');
    },
    refresh: async (wait?: boolean) => { calls.push(wait ? 'refresh:wait' : 'refresh'); },
    refreshComponents: async () => { calls.push('components'); }
  } as unknown as DesktopControls;
  return { commands: createDesktopCommands(controls), controls, notices, errors, operations, profiles, calls };
}

test('commands ignore a second request while busy and switch to a created profile', async () => {
  let performed = false;
  const selected: string[] = [];
  const { commands, controls, notices, calls } = harness({
    perform: async () => { performed = true; return { value: undefined }; },
    selectProfile: async (profile) => { selected.push(profile); return { value: { profile, socketPath: `/tmp/${profile}.sock` } }; }
  });
  controls.externalBusyRef.current = true;
  await commands.perform('start', 'default');
  assert.equal(performed, false);

  controls.externalBusyRef.current = false;
  await commands.perform('create', 'dev', 'containerd');
  assert.deepEqual(selected, ['dev']);
  assert.equal(notices.at(-1)?.key, 'profileCreated');
  assert.equal(calls.at(-1), 'refresh');
  assert.equal(controls.busyRef.current, false);
});

test('deleting the selected profile returns to default, and a failed selection is not reported as a clean create', async () => {
  const { commands, notices, errors } = harness({
    perform: async () => ({ value: undefined }),
    selectProfile: async () => ({ error: { key: 'errorProfileMissing', parameters: {} } })
  });
  await commands.perform('delete', 'default');
  assert.equal(notices.at(-1)?.key, 'profileDeletedSelectFailed');
  assert.equal(errors.at(-1)?.key, 'errorProfileMissing');

  const created = harness({
    perform: async () => ({ value: undefined }),
    selectProfile: async () => { throw new Error('socket missing'); }
  });
  await created.commands.perform('create', 'dev', 'docker');
  assert.equal(created.notices.at(-1)?.key, 'profileCreatedSelectFailed');
  assert.equal(created.errors.at(-1)?.key, 'errorUnexpected');
});

test('installation failure refreshes components only, and a busy container action does not reach the bridge', async () => {
  let installed = false;
  let created = false;
  const { commands, controls, notices, calls } = harness({
    onColimaInstallProgress: () => () => undefined,
    installColima: async () => { installed = true; return { error: { key: 'errorInstallColima', parameters: { detail: 'download failed' } } }; },
    createContainer: async () => { created = true; return { value: { id: '1', started: true } }; }
  });
  await commands.installColima();
  assert.equal(installed, true);
  assert.equal(notices.at(-1), null);
  assert.deepEqual(calls, ['components']);

  controls.busyRef.current = true;
  const result = await commands.createContainer({
    image: { source: 'local', id: `sha256:${'a'.repeat(64)}` }, name: '', start: false, ports: [], environment: [], mounts: [], command: []
  }, () => undefined);
  assert.equal(created, false);
  assert.equal(result.error?.key, 'errorBusy');
});

test('profile switches, container actions, and guides stop at the first failure', async () => {
  const performed: string[] = [];
  const { commands, controls, errors, calls } = harness({
    selectProfile: async () => ({ error: { key: 'errorProfileMissing', parameters: {} } }),
    performContainer: async (_action, id) => {
      performed.push(id);
      return id === 'second' ? { error: { key: 'errorDockerAction', parameters: { detail: 'locked' } } } : { value: undefined };
    },
    containerImage: async () => ({ error: { key: 'errorDockerImage', parameters: { detail: 'missing' } } }),
    openColimaGuide: async () => { throw new Error('browser unavailable'); }
  });
  await commands.selectProfile('default');
  assert.deepEqual(calls, []);
  await commands.selectProfile('missing');
  assert.equal(errors.at(-1)?.key, 'errorProfileMissing');
  assert.equal(calls.at(-1), 'refresh');

  await commands.performContainers('stop', [
    { id: 'first', name: 'web' } as never,
    { id: 'second', name: 'db' } as never,
    { id: 'third', name: 'cache' } as never
  ]);
  assert.deepEqual(performed, ['first', 'second']);
  assert.equal(errors.at(-1)?.parameters.name, 'db');
  assert.equal(await commands.loadContainerImage('gone'), null);
  await commands.openColimaGuide('faq');
  assert.equal(errors.at(-1)?.key, 'errorOpenColimaGuide');
  controls.busyRef.current = true;
  assert.equal((await commands.runImage(`sha256:${'a'.repeat(64)}`, 'web')).error?.key, 'errorBusy');
});

test('image transfers subscribe to the matching progress channel', async () => {
  const channels: string[] = [];
  const pushed: string[] = [];
  const { commands } = harness({
    onImagePushProgress: (listener) => { channels.push('push'); listener({ status: 'pushing', layer: 'layer', current: 1, total: 2 }); return () => undefined; },
    onPublicHubPullProgress: () => { channels.push('public'); return () => undefined; },
    pushImage: async (target) => { pushed.push(target.id); return { value: undefined }; },
    pullPublicHubImage: async () => ({ value: undefined })
  });
  const result: ColimaResult<void> = await commands.pushImage({ id: `sha256:${'a'.repeat(64)}`, reference: 'demo:latest' });
  assert.equal(result.error, undefined);
  assert.deepEqual(channels, ['push']);
  assert.deepEqual(pushed, [`sha256:${'a'.repeat(64)}`]);
  await commands.pullPublicHubImage('library/demo', 'latest');
  assert.deepEqual(channels, ['push', 'public']);
});
