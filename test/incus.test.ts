// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createIncusService, incusShellCommand } from '../src/main/services/incusService';
import { checkIncusStart, inheritsIncusRuntime } from '../src/main/services/settingsService';

test('routes Incus management to the selected local socket and waits for operations in the default project', async (t) => {
  const directory = await fs.mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-incus-'));
  const socket = path.join(directory, 'incus.sock');
  const operation = '/1.0/operations/12345678-1234-1234-1234-123456789abc';
  const id = 'a'.repeat(64);
  const item = { name: 'worker', type: 'container', project: 'default', status: 'Running', config: { 'volatile.base_image': id },
    expanded_config: { 'environment.PRESET': 'value' }, expanded_devices: { eth0: { type: 'nic', network: 'incusbr0' } } };
  const calls: { method?: string; path: string; body: string }[] = [];
  let opError = '';
  const server = http.createServer(async (req, res) => {
    const location = new URL(req.url ?? '/', 'http://localhost');
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({ method: req.method, path: location.pathname, body });
    if (location.searchParams.get('project') !== 'default') { res.writeHead(400).end('{"type":"error","error":"Wrong project"}'); return; }
    if (req.method !== 'GET') { res.end(JSON.stringify({ type: 'async', operation })); return; }
    let metadata: unknown = null;
    if (location.pathname === '/1.0') metadata = { environment: { server: 'incus', project: 'default', server_version: '7.1' }, api_extensions: ['instance_oci'] };
    if (location.pathname === '/1.0/instances') metadata = [item, { ...item, name: 'nested', type: 'virtual-machine' }];
    if (location.pathname === '/1.0/instances/worker') metadata = item;
    if (location.pathname === '/1.0/instances/nested') metadata = { ...item, name: 'nested', type: 'virtual-machine' };
    if (location.pathname === `${operation}/wait`) metadata = { status_code: opError ? 400 : 200, err: opError };
    if (location.pathname === '/1.0/images') metadata = [{ fingerprint: id, type: 'container', architecture: 'aarch64',
      size: 42, properties: { type: 'oci', description: 'Alpine' }, aliases: [{ name: 'alpine' }] }];
    res.end(JSON.stringify({ type: 'sync', metadata }));
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await fs.rm(directory, { force: true, recursive: true });
  });
  const incus = createIncusService(socket);
  assert.deepEqual(await incus.server(), { version: '7.1', oci: true });
  assert.deepEqual((await incus.listContainers()).map(({ name, state }) => [name, state]), [['worker', 'running']]);
  const details = await incus.containerProperties('worker');
  assert.deepEqual(details.environment, ['PRESET=value']);
  assert.deepEqual(details.networks, [{ name: 'incusbr0', addresses: [] }]);
  assert.equal(details.resources, null);
  await assert.rejects(incus.perform('stop', 'nested'), /Only containers/);
  await assert.rejects(incus.perform('remove', 'worker'), /Stop the Incus container/);
  await incus.perform('pause', 'worker');
  assert.equal(JSON.parse(calls.find((call) => call.method === 'PUT')?.body ?? '').action, 'freeze');
  assert.equal(calls.at(-1)?.path, `${operation}/wait`);
  await incus.importImage('oci', 'alpine:3.22');
  assert.deepEqual(JSON.parse(calls.find((call) => call.path === '/1.0/images' && call.method === 'POST')?.body ?? '').source,
    { type: 'image', mode: 'pull', protocol: 'oci', server: 'https://docker.io', alias: 'library/alpine:3.22' });
  await assert.rejects(incus.importImage('oci', 'elsewhere.example/team/app:latest'), /public Docker Hub/);
  await incus.createContainer(id, 'new-worker', true);
  opError = 'Instance is busy';
  await assert.rejects(incus.perform('stop', 'worker'), /Instance is busy/);
  const shell = await incusShellCommand(socket, path.join(directory, 'client'), 'worker');
  assert.match(await fs.readFile(path.join(directory, 'client', 'config.yml'), 'utf8'), /unix:\/\//);
  assert.deepEqual(shell.args, ['exec', '--project=default', '--mode=interactive', 'desktop-local:worker', '--', '/bin/sh']);
  await assert.rejects(incusShellCommand(socket, directory, '--help'), /Invalid Incus container name/);
});

test('prevents noninteractive Incus creation over retained data and start with a fixed host address', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cd-incus-policy-'));
  t.after(() => fs.rm(directory, { force: true, recursive: true }));
  const lima = path.join(directory, 'lima');
  const environment = { COLIMA_HOME: directory, LIMA_HOME: lima };
  await fs.mkdir(path.join(lima, '_disks', 'colima-kept'), { recursive: true });
  await assert.rejects(checkIncusStart('kept', true, directory, environment, 'darwin'), /retained Colima data/);
  await checkIncusStart('fresh', true, directory, environment, 'darwin');
  const state = path.join(lima, 'colima-kept');
  await fs.mkdir(state);
  await fs.writeFile(path.join(state, 'colima.yaml'), 'runtime: incus\nnetwork:\n  address: true\n');
  await assert.rejects(checkIncusStart('kept', false, directory, environment, 'darwin'), /Start it in a terminal/);
  await fs.writeFile(path.join(state, 'colima.yaml'), 'runtime: incus\nnetwork:\n  address: false\n');
  await checkIncusStart('kept', false, directory, environment, 'darwin');
  await fs.mkdir(path.join(directory, '_templates'));
  await fs.writeFile(path.join(directory, '_templates', 'default.yaml'), 'runtime: incus\n');
  assert.equal(await inheritsIncusRuntime('default', directory, environment, 'darwin'), true);
  await fs.mkdir(path.join(directory, 'default'));
  await fs.writeFile(path.join(directory, 'default', 'colima.yaml'), 'runtime: docker\n');
  assert.equal(await inheritsIncusRuntime('default', directory, environment, 'darwin'), false);
});
