// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { createContainerdVolumeService } from '../src/main/services/containerdVolumeService';

const anonymous = 'a'.repeat(64);

test('rejects malformed nerdctl volume inspection', async () => {
  const service = createContainerdVolumeService(async (args) => {
    if (args[0] === 'ps') return '';
    if (args[1] === 'ls') return 'data\n';
    return 'not json';
  });
  await assert.rejects(service.list(), /Invalid nerdctl volume JSON/);
});

test('lists containerd volumes and mounts in the default namespace without treating driver as a choice', async () => {
  const calls: string[][] = [];
  const service = createContainerdVolumeService(async (args) => {
    calls.push(args);
    if (args[0] === 'volume' && args[1] === 'ls') return `data\n${anonymous}\n`;
    if (args[0] === 'ps') return 'worker\n';
    if (args[0] === 'container') return JSON.stringify([{
      Id: 'worker', Name: '/worker', State: { Status: 'running' },
      Mounts: [
        { Type: 'volume', Name: 'data', Destination: '/var/lib/data', RW: true },
        { Type: 'bind', Source: '/host/shared', Destination: '/app', RW: false }
      ]
    }]);
    assert.deepEqual(args.slice(0, 4), ['volume', 'inspect', '--format', '{{json .}}']);
    return [
      { Name: 'data', Mountpoint: '/var/lib/nerdctl/default/volumes/default/data/_data', Labels: { 'com.docker.compose.project': 'shop' } },
      { Name: anonymous, Mountpoint: '/var/lib/nerdctl/default/volumes/default/anon/_data', Labels: {} }
    ].map((volume) => JSON.stringify(volume)).join('\n');
  });
  const snapshot = await service.list();
  assert.equal(snapshot.runtime, 'containerd');
  assert.equal(service.namespace, 'default');
  assert.equal(snapshot.volumes[0]?.driver, null);
  assert.equal(snapshot.volumes[0]?.created, null);
  assert.equal(snapshot.volumes[0]?.labels['com.docker.compose.project'], 'shop');
  assert.equal(snapshot.volumes[0]?.mountpoint, '/var/lib/nerdctl/default/volumes/default/data/_data');
  assert.deepEqual(snapshot.volumes[0]?.containers, [{
    containerId: 'worker', containerName: 'worker', state: 'running', destination: '/var/lib/data', readOnly: false
  }]);
  assert.equal(snapshot.volumes[1]?.anonymous, true);
  assert.deepEqual(snapshot.bindMounts, [{
    containerId: 'worker', containerName: 'worker', containerState: 'running',
    source: '/host/shared', destination: '/app', readOnly: true
  }]);
  assert.equal(calls.some((args) => args.includes('prune') || args.includes('--force') || args.includes('-f')), false);
});

test('reports containerd volume sizes only when nerdctl supports them, and treats an omitted size as zero', async () => {
  function service(sized: boolean) {
    return createContainerdVolumeService(async (args) => {
      if (args.includes('--help')) return sized ? '--size' : 'inspect a volume';
      if (args[1] === 'ls') return 'data\n';
      assert.ok(args.includes('--size'));
      return JSON.stringify([{ Name: 'data' }]);
    });
  }
  assert.deepEqual(await service(false).sizes(), { available: false, sizes: {} });
  const sized = await service(true).sizes();
  assert.equal(sized.available, true);
  assert.deepEqual({ ...sized.sizes }, { data: 0 });
});

test('creates and removes containerd volumes by confirmed name without force', async () => {
  const calls: string[][] = [];
  const service = createContainerdVolumeService(async (args) => {
    calls.push(args);
    return '';
  });
  await service.create('app-data');
  await service.remove('app-data');
  await assert.rejects(service.remove('../escape'), /Invalid volume name/);
  assert.deepEqual(calls, [
    ['volume', 'create', '--', 'app-data'],
    ['volume', 'rm', '--', 'app-data']
  ]);
});
