// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { containerCreateCommand, ContainerCreationError, validateContainerCreate, validateContainerEnvironment, validateHubQuery } from '../src/containerCreation';
import { ContainerStartError, createDockerService, validatePortBindings } from '../src/main/services/dockerService';
import type { ContainerCreateRequest, ContainerCreateStage, ContainerPullProgress } from '../src/types';

const imageId = `sha256:${'a'.repeat(64)}`;
const createdId = 'c'.repeat(64);

function request(): ContainerCreateRequest {
  return { image: { source: 'local', id: imageId }, name: '', start: false, ports: [], environment: [], mounts: [], command: [] };
}

test('validates Hub search terms and container configuration before creating anything', () => {
  assert.equal(validateHubQuery(' nginx '), 'nginx');
  for (const query of ['', 'ghcr.io/user/image', 'localhost/image', '../repo', 'registry:5000/image']) {
    assert.throws(() => validateHubQuery(query), (error) => error instanceof ContainerCreationError && error.key === 'invalidHubSearch');
  }
  assert.deepEqual(validateContainerCreate(request()), request());
  for (const [options, key] of [
    [{ ...request(), image: { source: 'hub', repository: '../bad', tag: 'latest' } }, 'invalidCreateImage'],
    [{ ...request(), name: '../bad' }, 'invalidContainerName'],
    [{ ...request(), ports: [{ hostIp: '127.0.0.1', hostPort: 65536, containerPort: 80, protocol: 'tcp' }] }, 'invalidContainerPort'],
    [{ ...request(), environment: ['KEY=one', 'KEY=two'] }, 'invalidContainerEnv'],
    [{ ...request(), environment: ['INVALID'] }, 'invalidContainerEnv'],
    [{ ...request(), mounts: [{ type: 'bind', source: 'relative', target: '/data', readOnly: false }] }, 'invalidContainerMount'],
    [{ ...request(), mounts: [{ type: 'volume', source: 'data', target: 'relative', readOnly: false }] }, 'invalidContainerMount']
  ] as const) {
    assert.throws(() => validateContainerCreate(options), (error) => error instanceof ContainerCreationError && error.key === key);
  }
});

test('validates proposed port mappings and environment rows before saving', () => {
  const ports = [
    { hostIp: '127.0.0.1', hostPort: 8080, containerPort: 80, protocol: 'tcp' },
    { hostIp: 'fe80::1%en0', hostPort: null, containerPort: 53, protocol: 'udp' }
  ];
  assert.doesNotThrow(() => validatePortBindings(ports));
  assert.throws(() => validatePortBindings([...ports, { ...ports[0], containerPort: 81 }]),
    (error) => error instanceof ContainerCreationError && error.key === 'invalidContainerPort');
  assert.throws(() => validatePortBindings([{ ...ports[0], hostIp: 'not-an-ip' }]),
    (error) => error instanceof ContainerCreationError && error.key === 'invalidContainerPort');
  assert.deepEqual(validateContainerEnvironment(['GREETING=hello=world', 'EMPTY=']), ['GREETING=hello=world', 'EMPTY=']);
  assert.throws(() => validateContainerEnvironment(['KEY=one', 'KEY=two']),
    (error) => error instanceof ContainerCreationError && error.key === 'invalidContainerEnv');
});

test('generates shell-safe Docker commands for the submitted container settings', () => {
  const local: ContainerCreateRequest = {
    ...request(), name: 'example',
    ports: [
      { hostIp: '127.0.0.1', hostPort: 8080, containerPort: 80, protocol: 'tcp' },
      { hostIp: '::1', hostPort: null, containerPort: 53, protocol: 'udp' }
    ],
    mounts: [
      { type: 'bind', source: `/a,"b'c`, target: '/data,folder', readOnly: true },
      { type: 'volume', source: 'my-data', target: '/work', readOnly: false }
    ],
    environment: [`SPECIAL=a '"$HOME\n$(echo unsafe)`, 'EMPTY='],
    command: ['echo', 'hello world', '']
  };
  const home = "/tmp/colima user's home";
  const env = { ...process.env, HOME: home };
  const command = containerCreateCommand(validateContainerCreate(local));
  const result = spawnSync('/bin/sh', ['-c', `docker() { printf '%s\\0' __docker__ "$@"; }\n${command}`], { encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.split('\0').slice(0, -1), [
    '__docker__', '--host', `unix://${home}/.colima/default/docker.sock`, 'create', '--pull=never', '--name', 'example',
    '--publish', '127.0.0.1:8080:80/tcp', '--publish', '[::1]::53/udp',
    '--mount', `type=bind,"source=/a,""b'c","target=/data,folder",readonly`,
    '--mount', 'type=volume,source=my-data,target=/work',
    '--env', `SPECIAL=a '"$HOME\n$(echo unsafe)`, '--env', 'EMPTY=',
    imageId, 'echo', 'hello world', ''
  ]);
  const selectedSocket = "/tmp/dev user's colima/dev/docker.sock";
  const selected = containerCreateCommand(validateContainerCreate(local), selectedSocket);
  const selectedResult = spawnSync('/bin/sh', ['-c', `docker() { printf '%s\\0' __docker__ "$@"; }\n${selected}`], { encoding: 'utf8', env });
  assert.equal(selectedResult.status, 0, selectedResult.stderr);
  assert.deepEqual(selectedResult.stdout.split('\0').slice(0, 3), ['__docker__', '--host', `unix://${selectedSocket}`]);

  const hub: ContainerCreateRequest = { ...request(), image: { source: 'hub', repository: 'library/nginx', tag: '1.25' }, start: true };
  const hubResult = spawnSync('/bin/sh', ['-c', `docker() { printf '%s\\0' __docker__ "$@"; }\n${containerCreateCommand(hub)}`], { encoding: 'utf8', env });
  assert.equal(hubResult.status, 0, hubResult.stderr);
  assert.deepEqual(hubResult.stdout.split('\0').slice(0, -1), [
    '__docker__', '--host', `unix://${home}/.colima/default/docker.sock`, 'pull', 'docker.io/library/nginx:1.25',
    '__docker__', '--host', `unix://${home}/.colima/default/docker.sock`, 'run', '--detach', '--pull=never', 'docker.io/library/nginx:1.25'
  ]);
});

test('searches Docker Hub and creates containers from local or pulled images', async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-create-test-'));
  const socketPath = path.join(directory, 'docker.sock');
  const requests: { method: string | undefined; url: URL; body: string; auth: string | string[] | undefined }[] = [];
  let mode: 'ok' | 'many' | 'search-error' | 'pull-error' | 'malformed' | 'empty' | 'start-error' = 'ok';
  const server = http.createServer((incoming, response) => {
    let body = '';
    incoming.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    incoming.on('end', () => {
      const url = new URL(incoming.url ?? '', 'http://localhost');
      requests.push({ method: incoming.method, url, body, auth: incoming.headers['x-registry-auth'] });
      response.setHeader('Content-Type', 'application/json');
      if (url.pathname.endsWith('/images/search')) {
        if (mode === 'search-error') response.writeHead(500);
        response.end(JSON.stringify(mode === 'search-error' ? { message: 'search unavailable' } : mode === 'many'
          ? Array.from({ length: 30 }, (_, index) => ({ name: `library/image${index}` }))
          : [{ name: 'library/nginx', description: 'Web server', is_official: true, star_count: 42 }]));
      } else if (url.pathname.endsWith('/images/create')) {
        if (mode === 'pull-error') response.end('{"errorDetail":{"message":"pull denied"}}\n');
        else if (mode === 'malformed') response.end('not-json\n');
        else if (mode === 'empty') response.end();
        else {
          response.write('{"sta');
          response.end('tus":"Downloading","id":"layer-1","progressDetail":{"current":25,"total":100}}\n' +
            '{"status":"Extracting","id":"layer-1","progressDetail":{"current":101,"total":100}}\n');
        }
      } else if (url.pathname.includes('/images/') && url.pathname.endsWith('/json')) {
        response.end(JSON.stringify({ Id: imageId }));
      } else if (url.pathname.endsWith('/containers/create')) {
        response.writeHead(201);
        response.end(JSON.stringify({ Id: createdId }));
      } else if (url.pathname.endsWith(`/containers/${createdId}/start`)) {
        response.writeHead(mode === 'start-error' ? 500 : 204);
        response.end(mode === 'start-error' ? JSON.stringify({ message: 'start failed' }) : undefined);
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
  assert.deepEqual(await docker.searchHub('nginx'), [{ name: 'library/nginx', description: 'Web server', official: true, stars: 42 }]);
  const search = requests.find((entry) => entry.url.pathname.endsWith('/images/search'));
  assert.equal(search?.url.searchParams.get('term'), 'nginx');
  assert.equal(search?.url.searchParams.get('limit'), '25');
  await assert.rejects(docker.searchHub('ghcr.io/example/image'), /invalidHubSearch/);
  mode = 'many';
  assert.equal((await docker.searchHub('image')).length, 25);
  mode = 'search-error';
  await assert.rejects(docker.searchHub('nginx'), /search unavailable/);
  mode = 'ok';

  const local: ContainerCreateRequest = {
    ...request(), name: 'example',
    ports: [
      { hostIp: '127.0.0.1', hostPort: 8080, containerPort: 80, protocol: 'tcp' },
      { hostIp: '::1', hostPort: null, containerPort: 53, protocol: 'udp' }
    ],
    environment: ['GREETING=hello=world'],
    mounts: [
      { type: 'volume', source: 'my-data', target: '/data', readOnly: false },
      { type: 'bind', source: '/workspace', target: '/work', readOnly: true }
    ],
    command: ['echo', 'hello world']
  };
  const localStages: ContainerCreateStage[] = [];
  assert.deepEqual(await docker.createContainer(local, (stage) => localStages.push(stage)), { id: createdId, started: false });
  assert.deepEqual(localStages, ['creating']);
  const localCreate = requests.find((entry) => entry.url.pathname.endsWith('/containers/create'));
  assert.deepEqual(JSON.parse(localCreate?.body ?? ''), {
    Image: imageId, name: 'example', Env: ['GREETING=hello=world'], Cmd: ['echo', 'hello world'],
    ExposedPorts: { '80/tcp': {}, '53/udp': {} },
    HostConfig: {
      PortBindings: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8080' }], '53/udp': [{ HostIp: '::1', HostPort: '' }] },
      Mounts: [
        { Type: 'volume', Source: 'my-data', Target: '/data', ReadOnly: false },
        { Type: 'bind', Source: '/workspace', Target: '/work', ReadOnly: true }
      ]
    }
  });
  assert.ok(!requests.some((entry) => entry.url.pathname.endsWith('/images/create')));

  const publicProgress: ContainerPullProgress[] = [];
  const beforePublicCreate = requests.filter((entry) => entry.url.pathname.endsWith('/containers/create')).length;
  await docker.pullPublicHubImage('nginx', 'custom', (detail) => publicProgress.push(detail));
  const publicPull = requests.filter((entry) => entry.url.pathname.endsWith('/images/create')).at(-1);
  assert.equal(publicPull?.url.searchParams.get('fromImage'), 'docker.io/nginx');
  assert.equal(publicPull?.url.searchParams.get('tag'), 'custom');
  assert.equal(publicPull?.auth, undefined);
  assert.deepEqual(publicProgress, [
    { status: 'Downloading', layer: 'layer-1', current: 25, total: 100 },
    { status: 'Extracting', layer: 'layer-1' }
  ]);
  assert.equal(requests.filter((entry) => entry.url.pathname.endsWith('/containers/create')).length, beforePublicCreate);
  const afterPublicPull = requests.length;
  await assert.rejects(docker.pullPublicHubImage('../nginx', 'latest'), /invalidCreateImage/);
  await assert.rejects(docker.pullPublicHubImage('nginx', '../tag'), /invalidCreateImage/);
  assert.equal(requests.length, afterPublicPull);
  mode = 'pull-error';
  await assert.rejects(docker.pullPublicHubImage('nginx', 'latest'), /pull denied/);
  assert.equal(requests.filter((entry) => entry.url.pathname.endsWith('/containers/create')).length, beforePublicCreate);
  mode = 'ok';

  const remote: ContainerCreateRequest = { ...request(), image: { source: 'hub', repository: 'library/nginx', tag: '1.25' }, start: true };
  const remoteStages: ContainerCreateStage[] = [];
  const pullProgress: ContainerPullProgress[] = [];
  assert.deepEqual(await docker.createContainer(remote, (stage, detail) => {
    remoteStages.push(stage);
    if (detail) pullProgress.push(detail);
  }), { id: createdId, started: true });
  assert.deepEqual(remoteStages, ['pulling', 'pulling', 'pulling', 'creating', 'starting']);
  assert.deepEqual(pullProgress, [
    { status: 'Downloading', layer: 'layer-1', current: 25, total: 100 },
    { status: 'Extracting', layer: 'layer-1' }
  ]);
  const pull = requests.filter((entry) => entry.url.pathname.endsWith('/images/create')).at(-1);
  assert.equal(pull?.url.searchParams.get('fromImage'), 'docker.io/library/nginx');
  assert.equal(pull?.url.searchParams.get('tag'), '1.25');
  const remoteCreate = requests.filter((entry) => entry.url.pathname.endsWith('/containers/create')).at(-1);
  assert.deepEqual(JSON.parse(remoteCreate?.body ?? ''), { Image: imageId });

  const creates = () => requests.filter((entry) => entry.url.pathname.endsWith('/containers/create')).length;
  const before = creates();
  for (const [failure, expected] of [['pull-error', /pull denied/], ['malformed', /Invalid image pull response/], ['empty', /Empty image pull response/]] as const) {
    mode = failure;
    await assert.rejects(docker.createContainer(remote), expected);
    assert.equal(creates(), before);
  }
  await assert.rejects(docker.createContainer({
    ...remote, ports: [{ hostIp: 'not-an-ip', hostPort: 8080, containerPort: 80, protocol: 'tcp' }]
  }), (error) => error instanceof ContainerCreationError && error.key === 'invalidContainerPort');
  assert.equal(creates(), before);
  mode = 'start-error';
  await assert.rejects(docker.createContainer(remote), (error) => error instanceof ContainerStartError && error.id === createdId && /start failed/.test(error.detail));
  assert.equal(creates(), before + 1);
});
