// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDockerService } from '../src/main/services/dockerService';

test('pulls an authenticated Hub tag through the Docker socket and reports failures', async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-hub-pull-'));
  const socketPath = path.join(directory, 'docker.sock');
  const requests: { url: URL; auth: unknown }[] = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://localhost');
    requests.push({ url, auth: JSON.parse(Buffer.from(String(request.headers['x-registry-auth']), 'base64url').toString()) });
    response.setHeader('Content-Type', 'application/json');
    response.end(url.searchParams.get('tag') === 'bad'
      ? '{"errorDetail":{"message":"access denied"}}\n'
      : '{"status":"Downloading","id":"layer","progressDetail":{"current":25,"total":100}}\n{"status":"Downloaded"}\n');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
    fs.rmdirSync(directory);
  });
  const docker = createDockerService(socketPath);
  const credentials = { username: 'alice', password: 'fixture-token', serveraddress: 'https://index.docker.io/v1/' };
  const progress: string[] = [];
  await docker.pullHubImage('alice/private-app', 'v1', credentials, (item) => progress.push(item.status));
  assert.deepEqual(progress, ['Downloading', 'Downloaded']);
  assert.equal(requests[0]?.url.searchParams.get('fromImage'), 'docker.io/alice/private-app');
  assert.equal(requests[0]?.url.searchParams.get('tag'), 'v1');
  assert.equal(requests[0]?.url.searchParams.has('authconfig'), false);
  assert.deepEqual(requests[0]?.auth, credentials);
  await assert.rejects(docker.pullHubImage('alice/private-app', 'bad', credentials, () => {}), /access denied/);
  await assert.rejects(docker.pullHubImage('alice/private-app', '../bad', credentials, () => {}), /Invalid Docker Hub image/);
  assert.equal(requests.length, 3);
});

test('retries a public Hub pull on the official registry when a mirror returns a multiline error', async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-mirror-pull-'));
  const socketPath = path.join(directory, 'docker.sock');
  const requests: string[] = [];
  const mirrorError = '{"status":"Pulling from library/busybox","id":"1.36.1"}\n' +
    '{"errorDetail":{"message":"error from registry: mirror busy.\\n\\nUse another registry."},"error":"error from registry: mirror busy.\\n\\nUse another registry."}';
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://localhost');
    const image = url.searchParams.get('fromImage') ?? '';
    requests.push(image);
    response.setHeader('Content-Type', 'application/json');
    response.end(image.startsWith('registry-1.docker.io/')
      ? '{"status":"Status: Downloaded newer image"}\n'
      : mirrorError);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const docker = createDockerService(socketPath);
  const progress: string[] = [];
  await docker.pullPublicHubImage('busybox', '1.36.1', (detail) => progress.push(detail.status));
  assert.deepEqual(requests, ['docker.io/busybox', 'registry-1.docker.io/library/busybox']);
  assert.deepEqual(progress, ['Pulling from library/busybox', 'Status: Downloaded newer image']);
});

test('adds a tag by image ID without moving another image’s tag and validates the push source', async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-image-actions-'));
  const socketPath = path.join(directory, 'docker.sock');
  const source = `sha256:${'a'.repeat(64)}`;
  const other = `sha256:${'b'.repeat(64)}`;
  const refs = new Map([['docker.io/alice/app:v1', other]]);
  const changes: string[] = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://localhost');
    const target = decodeURIComponent(url.pathname).slice('/images/'.length);
    response.setHeader('Content-Type', 'application/json');
    if (request.method === 'GET' && target.endsWith('/json')) {
      const id = refs.get(target.slice(0, -'/json'.length));
      if (id) response.end(JSON.stringify({ Id: id }));
      else response.writeHead(404).end(JSON.stringify({ message: 'not found' }));
    } else if (request.method === 'POST' && target === `${source}/tag`) {
      const ref = `${url.searchParams.get('repo')}:${url.searchParams.get('tag')}`;
      changes.push(ref);
      refs.set(`docker.io/${ref}`, source);
      response.writeHead(201).end();
    } else if (request.method === 'POST' && target === 'docker.io/alice/app/push') {
      changes.push(`push:${url.searchParams.get('tag')}`);
      response.end('{"status":"Pushing","id":"layer"}\n{"errorDetail":{"message":"denied by registry"}}\n');
    } else {
      response.writeHead(404).end(JSON.stringify({ message: 'unexpected request' }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const docker = createDockerService(socketPath);
  const auth = { username: 'alice', password: 'fixture-token' };
  await assert.rejects(docker.tagImage(source, 'https://registry.example.com/alice/app:v2'), { key: 'invalidImageReference' });
  await assert.rejects(docker.tagImage(source, 'index.docker.io/alice/app:v1'), { key: 'imageTagConflict' });
  await assert.rejects(docker.pushImage({ id: source, reference: null }, auth, () => {}), { key: 'invalidImageReference' });
  await assert.rejects(docker.pushImage({ id: source, reference: 'alice/app:v1' }, auth, () => {}), { key: 'imagePushSourceChanged' });
  assert.deepEqual(changes, []);
  await docker.tagImage(source, 'alice/app');
  await docker.tagImage(source, 'alice/app:latest');
  assert.equal(refs.get('docker.io/alice/app:v1'), other);
  const progress: string[] = [];
  await assert.rejects(docker.pushImage({ id: source, reference: 'alice/app:latest' }, auth,
    (item) => progress.push(item.status)), /denied by registry/);
  assert.deepEqual(changes, ['alice/app:latest', 'push:latest']);
  assert.deepEqual(progress, ['Pushing']);
});

test('lists containers, samples resources, and performs validated Docker actions', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-docker-test-'));
  const socketPath = path.join(directory, 'docker.sock');
  const requests: { method: string | undefined; url: URL }[] = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://localhost');
    requests.push({ method: request.method, url });
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname.endsWith('/containers/json')) {
      const containers = [
        {
          Id: '12345678901234567890', Names: ['/web'], Image: 'nginx:latest',
          State: 'running', Status: 'Up 2 minutes',
          Labels: { 'io.kubernetes.pod.namespace': 'team-a', 'com.docker.compose.project': 'site' },
          Ports: [{ IP: '127.0.0.1', PublicPort: 8080, PrivatePort: 80, Type: 'tcp' }]
        },
        {
          Id: 'abcdef1234567890', Names: [], Image: 'alpine:latest',
          State: 'exited', Status: 'Exited (0)', Labels: {},
          Ports: [{ PrivatePort: 53, Type: 'udp' }]
        },
        {
          Id: 'abcdef1234567891', Names: ['/paused'], Image: 'alpine:latest',
          State: 'paused', Status: 'Paused', Labels: {}, Ports: []
        }
      ];
      response.end(JSON.stringify(url.searchParams.get('all') === 'true' ? containers : [containers[0], containers[2]]));
    } else if (url.pathname.includes('/images/') && url.pathname.endsWith('/json')) {
      response.end(JSON.stringify({ Id: 'sha256:image', RepoTags: ['nginx:latest'], Created: '2026-01-01T00:00:00Z', Os: 'linux', Architecture: 'arm64', Size: 512 }));
    } else if (url.pathname.endsWith('/json')) {
      response.end(JSON.stringify({ Image: 'sha256:image', State: { StartedAt: url.pathname.includes('12345678901234567890') ? '2026-01-01T00:00:00Z' : '0001-01-01T00:00:00Z' } }));
    } else if (url.pathname.endsWith('/info')) {
      response.end(JSON.stringify({ NCPU: 2, MemTotal: 1024 }));
    } else if (url.pathname.endsWith('/stats')) {
      response.end(JSON.stringify({
        cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 2000, online_cpus: 2 },
        precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
        memory_stats: { usage: 200, stats: { inactive_file: 50 } }
      }));
    } else if (url.pathname.endsWith('/restart')) {
      response.writeHead(500);
      response.end(JSON.stringify({ message: 'restart failed' }));
    } else {
      response.writeHead(204);
      response.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
    fs.rmdirSync(directory);
  });

  const docker = createDockerService(socketPath);
  const containers = await docker.listContainers();
  assert.equal(requests[0]?.url.searchParams.get('all'), 'true');
  assert.deepEqual(containers, [
    {
      id: '12345678901234567890', name: 'web', image: 'nginx:latest', imageId: '', imageAliases: [],
      state: 'running', status: 'Up 2 minutes', namespace: 'team-a', project: 'site', startedAt: '2026-01-01T00:00:00Z',
      ports: [{ ip: '127.0.0.1', publicPort: 8080, privatePort: 80, protocol: 'tcp' }]
    },
    {
      id: 'abcdef1234567890', name: 'abcdef123456', image: 'alpine:latest', imageId: '', imageAliases: [],
      state: 'exited', status: 'Exited (0)', namespace: null, project: null, startedAt: null,
      ports: [{ ip: undefined, publicPort: undefined, privatePort: 53, protocol: 'udp' }]
    },
    {
      id: 'abcdef1234567891', name: 'paused', image: 'alpine:latest', imageId: '', imageAliases: [],
      state: 'paused', status: 'Paused', namespace: null, project: null, startedAt: null, ports: []
    }
  ]);
  assert.deepEqual(await docker.metrics(), {
    cpus: 2, memoryTotal: 1024,
    containers: { '12345678901234567890': { cpu: 20, memory: 150 }, 'abcdef1234567891': { cpu: 0, memory: null } }
  });
  assert.equal(requests.find((request) => request.url.pathname.endsWith('/stats'))?.url.searchParams.get('stream'), 'false');
  assert.deepEqual(await docker.image(containers[0]?.id), {
    id: 'sha256:image', tags: ['nginx:latest'], created: '2026-01-01T00:00:00Z', os: 'linux', architecture: 'arm64', size: 512
  });

  for (const action of ['start', 'stop', 'pause', 'unpause'] as const) {
    await docker.perform(action, containers[0]?.id);
    assert.ok(requests.some((request) => request.method === 'POST' && request.url.pathname.endsWith(`/${action}`)));
  }
  await docker.perform('remove', containers[0]?.id);
  const remove = requests.find((request) => request.method === 'DELETE');
  assert.equal(remove?.url.searchParams.get('force'), 'true');
  await assert.rejects(docker.perform('restart', containers[0]?.id), /restart failed/);
  await assert.rejects(docker.perform('start', '../containers/json'), /Invalid container ID/);
  await assert.rejects(docker.perform('invalid', containers[0]?.id), /Invalid container action/);
  await assert.rejects(createDockerService(path.join(directory, 'missing.sock')).listContainers(), /ENOENT/);
});

test('inspects container properties and verifies in-place resource updates', async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-properties-'));
  const socketPath = path.join(directory, 'docker.sock');
  const id = 'a'.repeat(64);
  const image = `sha256:${'b'.repeat(64)}`;
  const updates: Record<string, unknown>[] = [];
  let cpuShares = 0;
  let memoryBytes = 0;
  let memorySwapBytes = 0;
  let mode: 'ok' | 'ignore-zero' | 'update-error' | 'unverified' = 'ok';
  let failInspect = false;
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => {
      const url = new URL(request.url ?? '', 'http://localhost');
      response.setHeader('Content-Type', 'application/json');
      if (url.pathname === `/containers/${id}/json`) {
        if (failInspect) {
          failInspect = false;
          response.writeHead(500);
          response.end(JSON.stringify({ message: 'inspect unavailable' }));
        } else {
          response.end(JSON.stringify({
            Image: image,
            Config: { Image: 'nginx:1.25', Env: ['GREETING=hello=world', 'EMPTY='], Entrypoint: ['/entrypoint'], Cmd: ['serve', 'two words'], WorkingDir: '/work', ExposedPorts: { '80/tcp': {}, '53/udp': {} } },
            HostConfig: { CpuShares: cpuShares, Memory: memoryBytes, MemorySwap: memorySwapBytes, NetworkMode: 'bridge', PublishAllPorts: true, PortBindings: {
              '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8080' }], '53/udp': [{ HostIp: '::1', HostPort: '' }]
            } },
            NetworkSettings: { Ports: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8080' }], '53/udp': null },
              Networks: { bridge: { IPAddress: '172.17.0.2', GlobalIPv6Address: '2001:db8::2' } } },
            Mounts: [{ Type: 'volume', Name: 'data', Source: '/var/lib/docker/volumes/data/_data', Destination: '/data', RW: false }]
          }));
        }
      } else if (url.pathname === `/containers/${id}/update`) {
        updates.push(JSON.parse(body) as Record<string, unknown>);
        if (mode === 'update-error') {
          response.writeHead(500);
          response.end(JSON.stringify({ message: 'update refused' }));
          return;
        }
        const change = updates.at(-1);
        if (typeof change?.CpuShares === 'number' && !(mode === 'ignore-zero' && change.CpuShares === 0)) cpuShares = change.CpuShares;
        if (typeof change?.Memory === 'number' && !(mode === 'ignore-zero' && change.Memory === 0)) {
          memoryBytes = change.Memory;
          if (memorySwapBytes === 0 && memoryBytes > 0) memorySwapBytes = memoryBytes * 2;
        }
        if (mode === 'unverified') failInspect = true;
        response.end(JSON.stringify({ Warnings: ['fixture warning'] }));
      } else {
        response.writeHead(404);
        response.end(JSON.stringify({ message: 'not found' }));
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
    fs.rmdirSync(directory);
  });

  const docker = createDockerService(socketPath);
  assert.deepEqual(await docker.containerProperties(id), {
    image: 'nginx:1.25', imageId: image, networkMode: 'bridge', publishAllPorts: true,
    networks: [{ name: 'bridge', addresses: ['172.17.0.2', '2001:db8::2'] }],
    ports: [
      { port: '80/tcp', bindings: [{ hostIp: '127.0.0.1', hostPort: '8080' }] },
      { port: '53/udp', bindings: [{ hostIp: '::1', hostPort: '' }] }
    ],
    mounts: [{ type: 'volume', name: 'data', source: '/var/lib/docker/volumes/data/_data', destination: '/data', readOnly: true }],
    environment: ['GREETING=hello=world', 'EMPTY='], entrypoint: ['/entrypoint'],
    command: ['serve', 'two words'], workingDirectory: '/work', resources: { cpuShares: 0, memoryBytes: 0, memorySwapBytes: 0 }
  });
  assert.deepEqual(await docker.updateContainerResources(id, { cpuShares: 0, memoryBytes: 0, memorySwapBytes: 0 }, { cpuShares: 512, memoryBytes: 67108864 }), {
    status: 'verified', resources: { cpuShares: 512, memoryBytes: 67108864, memorySwapBytes: 134217728 }, unapplied: [], warnings: ['fixture warning']
  });
  assert.deepEqual(updates[0], { CpuShares: 512, Memory: 67108864 });
  const expected = { cpuShares: 512, memoryBytes: 67108864, memorySwapBytes: 134217728 };
  await assert.rejects(docker.updateContainerResources(id, { cpuShares: 0, memoryBytes: 0, memorySwapBytes: 0 }, { cpuShares: 1024 }), /changed outside/);
  await assert.rejects(docker.updateContainerResources(id, { ...expected, memorySwapBytes: 0 }, { memoryBytes: 134217728 }), /changed outside/);
  await assert.rejects(docker.updateContainerResources(id, expected, { cpuShares: 1 }), /Invalid CPU shares/);
  await assert.rejects(docker.updateContainerResources(id, expected, { memoryBytes: -1 }), /Invalid memory limit/);
  await assert.rejects(docker.updateContainerResources(id, expected, { image: 'other' }), /Invalid container resource changes/);
  assert.equal(updates.length, 1);
  mode = 'ignore-zero';
  assert.deepEqual(await docker.updateContainerResources(id, expected, { memoryBytes: 0 }), {
    status: 'verified', resources: expected, unapplied: ['memoryBytes'], warnings: ['fixture warning']
  });
  mode = 'unverified';
  const unverified = await docker.updateContainerResources(id, expected, { cpuShares: 1024 });
  assert.equal(unverified.status, 'unverified');
  if (unverified.status === 'unverified') assert.match(unverified.detail, /inspect unavailable/);
  mode = 'update-error';
  const failed = await docker.updateContainerResources(id, { ...expected, cpuShares: 1024 }, { cpuShares: 2048 });
  assert.equal(failed.status, 'unverified');
  if (failed.status === 'unverified') assert.match(failed.detail, /update refused/);
  await assert.rejects(docker.containerProperties('../bad'), /Invalid container ID/);
});

test('bounds concurrent Docker inspections while preserving container order', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-docker-test-'));
  const socketPath = path.join(directory, 'docker.sock');
  const containers = Array.from({ length: 20 }, (_, index) => ({
    Id: index.toString(16).padStart(64, '0'), Names: [`/container-${index}`], Image: 'alpine',
    State: 'exited', Status: 'Exited', Labels: {}, Ports: []
  }));
  let active = 0;
  let peak = 0;
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url?.includes('/containers/json')) {
      response.end(JSON.stringify(containers));
      return;
    }
    active++;
    peak = Math.max(peak, active);
    setTimeout(() => {
      active--;
      response.end(JSON.stringify({ State: { StartedAt: '0001-01-01T00:00:00Z' } }));
    }, 10);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
    fs.rmdirSync(directory);
  });

  const result = await createDockerService(socketPath).listContainers();
  assert.deepEqual(result.map((container) => container.id), containers.map((container) => container.Id));
  assert.equal(peak, 8);
});

test('resolves image IDs to available tags and never substitutes a digest for an untagged image', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-image-names-'));
  const socketPath = path.join(directory, 'docker.sock');
  const tagged = `sha256:${'a'.repeat(64)}`;
  const untagged = `sha256:${'b'.repeat(64)}`;
  const inputs = [
    { Image: tagged, ImageID: tagged },
    { Image: `team/app@${tagged}`, ImageID: tagged },
    { Image: 'redis', ImageID: tagged },
    { Image: 'localhost:5000/app', ImageID: tagged },
    { Image: untagged, ImageID: untagged },
    { Image: `other/app@${untagged}`, ImageID: untagged },
    { Image: '<none>:<none>', ImageID: tagged },
    { Image: '<none>', ImageID: untagged }
  ];
  let imageListRequests = 0;
  let failImageList = false;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://localhost');
    response.setHeader('Content-Type', 'application/json');
    if (url.pathname.endsWith('/containers/json')) {
      response.end(JSON.stringify(inputs.map((item, index) => ({
        ...item, Id: index.toString(16).padStart(64, '0'), Names: [`/test-${index}`], State: 'exited', Status: 'Exited', Labels: {}, Ports: []
      }))));
    } else if (url.pathname.endsWith('/images/json')) {
      imageListRequests++;
      assert.equal(url.searchParams.get('all'), 'true');
      if (failImageList) {
        response.writeHead(500);
        response.end(JSON.stringify({ message: 'image list unavailable' }));
        return;
      }
      response.end(JSON.stringify([
        { Id: tagged, RepoTags: ['team/app:latest', 'team/app:1.0', 'other/app:2'] },
        { Id: untagged, RepoTags: ['<none>:<none>'] }
      ]));
    } else {
      response.end(JSON.stringify({ State: { StartedAt: '0001-01-01T00:00:00Z' } }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
    fs.rmdirSync(directory);
  });

  const result = await createDockerService(socketPath).listContainers();
  assert.deepEqual(result.map((container) => container.image), [
    'other/app:2', 'team/app:1.0', 'redis:latest', 'localhost:5000/app:latest', null, 'other/app', 'other/app:2', null
  ]);
  assert.deepEqual(result[0]?.imageAliases, ['other/app:2', 'team/app:1.0', 'team/app:latest']);
  assert.deepEqual(result[4]?.imageAliases, []);
  assert.equal(result[0]?.imageId, tagged);
  assert.equal(imageListRequests, 1);
  failImageList = true;
  await assert.rejects(createDockerService(socketPath).listContainers(), /image list unavailable/);
});

test('lists image tags and usage, starts containers, and removes only the requested image tag', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-image-test-'));
  const socketPath = path.join(directory, 'docker.sock');
  const first = `sha256:${'a'.repeat(64)}`;
  const second = `sha256:${'b'.repeat(64)}`;
  const containerId = 'c'.repeat(64);
  const requests: { method: string | undefined; url: URL; body: string }[] = [];
  let failStart = false;
  let history: unknown = [
    { Created: 1700000000, CreatedBy: 'RUN echo hello\nand more', Size: 1024 },
    { Created: 0, CreatedBy: '', Size: 0 }
  ];
  let failHistory = false;
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => {
      const url = new URL(request.url ?? '', 'http://localhost');
      requests.push({ method: request.method, url, body });
      response.setHeader('Content-Type', 'application/json');
      if (url.pathname.endsWith('/images/json')) {
        response.end(JSON.stringify([
          { Id: first, RepoTags: ['localhost:5000/team/app:latest', 'localhost:5000/team/app:v1'], Created: 100, Size: 200 },
          { Id: second, RepoTags: ['<none>:<none>'], Created: 50, Size: 25 }
        ]));
      } else if (url.pathname.endsWith('/containers/json')) {
        response.end(JSON.stringify([{ ImageID: first, State: 'exited' }]));
      } else if (url.pathname.endsWith('/containers/create')) {
        response.writeHead(201);
        response.end(JSON.stringify({ Id: containerId }));
      } else if (url.pathname.endsWith(`/containers/${containerId}/start`)) {
        response.writeHead(failStart ? 500 : 204);
        response.end(failStart ? JSON.stringify({ message: 'start failed' }) : undefined);
      } else if (request.method === 'DELETE') {
        response.end(JSON.stringify([{ Untagged: 'localhost:5000/team/app:v1' }]));
      } else if (url.pathname.endsWith('/history')) {
        response.writeHead(failHistory ? 500 : 200);
        response.end(JSON.stringify(failHistory ? { message: 'history unavailable' } : history));
      } else if (url.pathname.includes('/images/') && url.pathname.endsWith('/json')) {
        response.end(JSON.stringify({ Id: first, RepoTags: ['localhost:5000/team/app:latest'], Created: '2026-01-01', Os: 'linux', Architecture: 'arm64', Size: 200 }));
      } else {
        response.writeHead(404);
        response.end(JSON.stringify({ message: 'not found' }));
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
    fs.rmdirSync(directory);
  });

  const docker = createDockerService(socketPath);
  assert.deepEqual(await docker.listImages(), [
    { id: first, reference: 'localhost:5000/team/app:latest', created: 100, size: 200, inUse: true },
    { id: first, reference: 'localhost:5000/team/app:v1', created: 100, size: 200, inUse: true },
    { id: second, reference: null, created: 50, size: 25, inUse: false }
  ]);
  assert.equal((await docker.inspectImage(first)).architecture, 'arm64');
  assert.deepEqual(await docker.imageHistory(first), [
    { created: 1700000000, createdBy: 'RUN echo hello\nand more', size: 1024 },
    { created: 0, createdBy: '', size: 0 }
  ]);
  assert.ok(requests.some((request) => decodeURIComponent(request.url.pathname) === `/images/${first}/history`));
  history = [];
  assert.deepEqual(await docker.imageHistory(first), []);
  history = [{ Created: 1, CreatedBy: 'RUN test', Size: 'invalid' }];
  await assert.rejects(docker.imageHistory(first), /Invalid Docker image history entry/);
  failHistory = true;
  await assert.rejects(docker.imageHistory(first), /history unavailable/);
  await assert.rejects(docker.imageHistory('../containers/json'), /Invalid image ID/);
  await docker.runImage(first, 'my-container');
  const create = requests.find((request) => request.url.pathname.endsWith('/containers/create'));
  assert.equal(create?.url.searchParams.get('name'), 'my-container');
  assert.deepEqual(JSON.parse(create?.body ?? ''), { Image: first, name: 'my-container' });
  failStart = true;
  await assert.rejects(docker.runImage(first, ''), new RegExp(`Container ${containerId} was created.*start failed`));
  await assert.rejects(docker.runImage(first, '../bad'), /Invalid container name/);
  await assert.rejects(docker.runImage('invalid', ''), /Invalid image ID/);
  await docker.removeImage({ id: first, reference: 'localhost:5000/team/app:v1' });
  const deleted = requests.find((request) => request.method === 'DELETE');
  assert.equal(decodeURIComponent(deleted?.url.pathname ?? ''), '/images/localhost:5000/team/app:v1');
  assert.equal(deleted?.url.searchParams.get('force'), 'false');
  const count = requests.filter((request) => request.method === 'DELETE').length;
  await assert.rejects(docker.removeImage({ id: first, reference: 'localhost:5000/team/app:other' }), /changed/);
  await assert.rejects(docker.removeImage({ id: first, reference: null }), /changed/);
  await assert.rejects(docker.removeImage({ id: first, reference: '../containers/json' }), /changed/);
  assert.equal(requests.filter((request) => request.method === 'DELETE').length, count);
  await docker.removeImage({ id: second, reference: null });
  assert.ok(requests.some((request) => request.method === 'DELETE' && request.url.pathname.endsWith(second)));
});
