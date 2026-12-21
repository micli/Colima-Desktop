// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHubLoginService } from '../src/main/services/hubLoginService';

const root = process.env.COLIMA_TEST_ROOT || path.resolve(__dirname, '../../..');
const fixture = path.join(root, 'test/fixtures/docker-login.cjs');
const helper = path.join(root, 'src/main/services/hubCredentialHelper.cjs');

async function waitFor(check: () => boolean, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for Docker Hub login');
}

test('uses the Docker CLI browser flow without writing credentials to Docker configuration', async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-login-test-'));
  const executable = path.join(directory, 'docker');
  const configPathFile = path.join(directory, 'config-path');
  fs.copyFileSync(fixture, executable);
  fs.chmodSync(executable, 0o700);
  t.after(() => { fs.unlinkSync(executable); if (fs.existsSync(configPathFile)) fs.unlinkSync(configPathFile); fs.rmdirSync(directory); });
  let url = '';
  let account = '';
  let error = '';
  let temporaryConfig = '';
  const service = createHubLoginService({
    helperPath: helper,
    dockerExecutable: executable,
    executable: process.execPath,
    environment: {
      ...process.env, FAKE_HUB_LOGIN_CONFIG_PATH_FILE: configPathFile,
      DOCKER_HOST: 'tcp://invalid:2376', DOCKER_CONTEXT: 'unrelated', DOCKER_TLS: '1',
      DOCKER_TLS_VERIFY: '1', DOCKER_CERT_PATH: '/unrelated'
    },
    openBrowser: async (value) => { url = value; },
    login: async (username, secret) => {
      assert.equal(username, 'alice');
      assert.equal(secret, 'fixture-token');
      return username;
    },
    logout: () => { throw new Error('Unexpected logout'); }
  });
  await service.start(1, (event) => {
    if (event.type === 'code') {
      assert.equal(event.code, 'TEST-1234');
      temporaryConfig = fs.readFileSync(configPathFile, 'utf8');
    }
    if (event.type === 'complete') account = event.account;
    if (event.type === 'error') error = event.detail;
  });
  await waitFor(() => !!temporaryConfig);
  const config = fs.readFileSync(path.join(temporaryConfig, 'config.json'), 'utf8');
  assert.doesNotMatch(config, /fixture-token|fixture-access-token|fixture-refresh-token/);
  await waitFor(() => !!account || !!error);
  assert.equal(error, '');
  assert.equal(account, 'alice');
  assert.equal(url, 'https://login.docker.com/activate?user_code=TEST-1234');
  assert.equal(fs.existsSync(temporaryConfig), false);
});

test('cancels a browser login and reports unsupported CLI fallback', async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-login-test-'));
  const executable = path.join(directory, 'docker');
  fs.copyFileSync(fixture, executable);
  fs.chmodSync(executable, 0o700);
  t.after(() => { fs.unlinkSync(executable); fs.rmdirSync(directory); });
  let code = '';
  let events = 0;
  let loggedOut = false;
  const cancelled = createHubLoginService({
    helperPath: helper, dockerExecutable: executable, executable: process.execPath,
    environment: { ...process.env, FAKE_HUB_LOGIN_MODE: 'cancel' },
    login: async () => { throw new Error('Cancelled login must not complete'); },
    logout: () => { loggedOut = true; }, openBrowser: async () => {}
  });
  await cancelled.start(7, (event) => { events++; if (event.type === 'code') code = event.code; });
  await waitFor(() => !!code);
  cancelled.cancel(7);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(loggedOut, true);
  assert.equal(events, 1);
  let failure = '';
  const failed = createHubLoginService({
    helperPath: helper, dockerExecutable: executable, executable: process.execPath,
    environment: { ...process.env, FAKE_HUB_LOGIN_MODE: 'fail' },
    login: async () => { throw new Error('Failed login must not complete'); },
    logout: () => {}, openBrowser: async () => {}
  });
  await failed.start(8, (event) => { if (event.type === 'error') failure = event.detail; });
  await waitFor(() => !!failure);
  assert.match(failure, /could not start browser login/);
});

test('cancellation prevents an in-flight Hub token exchange from restoring the session', async (t) => {
  const directory = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-login-test-'));
  const executable = path.join(directory, 'docker');
  fs.copyFileSync(fixture, executable);
  fs.chmodSync(executable, 0o700);
  t.after(() => { fs.unlinkSync(executable); fs.rmdirSync(directory); });
  let resolveLogin: ((account: string) => void) | undefined;
  let logouts = 0;
  let completed = false;
  const service = createHubLoginService({
    helperPath: helper, dockerExecutable: executable, executable: process.execPath,
    login: async () => new Promise((resolve) => { resolveLogin = resolve; }),
    logout: () => { logouts++; }, openBrowser: async () => {}
  });
  await service.start(4, (event) => { if (event.type === 'complete') completed = true; });
  await waitFor(() => !!resolveLogin);
  service.cancel(4);
  assert.ok(resolveLogin);
  resolveLogin('alice');
  await waitFor(() => logouts === 2);
  assert.equal(completed, false);
});
