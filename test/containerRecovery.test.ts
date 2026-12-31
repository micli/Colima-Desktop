// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkedConfiguration, configurationFromInspect, rejectStaticAddresses } from '../src/main/services/containerInspect';
import { restartWithConfiguration } from '../src/main/services/containerReconfigure';
import type { ContainerConfiguration } from '../src/types';

const imageId = `sha256:${'b'.repeat(64)}`;
const revision = `sha256:${'c'.repeat(64)}`;

function configuration(partial: Partial<ContainerConfiguration> = {}): ContainerConfiguration {
  return {
    image: 'demo:latest', imageId, revision, name: 'web', start: true,
    ports: [], environment: [], mounts: [], command: ['serve'], entrypoint: ['sh'],
    workingDirectory: '/work', networkMode: 'bridge', publishAllPorts: false, exposedPorts: [],
    ...partial
  };
}

function inspection(partial: Record<string, unknown> = {}) {
  return {
    Id: 'a'.repeat(64), Name: '/web', Image: imageId, State: { Status: 'running' },
    Config: { Image: 'demo:latest', Env: ['MODE=old'], Entrypoint: ['sh'], Cmd: ['serve'], WorkingDir: '/work', Labels: {} },
    HostConfig: { NetworkMode: 'bridge', PublishAllPorts: false, AutoRemove: false, PortBindings: {} },
    NetworkSettings: { Networks: { bridge: {} } },
    Mounts: [],
    ...partial
  };
}

test('reconfiguration restores the previous container when replacement fails', async () => {
  const current = configuration();
  const steps: string[] = [];
  const operations: Parameters<typeof restartWithConfiguration>[3] = {
    stop: async () => { steps.push('stop'); },
    rename: async (_id: string, name: string) => { steps.push(`rename:${name}`); },
    create: async () => { steps.push('create'); throw new Error('create failed'); },
    start: async (id: string) => { steps.push(`start:${id}`); },
    remove: async (id: string) => { steps.push(`remove:${id}`); }
  };
  await assert.rejects(restartWithConfiguration('old', current, configuration(), operations), /create failed/);
  assert.deepEqual(steps[0], 'stop');
  assert.match(steps[1] ?? '', /^rename:cd-reconfigure-/);
  assert.deepEqual(steps.slice(2), ['create', 'rename:web', 'start:old']);

  steps.length = 0;
  operations.create = async () => { steps.push('create'); return 'new'; };
  operations.start = async (id: string) => { steps.push(`start:${id}`); throw new Error('start failed'); };
  await assert.rejects(restartWithConfiguration('old', current, configuration(), operations), /start failed/);
  assert.deepEqual(steps.slice(2), ['create', 'start:new', 'remove:new', 'rename:web', 'start:old']);
});

test('reconfiguration reports recovery failures and does not roll back a started replacement', async () => {
  const current = configuration({ start: false });
  const steps: string[] = [];
  await assert.rejects(restartWithConfiguration('old', current, configuration({ start: true }), {
    stop: async () => { throw new Error('should not stop'); },
    rename: async (_id, name) => {
      steps.push(`rename:${name}`);
      if (name === 'web') throw new Error('rename back failed');
    },
    create: async () => { throw new Error('create failed'); },
    start: async () => undefined,
    remove: async () => undefined
  }), /create failed\. Recovery errors: rename back failed/);
  assert.equal(steps[0]?.startsWith('rename:cd-reconfigure-'), true);

  await assert.rejects(restartWithConfiguration('old', configuration(), configuration(), {
    stop: async () => undefined,
    rename: async () => undefined,
    create: async () => 'new',
    start: async () => undefined,
    remove: async () => { throw new Error('cleanup failed'); }
  }), /^Error: cleanup failed$/);
});

test('startup configuration rejects managed, auto-remove, and statically addressed containers', () => {
  assert.throws(() => configurationFromInspect(inspection({
    Config: { ...inspection().Config, Labels: { 'com.docker.compose.project': 'shop' } }
  })), /Compose or Kubernetes/);
  assert.throws(() => configurationFromInspect(inspection({
    HostConfig: { ...inspection().HostConfig, AutoRemove: true }
  })), /Auto-remove/);
  assert.throws(() => configurationFromInspect(inspection({
    HostConfig: { ...inspection().HostConfig, PortBindings: { '80/tcp': [{ HostIp: 'nope', HostPort: '8080' }] } }
  })), /host IP/);
  assert.throws(() => rejectStaticAddresses({ Networks: { bridge: { IPAMConfig: { IPv4Address: '172.17.0.2' } } } }), /static network addresses/);
  assert.doesNotThrow(() => rejectStaticAddresses({ Networks: { bridge: { IPAMConfig: { IPv4Address: '' } } } }));

  const current = configurationFromInspect(inspection());
  assert.throws(() => checkedConfiguration({ ...current, revision: `sha256:${'d'.repeat(64)}` }, current), /reload before saving/);
  assert.throws(() => checkedConfiguration({ ...current, imageId: `sha256:${'e'.repeat(64)}` }, current), /Changing the container image/);
});
