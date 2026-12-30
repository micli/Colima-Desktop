// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createVolumeService } from '../src/main/services/volumeService';
import { filterVolumes } from '../src/renderer/src/volumeUtils';
import type { VolumeSummary } from '../src/types';

function volume(partial: Partial<VolumeSummary> & Pick<VolumeSummary, 'name'>): VolumeSummary {
  return {
    driver: partial.driver ?? 'local', created: null, inUse: false, active: false, anonymous: false,
    labels: {}, mountpoint: null, scope: null, options: null, containers: [], ...partial
  };
}

test('filters volumes by usage, labels, and container names, and sorts known sizes', () => {
  const volumes: VolumeSummary[] = [
    volume({ name: 'zeta', driver: 'local' }),
    volume({
      name: 'alpha', driver: 'remote', inUse: true, active: true,
      containers: [{ containerId: 'a', containerName: 'web', state: 'running', destination: '/data', readOnly: false }]
    }),
    volume({
      name: 'beta', inUse: true, labels: { 'com.docker.compose.project': 'shop' },
      containers: [{ containerId: 'b', containerName: 'worker', state: 'exited', destination: '/cache', readOnly: true }]
    })
  ];
  assert.deepEqual(filterVolumes(volumes, '', 'used', 'name', true, null).map((item) => item.name), ['alpha', 'beta']);
  assert.deepEqual(filterVolumes(volumes, 'LOCAL', 'all', 'name', false, null).map((item) => item.name), ['zeta', 'beta']);
  assert.deepEqual(filterVolumes(volumes, 'alpha', 'unused', 'name', true, null), []);
  assert.deepEqual(filterVolumes(volumes, 'shop', 'all', 'name', true, null).map((item) => item.name), ['beta']);
  assert.deepEqual(filterVolumes(volumes, 'web', 'all', 'name', true, null).map((item) => item.name), ['alpha']);
  assert.deepEqual(filterVolumes(volumes, '', 'all', 'size', false, { alpha: 10, beta: 30, zeta: null }).map((item) => item.name), ['beta', 'alpha', 'zeta']);
  assert.deepEqual(volumes.map((item) => item.name), ['zeta', 'alpha', 'beta']);
});

test('lists volume usage and clones safely through Docker archives', async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-volume-'));
  const socketPath = path.join(directory, 'docker.sock');
  const volumes = new Map([
    ['unused', {
      Name: 'unused', Driver: 'local', CreatedAt: '2026-01-01T00:00:00Z',
      Labels: { 'com.docker.compose.project': 'demo' } as Record<string, string>,
      Mountpoint: '/var/lib/docker/volumes/unused/_data', Scope: 'local', Options: { type: 'none' }
    }],
    ['busy', { Name: 'busy', Driver: 'local', CreatedAt: '2026-01-02T00:00:00Z', Labels: {} as Record<string, string> }],
    ['stopped', { Name: 'stopped', Driver: 'remote', CreatedAt: '2026-01-03T00:00:00Z', Labels: {} as Record<string, string> }]
  ]);
  const helpers = new Map<string, { bind: string; config: Record<string, unknown> }>();
  const requests: { method: string | undefined; url: URL; body: Buffer }[] = [];
  let helperAvailable = true;
  let failCopy = false;
  let failCleanup = false;
  let replaceSourceDuringCopy = false;
  let legacySizes = false;
  let malformedBind = false;
  let raceName = '';
  let nextHelper = 0;
  const archive = Buffer.from('archive with volume data');
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url ?? '', 'http://localhost');
      const body = Buffer.concat(chunks);
      requests.push({ method: request.method, url, body });
      response.setHeader('Content-Type', 'application/json');
      const containers = [
        { Id: 'a'.repeat(64), Names: ['/web'], State: 'running', Mounts: [
          { Type: 'volume', Name: 'busy' },
          { Type: 'bind', Name: '', Source: '/host/shared', Destination: '/app', RW: malformedBind ? undefined : true }
        ] },
        { Id: 'b'.repeat(64), Names: [], State: 'exited', Mounts: [
          { Type: 'volume', Name: 'stopped' },
          { Type: 'bind', Name: '', Source: '/host/shared', Destination: '/data', RW: false }
        ] },
        ...[...helpers.values()].map(({ bind }) => ({ State: 'created', Mounts: [{ Type: 'volume', Name: bind.split(':')[0] }] }))
      ];
      if (url.pathname === '/containers/json') {
        response.end(JSON.stringify(containers));
      } else if (url.pathname === '/volumes' && request.method === 'GET') {
        response.end(JSON.stringify({ Volumes: [...volumes.values()], Warnings: [] }));
      } else if (url.pathname === '/system/df') {
        const items = [
          { Name: 'unused', UsageData: { Size: 1024, RefCount: 0 } },
          { Name: 'stopped', UsageData: { Size: -1, RefCount: 1 } }
        ];
        response.end(JSON.stringify(legacySizes ? { Volumes: items } : { VolumeUsage: { Items: items } }));
      } else if (url.pathname === '/images/busybox:latest/json') {
        response.writeHead(helperAvailable ? 200 : 404);
        response.end(JSON.stringify(helperAvailable ? { Id: 'helper' } : { message: 'no such image' }));
      } else if (url.pathname === '/volumes/create') {
        const options: { Name: string; Driver: string; Labels: Record<string, string> } = JSON.parse(body.toString());
        if (options.Name === raceName) volumes.set(options.Name, { Name: options.Name, Driver: 'local', CreatedAt: '', Labels: {} });
        const volume = volumes.get(options.Name) ?? { Name: options.Name, Driver: options.Driver, CreatedAt: '', Labels: options.Labels };
        volumes.set(options.Name, volume);
        response.writeHead(201);
        response.end(JSON.stringify(volume));
      } else if (url.pathname.startsWith('/volumes/')) {
        const name = decodeURIComponent(url.pathname.slice('/volumes/'.length));
        if (request.method === 'DELETE') {
          if (containers.some((container) => container.Mounts.some((mount) => mount.Name === name))) {
            response.writeHead(409);
            response.end(JSON.stringify({ message: 'volume in use' }));
          } else {
            volumes.delete(name);
            response.writeHead(204);
            response.end();
          }
        } else {
          const volume = volumes.get(name);
          response.writeHead(volume ? 200 : 404);
          response.end(JSON.stringify(volume ?? { message: 'no such volume' }));
        }
      } else if (url.pathname === '/containers/create') {
        const config: { HostConfig: { Binds: string[] }; [key: string]: unknown } = JSON.parse(body.toString());
        const id = (++nextHelper).toString(16).padStart(64, '0');
        helpers.set(id, { bind: config.HostConfig.Binds[0] ?? '', config });
        response.writeHead(201);
        response.end(JSON.stringify({ Id: id }));
      } else if (url.pathname.endsWith('/archive')) {
        if (request.method === 'GET') {
          response.setHeader('Content-Type', 'application/x-tar');
          response.end(archive);
        } else if (failCopy) {
          response.writeHead(500);
          response.end(JSON.stringify({ message: 'archive write failed' }));
        } else {
          if (replaceSourceDuringCopy) {
            volumes.set('stopped', { Name: 'stopped', Driver: 'remote', CreatedAt: '2026-02-01T00:00:00Z', Labels: {} });
          }
          response.end('{}');
        }
      } else if (request.method === 'DELETE' && url.pathname.startsWith('/containers/')) {
        const id = url.pathname.slice('/containers/'.length);
        if (failCleanup) {
          response.writeHead(500);
          response.end(JSON.stringify({ message: 'cleanup failed' }));
        } else {
          helpers.delete(id);
          response.writeHead(204);
          response.end();
        }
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

  const service = createVolumeService(socketPath);
  const snapshot = await service.list();
  assert.deepEqual(snapshot.volumes.map(({ name, inUse, active }) => ({ name, inUse, active })), [
    { name: 'unused', inUse: false, active: false },
    { name: 'busy', inUse: true, active: true },
    { name: 'stopped', inUse: true, active: false }
  ]);
  assert.equal(snapshot.runtime, 'docker');
  assert.equal(snapshot.volumes[0]?.created, '2026-01-01T00:00:00Z');
  assert.equal(snapshot.volumes[0]?.labels['com.docker.compose.project'], 'demo');
  assert.equal(snapshot.volumes[0]?.mountpoint, '/var/lib/docker/volumes/unused/_data');
  assert.equal(snapshot.volumes[0]?.scope, 'local');
  assert.deepEqual(snapshot.volumes[0]?.options, { type: 'none' });
  assert.deepEqual(snapshot.volumes.find((item) => item.name === 'busy')?.containers, [{
    containerId: 'a'.repeat(64), containerName: 'web', state: 'running', destination: '', readOnly: false
  }]);
  assert.deepEqual(snapshot.bindMounts, [
    { containerId: 'a'.repeat(64), containerName: 'web', containerState: 'running', source: '/host/shared', destination: '/app', readOnly: false },
    { containerId: 'b'.repeat(64), containerName: 'bbbbbbbbbbbb', containerState: 'exited', source: '/host/shared', destination: '/data', readOnly: true }
  ]);
  malformedBind = true;
  await assert.rejects(service.list(), /complete bind mount details/);
  malformedBind = false;
  const usage = await service.sizes();
  assert.equal(usage.available, true);
  assert.deepEqual({ ...usage.sizes }, { unused: 1024, stopped: null });
  const usageRequest = requests.find((request) => request.url.pathname === '/system/df');
  assert.equal(usageRequest?.url.searchParams.get('type'), 'volume');
  assert.equal(usageRequest?.url.searchParams.get('verbose'), 'true');
  legacySizes = true;
  assert.deepEqual({ ...((await service.sizes()).sizes) }, { unused: 1024, stopped: null });
  legacySizes = false;
  await service.create('fresh');
  assert.equal(volumes.has('fresh'), true);
  await assert.rejects(service.remove('busy'), /volume in use/);
  await assert.rejects(service.remove('../escape'), /Invalid volume name/);
  await assert.rejects(service.clone('busy', 'no-copy'), /Stop all running containers/);
  await assert.rejects(service.clone('unused', 'busy'), /already exists/);
  helperAvailable = false;
  await assert.rejects(service.clone('unused', 'no-helper'), /local busybox:latest/);
  assert.equal(volumes.has('no-helper'), false);
  helperAvailable = true;
  await service.clone('stopped', 'copied');
  assert.equal(volumes.has('copied'), true);
  assert.equal(helpers.size, 0);
  const helperCreates = requests.filter((request) => request.url.pathname === '/containers/create');
  assert.equal(helperCreates.length, 2);
  const configs = helperCreates.map((request) => JSON.parse(request.body.toString()) as { HostConfig: { Binds: string[]; NetworkMode: string } });
  assert.deepEqual(configs.map((config) => config.HostConfig.Binds[0]), ['stopped:/volume:ro,nocopy', 'copied:/volume:nocopy']);
  assert.ok(configs.every((config) => config.HostConfig.NetworkMode === 'none'));
  const read = requests.find((request) => request.method === 'GET' && request.url.pathname.endsWith('/archive'));
  const write = requests.find((request) => request.method === 'PUT' && request.url.pathname.endsWith('/archive'));
  assert.notEqual(read?.url.pathname, write?.url.pathname);
  assert.equal(read?.url.searchParams.get('path'), '/volume/.');
  assert.equal(write?.url.searchParams.get('path'), '/volume');
  assert.deepEqual(write?.body, archive);
  assert.equal(requests.some((request) => request.url.pathname.endsWith('/start')), false);

  raceName = 'racy';
  await assert.rejects(service.clone('unused', 'racy'), /already exists/);
  assert.deepEqual(volumes.get('racy')?.Labels, {});
  assert.equal(helpers.size, 0);
  raceName = '';
  replaceSourceDuringCopy = true;
  await assert.rejects(service.clone('stopped', 'changed-source'), /Source volume changed.*incomplete volume changed-source/);
  assert.equal(helpers.size, 0);
  replaceSourceDuringCopy = false;
  failCopy = true;
  await assert.rejects(service.clone('unused', 'partial'), /archive write failed.*incomplete volume partial/);
  assert.equal(volumes.has('partial'), true);
  assert.equal(helpers.size, 0);
  failCopy = false;
  failCleanup = true;
  await assert.rejects(service.clone('unused', 'cleanup'), /volume was copied.*Unable to remove temporary containers/);
  assert.equal(volumes.has('cleanup'), true);
  assert.equal(helpers.size, 2);
  await assert.rejects(service.remove('unused'), /volume in use/);
  await service.remove('racy');
  assert.equal(volumes.has('racy'), false);
});
