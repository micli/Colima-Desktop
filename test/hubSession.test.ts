// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHubService } from '../src/main/services/hubService';
import { createHubSessionStore, restoreHubSession } from '../src/main/services/hubSessionStore';
import type { HubSessionCipher } from '../src/main/services/hubSessionStore';

function xor(value: Buffer): Buffer {
  const output = Buffer.alloc(value.byteLength);
  for (let index = 0; index < value.byteLength; index++) output[index] = (value[index] ?? 0) ^ 0x5a;
  return output;
}

function cipher(available = true): HubSessionCipher {
  return {
    available: () => available,
    encrypt: (value) => xor(Buffer.from(value, 'utf8')),
    decrypt: (value) => xor(Buffer.from(value)).toString('utf8')
  };
}

function directory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cd-hub-session-'));
}

test('saves and restores an encrypted Hub session without writing the token in plaintext', () => {
  const root = directory();
  const file = path.join(root, 'hub-session.bin');
  const store = createHubSessionStore({ file, cipher: cipher() });
  store.save('alice', 'fixture-token');
  const stored = fs.readFileSync(file);
  assert.equal(stored.includes('fixture-token'), false);
  assert.equal(stored.includes('alice'), false);
  assert.deepEqual(store.load(), { username: 'alice', secret: 'fixture-token' });
  store.clear();
  assert.equal(store.load(), null);
  assert.equal(fs.existsSync(file), false);
  fs.rmSync(root, { recursive: true });
});

test('does not write a session when the system credential store is unavailable', () => {
  const root = directory();
  const file = path.join(root, 'hub-session.bin');
  const store = createHubSessionStore({ file, cipher: cipher(false) });
  store.save('alice', 'fixture-token');
  assert.equal(fs.existsSync(file), false);
  assert.equal(store.load(), null);
  fs.rmSync(root, { recursive: true });
});

test('drops a session that cannot be decrypted and keeps one when Hub is unreachable', async () => {
  const root = directory();
  const file = path.join(root, 'hub-session.bin');
  const store = createHubSessionStore({ file, cipher: cipher() });
  fs.writeFileSync(file, Buffer.from('not-a-session'));
  assert.equal(store.load(), null);
  assert.equal(fs.existsSync(file), false);

  store.save('alice', 'fixture-token');
  let calls = 0;
  await restoreHubSession(store, async () => {
    calls++;
    throw new Error('Docker Hub network request failed');
  });
  assert.equal(calls, 1);
  assert.deepEqual(store.load(), { username: 'alice', secret: 'fixture-token' });

  await restoreHubSession(store, async () => {
    throw new Error('Docker Hub authentication failed: HTTP 401');
  });
  assert.equal(store.load(), null);
  fs.rmSync(root, { recursive: true });
});

test('login remembers the token and only sign-out forgets it', async () => {
  const saved: Array<{ username: string; secret: string }> = [];
  const sessions = {
    save: (username: string, secret: string) => saved.push({ username, secret }),
    clear: () => { saved.length = 0; }
  };
  const hub = createHubService({
    request: async () => Response.json({ access_token: 'hub-access' }),
    sessions
  });
  assert.equal(await hub.login('alice', 'fixture-token'), 'alice');
  assert.deepEqual(saved, [{ username: 'alice', secret: 'fixture-token' }]);
  hub.logout(false);
  assert.equal(hub.account(), null);
  assert.equal(saved.length, 1);
  await hub.login('alice', 'fixture-token');
  hub.logout();
  assert.equal(saved.length, 0);
});
