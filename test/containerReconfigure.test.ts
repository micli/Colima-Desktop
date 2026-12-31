// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createContainerdService } from '../src/main/services/containerdService';
import { createDockerService } from '../src/main/services/dockerService';

const id = 'a'.repeat(64);
const replacementId = 'c'.repeat(64);
const imageId = `sha256:${'b'.repeat(64)}`;

function inspection() {
  return {
    Id: id, Name: '/web', Image: imageId, State: { Status: 'running' },
    Config: { Image: 'demo:latest', Env: ['MODE=old'], Entrypoint: ['sh'], Cmd: ['serve'], WorkingDir: '/work', Labels: {} },
    HostConfig: { CpuShares: 512, Memory: 64 * 1024 ** 2, MemorySwap: 0, NetworkMode: 'bridge', PublishAllPorts: false,
      RestartPolicy: { Name: 'always', MaximumRetryCount: 0 }, AutoRemove: false, PortBindings: {} },
    NetworkSettings: { Networks: { bridge: {} }, Ports: {} },
    Mounts: [{ Type: 'volume', Name: 'existing-data', Source: '/var/lib/docker/volumes/existing-data/_data', Destination: '/data', RW: true }]
  };
}

test('Docker applies startup settings by restarting the same name and removing the previous container', async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-reconfigure-'));
  const socketPath = path.join(directory, 'docker.sock');
  let info = inspection();
  let createdName = '';
  const removed: string[] = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    request.on('end', () => {
      const url = new URL(request.url ?? '', 'http://localhost');
      response.setHeader('Content-Type', 'application/json');
      if (url.pathname === `/containers/${id}/json`) response.end(JSON.stringify(info));
      else if (url.pathname === '/containers/create') {
        createdName = url.searchParams.get('name') ?? '';
        const payload = JSON.parse(body) as { Env: string[]; Image: string };
        assert.deepEqual(payload.Env, ['MODE=new']);
        assert.equal(payload.Image, imageId);
        response.writeHead(201);
        response.end(JSON.stringify({ Id: replacementId }));
      } else if (url.pathname.endsWith('/rename')) {
        info.Name = `/${url.searchParams.get('name')}`;
        response.writeHead(204);
        response.end();
      } else if (url.pathname.endsWith('/stop') || url.pathname.endsWith('/start')) {
        response.writeHead(204);
        response.end();
      } else if (request.method === 'DELETE') {
        removed.push(url.pathname);
        assert.equal(url.searchParams.get('v'), 'false');
        response.writeHead(204);
        response.end();
      } else {
        response.writeHead(404);
        response.end(JSON.stringify({ message: 'not found' }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const service = createDockerService(socketPath);
  const current = await service.containerConfiguration(id);
  await service.reconfigureContainer(id, { ...current, environment: ['MODE=new'] });
  assert.equal(createdName, 'web');
  assert.deepEqual(removed, [`/containers/${id}`]);
  assert.match(info.Name, /^\/cd-reconfigure-/);
});
