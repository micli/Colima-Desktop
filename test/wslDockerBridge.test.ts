// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { createWslDockerBridge, guestDockerSocket, parseRelayAnnouncement } from '../src/main/services/wslDockerBridge';

test('parses the guest Docker socket without the log quote', () => {
  assert.equal(guestDockerSocket('time="2026-01-01T00:00:00Z" level=info msg="docker socket: unix:///home/micl/.config/colima/dev/docker.sock"'),
    '/home/micl/.config/colima/dev/docker.sock');
  assert.equal(guestDockerSocket('runtime: containerd'), null);
  assert.throws(() => guestDockerSocket('docker socket: unix:///tmp/../docker.sock'), /invalid/);
});

test('Windows bridge publishes the guest socket on loopback', async () => {
  const calls: string[][] = [];
  let closed = 0;
  const bridge = createWslDockerBridge({
    environment: { COLIMA_WSL_DISTRO: 'Ubuntu-26.04' },
    run: async (file, args) => {
      calls.push([file, ...args]);
      return 'msg="docker socket: unix:///home/micl/.config/colima/dev/docker.sock"';
    },
    startRelay: async (socketPath) => {
      assert.equal(socketPath, '/home/micl/.config/colima/dev/docker.sock');
      return { port: 2375, host: '127.0.0.1', close: async () => { closed += 1; } };
    },
    probe: async (host, port) => {
      assert.equal(host, '127.0.0.1');
      assert.equal(port, 2375);
    }
  });
  const connected = await bridge.connect('dev');
  assert.equal(connected?.socketPath, 'tcp://127.0.0.1:2375');
  assert.deepEqual(calls, [[
    'wsl.exe', '--distribution', 'Ubuntu-26.04', '--', 'colima', 'status', '--profile=dev'
  ]]);
  await connected?.close();
  assert.equal(closed, 1);
  await assert.rejects(bridge.connect('not a profile'), /Invalid Colima profile/);
});

test('Windows uses the WSL virtual address when localhost forwarding is closed', async () => {
  const probed: string[] = [];
  let preferred = false;
  const bridge = createWslDockerBridge({
    run: async () => 'msg="docker socket: unix:///home/micl/.config/colima/dev/docker.sock"',
    startRelay: async () => ({
      port: 2375,
      host: '172.26.242.26',
      close: async () => undefined,
      preferLoopback: async () => { preferred = true; }
    }),
    probe: async (host) => {
      probed.push(host);
      if (host === '127.0.0.1') throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }
  });
  const connected = await bridge.connect('dev');
  assert.equal(connected?.socketPath, 'tcp://172.26.242.26:2375');
  assert.deepEqual(probed, ['127.0.0.1', '172.26.242.26']);
  assert.equal(preferred, false);
  assert.equal(parseRelayAnnouncement('port 44743 pid 27951 host 172.26.242.26')?.host, '172.26.242.26');
  assert.equal(parseRelayAnnouncement('port 44743 pid 27951 host 8.8.8.8'), null);
  assert.equal(parseRelayAnnouncement('port 9 pid 1'), null);
});

test('a stopped guest or missing WSL does not pretend the socket is local', async () => {
  const stopped = createWslDockerBridge({
    run: async () => { throw new Error('colima is not running'); },
    startRelay: async () => { throw new Error('relay started'); }
  });
  assert.equal(await stopped.connect('dev'), null);

  const missing = createWslDockerBridge({
    run: async () => { throw Object.assign(new Error('not found'), { code: 'ENOENT' }); }
  });
  await assert.rejects(missing.connect('dev'), /WSL is required/);
});
