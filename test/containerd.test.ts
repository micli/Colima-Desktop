// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createContainerdService } from '../src/main/services/containerdService';
import { containerdLogSource } from '../src/main/services/containerdLogs';
import { createContainerdBuildService } from '../src/main/services/containerdBuildService';

test('reports malformed nerdctl JSON with the offending line', async () => {
  const service = createContainerdService(async (args) => args[0] === 'ps' ? '' : 'not json\n');
  await assert.rejects(service.listImages(), /Invalid nerdctl JSON on line 1/);
});

test('maps nerdctl images by target digest and refuses a mismatched tag before removal', async () => {
  const id = `sha256:${'a'.repeat(64)}`;
  const tag = 'docker.io/library/demo:v1';
  const row = { ID: id, Repository: 'demo', Tag: 'v1', CreatedAt: '2026-01-01 01:00:00 +0000 UTC', Size: '44.5MB' };
  const writes: string[][] = [];
  const service = createContainerdService(async (args) => {
    if (args[0] === 'images') return `${JSON.stringify(row)}\n${JSON.stringify({ ...row, Size: '51MB' })}\n`;
    if (args[0] === 'ps') return '';
    writes.push(args);
    return '';
  });
  assert.deepEqual(await service.listImages(), [{ id, reference: tag, created: 1767229200, size: 51_000_000, inUse: false }]);
  await assert.rejects(service.removeImage({ id, reference: 'docker.io/library/demo:v2' }), /Image or tag changed/);
  await service.tagImage(id, 'demo:v2');
  await service.removeImage({ id, reference: tag });
  assert.deepEqual(writes, [['tag', '--', tag, 'docker.io/library/demo:v2'], ['rmi', '--', tag]]);
});

test('resolves container images when nerdctl inspect reports a reference instead of a digest', async () => {
  const id = `sha256:${'a'.repeat(64)}`;
  const service = createContainerdService(async (args) => {
    if (args[0] === 'ps') return 'container1\n';
    if (args[0] === 'container') return JSON.stringify([{
      Id: 'container1', Name: 'worker', Image: 'demo:v1', State: { Status: 'running' }, Config: { Image: 'demo:v1' }
    }]);
    if (args[0] === 'images') return JSON.stringify({
      ID: id, Repository: 'demo', Tag: 'v1', CreatedAt: '2026-01-01 01:00:00 +0000 UTC', Size: '44.5MB'
    });
    assert.equal(args.at(-1), id);
    return JSON.stringify([{ Created: '2026-01-01T01:00:00Z', Os: 'linux', Architecture: 'arm64', Size: 44_500_000 }]);
  });
  assert.equal((await service.listImages())[0]?.inUse, true);
  assert.equal((await service.image('container1')).id, id);
});

test('reads containerd properties including read-only mounts and the actual process command', async () => {
  const service = createContainerdService(async (args) => {
    if (args[0] === 'update') return 'no compatible resource flags';
    assert.deepEqual(args, ['container', 'inspect', '--mode=dockercompat', '--', 'worker']);
    return JSON.stringify([{
      Image: 'docker.io/library/alpine:3.22',
      Path: 'sleep', Args: ['900'],
      Config: { Image: 'docker.io/library/alpine:3.22', Env: ['MODE=demo'] },
      HostConfig: { NetworkMode: 'bridge', PortBindings: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8080' }] } },
      NetworkSettings: { Networks: { bridge: { IPAddress: '10.4.0.2' } } },
      Mounts: [{ Type: 'bind', Source: '/data', Destination: '/fixture', RW: false }]
    }]);
  });
  const details = await service.containerProperties('worker');
  assert.equal(details.resources, null);
  assert.equal(details.image, 'docker.io/library/alpine:3.22');
  assert.deepEqual(details.command, ['sleep', '900']);
  assert.deepEqual(details.environment, ['MODE=demo']);
  assert.deepEqual(details.networks, [{ name: 'bridge', addresses: ['10.4.0.2'] }]);
  assert.deepEqual(details.ports, [{ port: '80/tcp', bindings: [{ hostIp: '127.0.0.1', hostPort: '8080' }] }]);
  assert.deepEqual(details.mounts, [{ type: 'bind', name: null, source: '/data', destination: '/fixture', readOnly: true }]);
  await assert.rejects(service.containerProperties('--help'), /Invalid containerd container ID/);
});

test('translates Nerdctl layer progress into measured bytes', async () => {
  const service = createContainerdService(async (args, _timeout, progress) => {
    assert.deepEqual(args, ['pull', '--', 'docker.io/library/alpine:test']);
    progress?.('└──layer-sha256:fea5b91 downloading |++++----| 1.5 MiB/4.0 MiB');
    progress?.('Completed pull from OCI Registry');
    return '';
  });
  const progress: unknown[] = [];
  await service.pullPublicHubImage('alpine', 'test', (sample) => progress.push(sample));
  assert.deepEqual(progress, [
    { layer: 'layer-sha256:fea5b91', status: 'downloading', current: 1572864, total: 4194304 },
    { status: 'Completed pull from OCI Registry' }
  ]);
});

test('filters Nerdctl history at nanosecond precision despite its whole-second bound', async () => {
  const args: string[][] = [];
  const source = containerdLogSource({
    async sshCommand(_profile, command) {
      args.push(command);
      return {
        file: process.execPath,
        args: ['-e', `process.stdout.write('2026-01-01T08:00:00.123456789+08:00 first\\n2026-01-01T00:00:00.123456790Z later\\n');`],
        env: process.env
      };
    },
    async ssh() { assert.fail('Completed streams do not need to stop a guest unit'); }
  }, 'work', 'worker');
  const chunks = await source({ follow: false, tail: 'all', until: '2026-01-01T00:00:00.123456789Z' }, new AbortController().signal);
  let output = '';
  for await (const chunk of chunks) output += chunk;
  assert.equal(output, '2026-01-01T00:00:00.123456789Z first\n');
  assert.ok(args[0]?.includes('--until=2026-01-01T00:00:01.000Z'));
});

test('checks concurrent containerd resource changes and verifies applied values', async () => {
  let cpu = 512;
  let memory = 64 * 1024 * 1024;
  const service = createContainerdService(async (args) => {
    if (args[0] === 'container') return JSON.stringify([{ HostConfig: { CpuShares: cpu, Memory: memory, MemorySwap: 0 } }]);
    if (args[1] === '--help') return '--cpu-shares --memory';
    assert.deepEqual(args, ['update', '--cpu-shares=1024', '--memory=33554432', '--', 'worker']);
    cpu = 1024;
    memory = 32 * 1024 * 1024;
    return '';
  });
  const baseline = { cpuShares: cpu, memoryBytes: memory, memorySwapBytes: 0 };
  const changes = { cpuShares: 1024, memoryBytes: 32 * 1024 * 1024 };
  await assert.rejects(service.updateContainerResources('worker', { ...baseline, cpuShares: 2 }, changes), /changed outside/);
  assert.deepEqual(await service.updateContainerResources('worker', baseline, changes), {
    status: 'verified', resources: { ...changes, memorySwapBytes: 0 }, unapplied: [], warnings: []
  });
});

test('refuses to build from a different guest Dockerfile and does not record an attempted build', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'colima-containerd-build-'));
  t.after(() => fs.rm(directory, { force: true, recursive: true }));
  const file = path.join(directory, 'Dockerfile');
  await fs.writeFile(file, 'FROM scratch\n');
  const builds = createContainerdBuildService(directory, {
    ssh: async () => `${'0'.repeat(64)}  ${file}`,
    sshCommand: async () => assert.fail('Build should not start for a different file')
  });
  await assert.rejects(builds.run('work', file, { builder: 'containerd', architecture: 'arm64', image: 'demo', tag: 'v1', buildArgs: [] },
    new AbortController().signal, () => {}), { key: 'errorContainerdBuildContext' });
  assert.deepEqual((await builds.list('work')).builds, []);
});

test('moves unreadable containerd build history aside and still records a new build', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'colima-containerd-history-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'Dockerfile');
  const contents = 'FROM scratch\n';
  await fs.writeFile(file, contents);
  await fs.writeFile(path.join(directory, 'work.json'), '{');
  const builds = createContainerdBuildService(directory, {
    async ssh(_profile, args) {
      if (args[0] === 'sha256sum') return `${createHash('sha256').update(contents).digest('hex')}  ${file}`;
      return '';
    },
    async sshCommand(_profile, args) {
      return { file: 'colima', args, env: {} };
    }
  }, async () => {});
  const broken = await builds.list('work');
  assert.deepEqual(broken.builds, []);
  assert.match(String(broken.historyError?.parameters.detail), /moved to/);
  const quarantined = (await fs.readdir(directory)).filter((name) => name.startsWith('work.json.corrupt-'));
  assert.equal(quarantined.length, 1);
  await builds.run('work', file, {
    builder: 'containerd', architecture: 'arm64', image: 'demo', tag: 'v1', buildArgs: []
  }, new AbortController().signal, () => {});
  assert.equal((await builds.list('work')).builds.length, 1);
  assert.equal(await fs.readFile(path.join(directory, quarantined[0] ?? ''), 'utf8'), '{');
});

test('canceling stops the exact guest build unit and does not record a failed build', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'colima-containerd-cancel-'));
  t.after(() => fs.rm(directory, { force: true, recursive: true }));
  const file = path.join(directory, 'Dockerfile');
  const contents = 'FROM scratch\n';
  await fs.writeFile(file, contents);
  const controller = new AbortController();
  let finish: () => void = () => assert.fail('Build has not started');
  let stopped: string[] = [];
  let launched: string[] = [];
  const builds = createContainerdBuildService(directory, {
    async ssh(profile, args) {
      assert.equal(profile, 'work');
      if (args[0] === 'sha256sum') return `${createHash('sha256').update(contents).digest('hex')}  ${file}`;
      stopped = args;
      finish();
      return '';
    },
    async sshCommand(_profile, args) {
      launched = args;
      return { file: 'colima', args, env: {} };
    }
  }, async (_args, _cwd, _signal, output) => new Promise<void>((resolve) => {
    finish = resolve;
    output('ready');
  }));
  await assert.rejects(builds.run('work', file, { builder: 'containerd', architecture: 'arm64', image: 'demo', tag: 'v1', buildArgs: [] },
    controller.signal, () => controller.abort()), { name: 'AbortError' });
  const unit = launched.find((arg) => arg.startsWith('--unit='))?.slice('--unit='.length);
  assert.ok(unit);
  assert.deepEqual(stopped, ['sudo', 'systemctl', 'stop', unit]);
  assert.deepEqual((await builds.list('work')).builds, []);
});
