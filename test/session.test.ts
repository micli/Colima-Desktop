// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ColimaError, createColima } from '../src/main/services/colimaService';
import { createColimaInstaller } from '../src/main/services/colimaInstaller';
import { DesktopSession } from '../src/main/session';
import type { SessionHost } from '../src/main/session';
import type { ColimaSnapshot } from '../src/types';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-session-'));
const previousHome = process.env.COLIMA_HOME;
process.env.COLIMA_HOME = home;
test.after(() => {
  if (previousHome === undefined) delete process.env.COLIMA_HOME;
  else process.env.COLIMA_HOME = previousHome;
  fs.rmSync(home, { recursive: true, force: true });
});

function host(): SessionHost & { events: string[] } {
  const events: string[] = [];
  return {
    events,
    locale: () => 'en-US',
    broadcastOperation: () => events.push('operation'),
    broadcastChanged: () => events.push('changed'),
    updateTray: () => events.push('tray'),
    invalidateTray: () => events.push('invalidate'),
    reloadTray: () => events.push('reload'),
    reportMirrorFailure: (detail) => events.push(`mirror:${detail}`)
  };
}

function client(snapshot: ColimaSnapshot = { instances: [], version: 'test' }) {
  const performed: Array<{ action: unknown; profile: unknown }> = [];
  const nerdctl: Array<{ profile: string; args: string[] }> = [];
  const colima = {
    snapshot: async () => snapshot,
    perform: async (action: unknown, profile: unknown) => {
      performed.push({ action, profile });
    },
    nerdctl: async (profile: string, args: string[]) => {
      nerdctl.push({ profile, args });
      return '';
    },
    nerdctlAuthenticated: async () => '',
    component: async () => ({ status: 'installed', version: '1' }),
    supportsRegistryMirrors: async () => false
  };
  return { colima, performed, nerdctl };
}

function sessionFor(snapshot?: ColimaSnapshot, deleted: string[] = []) {
  const fake = client(snapshot);
  const ui = host();
  const session = new DesktopSession(
    fake.colima as unknown as ReturnType<typeof createColima>,
    { prepareInstance: async () => undefined } as unknown as ReturnType<typeof createColimaInstaller>,
    ui,
    async (profile) => { deleted.push(profile); }
  );
  return { session, ...fake, ui, deleted };
}

test('a Docker bridge replaces the socket only when the session supplies one', async () => {
  const { session } = sessionFor();
  const local = await session.selectProfile('default');
  assert.match(local.socketPath, /[\\/]default[\\/]docker\.sock$/);
  let closed = 0;
  const fake = client({ instances: [{ name: 'dev', status: 'Running', runtime: 'docker' }], version: 'test' });
  const bridged = new DesktopSession(
    fake.colima as unknown as ReturnType<typeof createColima>,
    { prepareInstance: async () => undefined } as unknown as ReturnType<typeof createColimaInstaller>,
    host(),
    async () => undefined,
    {
      connect: async (profile) => ({
        socketPath: profile === 'default' ? 'tcp://127.0.0.1:2001' : 'tcp://127.0.0.1:2002',
        close: async () => { closed += 1; }
      })
    }
  );
  assert.equal((await bridged.selectProfile('default')).socketPath, 'tcp://127.0.0.1:2001');
  assert.equal((await bridged.selectProfile('dev')).socketPath, 'tcp://127.0.0.1:2002');
  assert.equal(closed, 1);
  await bridged.release();
  assert.equal(closed, 2);
});

test('the runtime port follows the selected profile and pins an in-flight containerd call', async () => {
  const { session, colima, nerdctl } = sessionFor();
  assert.throws(() => session.resources(), (error: unknown) =>
    error instanceof ColimaError && error.key === 'errorRuntimeUnsupported');

  session.observeSnapshot('default', {
    instances: [{ name: 'default', status: 'Running', runtime: 'containerd' }], version: 'test'
  });
  let started!: (profile: string) => void;
  const seen = new Promise<string>((resolve) => { started = resolve; });
  let finish: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { finish = () => resolve(); });
  colima.nerdctl = async (profile: string, args: string[]) => {
    nerdctl.push({ profile, args });
    started(profile);
    await gate;
    return '';
  };
  const pending = session.resources().listContainers();
  assert.equal(await seen, 'default');
  session.profile = 'other';
  finish();
  assert.deepEqual(await pending, []);
  assert.equal(nerdctl[0]?.profile, 'default');
  assert.equal(nerdctl[0]?.args[0], 'ps');

  session.profile = 'default';
  const selected = await session.selectProfile('default');
  assert.equal(selected.profile, 'default');
  assert.throws(() => session.requireDocker(), (error: unknown) =>
    error instanceof ColimaError && error.key === 'errorRuntimeUnsupported');
});

test('delete records history cleanup and an Incus start never reaches Colima', async () => {
  const deleted: string[] = [];
  const running = sessionFor({
    instances: [
      { name: 'default', status: 'Stopped', runtime: 'docker' },
      { name: 'guest', status: 'Stopped', runtime: 'incus' }
    ], version: 'test'
  }, deleted);
  await running.session.perform('delete', 'default');
  assert.deepEqual(running.performed, [{ action: 'delete', profile: 'default' }]);
  assert.deepEqual(deleted, ['default']);
  assert.equal(running.session.actionInProgress, false);
  assert.equal(running.ui.events.includes('reload'), true);
  assert.equal(running.ui.events.includes('changed'), true);

  await assert.rejects(running.session.perform('start', 'guest'), (error: unknown) =>
    error instanceof ColimaError && error.key === 'errorRuntimeUnsupported');
  assert.equal(running.performed.length, 1);
});

test('volume catalogs follow the runtime, and a mirror failure is reported once per detail', async () => {
  const { session, colima, nerdctl, ui } = sessionFor();
  session.observeSnapshot('default', {
    instances: [{ name: 'default', status: 'Running', runtime: 'containerd' }], version: 'test'
  });
  colima.nerdctl = async (profile: string, args: string[]) => {
    nerdctl.push({ profile, args });
    if (args[0] === 'volume' && args[1] === 'ls') return '';
    if (args[0] === 'ps') return '';
    return '[]';
  };
  const catalog = await session.volumeCatalog().list();
  assert.equal(catalog.runtime, 'containerd');
  assert.equal('clone' in catalog, false);
  assert.equal(nerdctl[0]?.profile, 'default');
  session.runtime = 'docker';
  assert.equal(session.volumeCatalog(), session.dockerVolumes);

  const mirrorSession = sessionFor();
  mirrorSession.session.initializeProfileMirrors = () => Promise.reject(new Error('disk full'));
  await mirrorSession.session.initializeListedMirrors(['default']);
  await mirrorSession.session.initializeListedMirrors(['default']);
  assert.deepEqual(mirrorSession.ui.events.filter((event) => event.startsWith('mirror:')), ['mirror:default: disk full']);
});

test('a profile operation holds the exclusive gate until it finishes', async () => {
  let finish: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { finish = () => resolve(); });
  const { session, colima } = sessionFor({
    instances: [{ name: 'default', status: 'Stopped', runtime: 'docker' }], version: 'test'
  });
  colima.perform = async () => { await gate; };
  const first = session.perform('stop', 'default');
  await assert.rejects(session.perform('start', 'default'), (error: unknown) =>
    error instanceof ColimaError && error.key === 'errorBusy');
  finish();
  await first;
  assert.equal(session.actionInProgress, false);
});
