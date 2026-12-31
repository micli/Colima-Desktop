// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { bridgeDockerEndpoint, dockerCliCommand, dockerHostFlag, dockerProcess, isDockerBridgeHost, loopbackDockerEndpoint, parseLoopbackDockerEndpoint } from '../src/dockerEndpoint';
import { createDockerService } from '../src/main/services/dockerService';

test('Unix Docker connections stay on the socket path', () => {
  assert.equal(parseLoopbackDockerEndpoint('/tmp/docker.sock'), null);
  assert.equal(parseLoopbackDockerEndpoint('tcp://localhost:2375'), null);
  assert.equal(parseLoopbackDockerEndpoint('tcp://0.0.0.0:2375'), null);
  assert.equal(parseLoopbackDockerEndpoint('tcp://127.0.0.1:0'), null);
  assert.equal(parseLoopbackDockerEndpoint('tcp://127.0.0.1:65536'), null);
  assert.equal(parseLoopbackDockerEndpoint('tcp://8.8.8.8:2375'), null);
  assert.equal(parseLoopbackDockerEndpoint('tcp://172.32.0.1:2375'), null);
  assert.equal(parseLoopbackDockerEndpoint('tcp://127.0.0.01:2375'), null);
  assert.equal(isDockerBridgeHost('10.1.2.3'), true);
  assert.deepEqual(parseLoopbackDockerEndpoint('tcp://172.26.242.26:2375'), { host: '172.26.242.26', port: 2375 });
  assert.equal(bridgeDockerEndpoint('192.168.1.8', 2375), 'tcp://192.168.1.8:2375');
  assert.throws(() => bridgeDockerEndpoint('8.8.8.8', 2375), /Invalid Docker bridge endpoint/);
  assert.equal(dockerHostFlag('/tmp/docker.sock'), 'unix:///tmp/docker.sock');
  assert.deepEqual(dockerCliCommand('/tmp/docker.sock', ['image', 'push', '--', 'app:1'], 'linux'), {
    file: 'docker',
    args: ['--host', 'unix:///tmp/docker.sock', 'image', 'push', '--', 'app:1']
  });
  assert.deepEqual(dockerProcess(['--host', 'unix:///tmp/docker.sock', 'info'], 'darwin', { PATH: '/usr/bin' }), {
    file: 'docker',
    args: ['--host', 'unix:///tmp/docker.sock', 'info'],
    env: { PATH: '/usr/bin' }
  });
});

test('a Windows bridge accepts loopback and the WSL virtual address', () => {
  assert.deepEqual(parseLoopbackDockerEndpoint(loopbackDockerEndpoint(2375)), { host: '127.0.0.1', port: 2375 });
  assert.equal(dockerHostFlag('tcp://127.0.0.1:2375'), 'tcp://127.0.0.1:2375');
  assert.deepEqual(dockerCliCommand('tcp://127.0.0.1:2375', ['version'], 'win32', { COLIMA_WSL_DISTRO: 'Ubuntu-26.04' }), {
    file: 'wsl.exe',
    args: ['--distribution', 'Ubuntu-26.04', '--', 'docker', '--host', 'tcp://127.0.0.1:2375', 'version']
  });
  assert.deepEqual(dockerCliCommand('tcp://172.26.242.26:2375', ['version'], 'win32'), {
    file: 'wsl.exe',
    args: ['--', 'docker', '--host', 'tcp://172.26.242.26:2375', 'version']
  });
  assert.equal(dockerProcess(['--host', 'tcp://172.26.242.26:9'], 'linux', {}).file, 'docker');
  assert.equal(dockerProcess(['--host', 'tcp://127.0.0.1:9'], 'linux', {}).file, 'docker');
  assert.throws(() => loopbackDockerEndpoint(0), /Invalid Docker bridge endpoint/);
});

test('Docker API calls can use the loopback bridge', async () => {
  const server = http.createServer((request, response) => {
    assert.equal(request.url?.startsWith('/containers/json'), true);
    response.end('[]');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  try {
    assert.deepEqual(await createDockerService(loopbackDockerEndpoint(address.port)).listContainers(), []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
