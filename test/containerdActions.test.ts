// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { ContainerStartError } from '../src/main/services/dockerService';
import { createContainerdService } from '../src/main/services/containerdService';

const digest = `sha256:${'a'.repeat(64)}`;

test('containerd actions stay behind the argument separator and a failed start keeps the new container id', async () => {
  const calls: string[][] = [];
  const service = createContainerdService(async (args) => {
    calls.push(args);
    if (args[0] === 'create') return 'web\n';
    if (args[0] === 'start') throw new Error('port in use');
    return '';
  });
  await service.perform('stop', 'web');
  await assert.rejects(service.perform('explode', 'web'), /Invalid container action/);
  await assert.rejects(service.createContainer({
    image: { source: 'local', id: digest }, name: 'web', start: true,
    ports: [], environment: [], mounts: [], command: []
  }), (error: unknown) => error instanceof ContainerStartError && error.id === 'web' && error.detail === 'port in use');
  assert.deepEqual(calls.map((args) => args.slice(0, 2)), [['stop', '--'], ['create', '--pull=never'], ['start', '--']]);
  assert.equal(calls.some((args) => args.includes('explode')), false);
});

test('authenticated containerd pulls retry the official registry without putting the secret on the command line', async () => {
  const authed: Array<{ args: string[]; password: string }> = [];
  const service = createContainerdService(async () => {
    throw new Error('public runner must not receive credentials');
  }, async (args, credentials) => {
    authed.push({ args, password: credentials.password });
    if (args.at(-1)?.startsWith('docker.io/')) throw new Error('mirror down');
    return '';
  });
  await service.pullHubImage('library/demo', 'latest', { username: 'me', password: 'secret' });
  assert.deepEqual(authed.map((call) => call.args.at(-1)), [
    'docker.io/library/demo:latest',
    'registry-1.docker.io/library/demo:latest'
  ]);
  assert.equal(authed.every((call) => call.password === 'secret' && !call.args.join(' ').includes('secret')), true);

  const failing = createContainerdService(async () => { throw new Error('official down'); });
  await assert.rejects(failing.pullPublicHubImage('library/demo', 'missing'), /official down/);
});

test('containerd image inspection rejects malformed tags and history timestamps', async () => {
  const service = createContainerdService(async (args) => {
    if (args[0] === 'image') return JSON.stringify([{ RepoTags: [1], Created: '2026-01-01T00:00:00Z', Os: 'linux', Architecture: 'arm64', Size: 4 }]);
    if (args[0] === 'history') return `${JSON.stringify({ CreatedAt: 'not-a-time', CreatedBy: 'RUN true', Size: '1B' })}\n`;
    return '';
  });
  await assert.rejects(service.inspectImage(digest), /repository tags/);
  await assert.rejects(service.imageHistory(digest), /timestamp/);
});
