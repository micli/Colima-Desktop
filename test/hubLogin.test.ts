// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHubLoginService } from '../src/main/services/hubLoginService';

const clientId = 'L4v0dmlNBpYUjGGab0C2JtgTgXr1Qz4d';
const deviceCode = 'device-code-secret-value';
const pat = 'fixture-pat-value';

function accessToken(username = 'alice', patch: Record<string, unknown> = {}, exp = 2_000_000_000) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const payload = {
    'https://hub.docker.com': { username },
    iss: 'https://login.docker.com/',
    aud: 'https://hub.docker.com',
    exp,
    ...patch
  };
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(payload)}.${encode('sig')}`;
}

function deviceResponse(patch: Record<string, unknown> = {}) {
  return Response.json({
    device_code: deviceCode,
    user_code: 'TEST-1234',
    verification_uri_complete: 'https://evil.example/activate?user_code=TEST-1234',
    expires_in: 600,
    interval: 1,
    ...patch
  });
}

interface HarnessOptions {
  tokenResponses?: Array<Response | ((url: URL) => Response)>;
  patResponse?: Response;
  login?: (username: string, secret: string) => Promise<string>;
  openBrowser?: (url: string) => Promise<void>;
  expiresIn?: number;
}

function harness(options: HarnessOptions = {}) {
  const requests: Array<{ url: URL; init: RequestInit }> = [];
  const events: Array<{ type: string; code?: string; account?: string; detail?: string }> = [];
  let current = 1_000_000;
  let logouts = 0;
  let loginCalls: Array<{ username: string; secret: string }> = [];
  let tokenIndex = 0;
  const service = createHubLoginService({
    now: () => current,
    sleep: async (ms) => { current += ms; },
    request: async (url, init) => {
      const parsed = new URL(url);
      requests.push({ url: parsed, init: init ?? {} });
      assert.equal(init?.credentials, 'omit');
      assert.equal(init?.redirect, 'error');
      if (parsed.origin === 'https://login.docker.com' && parsed.pathname === '/oauth/device/code') return deviceResponse();
      if (parsed.origin === 'https://login.docker.com' && parsed.pathname === '/oauth/token') {
        const next = options.tokenResponses?.[tokenIndex++] ?? Response.json({ access_token: accessToken() });
        return typeof next === 'function' ? next(parsed) : next;
      }
      if (parsed.origin === 'https://hub.docker.com' && parsed.pathname === '/v2/access-tokens/desktop-generate') {
        return options.patResponse ?? Response.json({ data: { token: pat } }, { status: 201 });
      }
      return new Response(null, { status: 404 });
    },
    login: options.login ?? (async (username, secret) => {
      loginCalls.push({ username, secret });
      return username;
    }),
    logout: () => { logouts++; },
    openBrowser: options.openBrowser ?? (async () => {})
  });
  return {
    service, requests, events, loginCalls: () => loginCalls, logouts: () => logouts,
    now: () => current,
    start: (owner = 1) => service.start(owner, (event) => events.push(event))
  };
}

async function waitFor(check: () => boolean) {
  const end = Date.now() + 2_000;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for Docker Hub login');
}

test('exchanges a device code for a personal access token without using the Docker CLI', async () => {
  const opened: string[] = [];
  let sawCodeBeforeBrowser = false;
  let flowEvents: Array<{ type: string }> = [];
  const flow = harness({
    openBrowser: async (url) => {
      sawCodeBeforeBrowser = flowEvents.at(-1)?.type === 'code';
      opened.push(url);
    }
  });
  flowEvents = flow.events;
  await flow.start();
  await waitFor(() => flow.events.some((event) => event.type === 'complete') || flow.events.some((event) => event.type === 'error'));
  assert.equal(sawCodeBeforeBrowser, true);
  assert.deepEqual(flow.events, [
    { type: 'code', code: 'TEST-1234' },
    { type: 'complete', account: 'alice' }
  ]);
  assert.deepEqual(opened, ['https://login.docker.com/activate?user_code=TEST-1234']);
  assert.equal(flow.loginCalls()[0]?.username, 'alice');
  assert.equal(flow.loginCalls()[0]?.secret, pat);
  assert.notEqual(flow.loginCalls()[0]?.secret, accessToken());
  const device = flow.requests.find((item) => item.url.pathname === '/oauth/device/code');
  const token = flow.requests.find((item) => item.url.pathname === '/oauth/token');
  const generated = flow.requests.find((item) => item.url.pathname === '/v2/access-tokens/desktop-generate');
  assert.equal(device?.url.origin, 'https://login.docker.com');
  assert.equal(device?.init.method, 'POST');
  const deviceBody = new URLSearchParams(String(device?.init.body));
  assert.equal(deviceBody.get('client_id'), clientId);
  assert.equal(deviceBody.get('audience'), 'https://hub.docker.com');
  assert.equal(deviceBody.get('scope'), 'openid offline_access');
  assert.equal(token?.url.search, '');
  assert.equal(new URLSearchParams(String(token?.init.body)).get('device_code'), deviceCode);
  assert.equal(new URLSearchParams(String(token?.init.body)).get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
  assert.equal(generated?.init.method, 'POST');
  assert.equal((generated?.init.headers as Record<string, string>).Authorization, `Bearer ${accessToken()}`);
  assert.equal(generated?.init.body, undefined);
  assert.ok(flow.requests.every((item) => item.url.origin === 'https://login.docker.com' || item.url.origin === 'https://hub.docker.com'));
  flow.service.cancel(1);
  assert.equal(flow.logouts(), 0);
});

test('opens the official activation page even when the device response names another URL', async () => {
  let opened = '';
  const flow = harness({ openBrowser: async (url) => { opened = url; } });
  await flow.start();
  await waitFor(() => flow.events.some((event) => event.type === 'code'));
  assert.equal(opened, 'https://login.docker.com/activate?user_code=TEST-1234');
  assert.doesNotMatch(opened, /evil\.example/);
});

test('waits out authorization_pending and slows down when asked', async () => {
  const sleeps: number[] = [];
  let current = 1_000_000;
  let polls = 0;
  const events: Array<{ type: string; detail?: string; account?: string }> = [];
  const service = createHubLoginService({
    now: () => current,
    sleep: async (ms) => { sleeps.push(ms); current += ms; },
    request: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/oauth/device/code') return deviceResponse();
      if (parsed.pathname === '/oauth/token') {
        polls++;
        if (polls === 1) return Response.json({ error: 'authorization_pending', error_description: deviceCode }, { status: 403 });
        if (polls === 2) return Response.json({ error: 'slow_down' }, { status: 429 });
        return Response.json({ access_token: accessToken() });
      }
      return Response.json({ data: { token: pat } }, { status: 201 });
    },
    login: async (username) => username,
    logout: () => {},
    openBrowser: async () => {}
  });
  await service.start(1, (event) => events.push(event));
  await waitFor(() => events.some((event) => event.type === 'complete'));
  assert.deepEqual(sleeps, [1000, 1000, 6000]);
  assert.equal(events.find((event) => event.type === 'error'), undefined);
  assert.equal(JSON.stringify(events).includes(deviceCode), false);
});

test('cancels polling and an in-flight token exchange without restoring the session', async () => {
  let releaseLogin: ((account: string) => void) | undefined;
  let logouts = 0;
  const events: Array<{ type: string }> = [];
  let current = 1_000_000;
  let pendingService: ReturnType<typeof createHubLoginService> | undefined;
  pendingService = createHubLoginService({
    now: () => current,
    sleep: async () => { pendingService?.cancel(3); },
    request: async (url) => new URL(url).pathname === '/oauth/device/code' ? deviceResponse() : new Response(null, { status: 500 }),
    login: async () => { throw new Error('Cancelled login must not exchange a token'); },
    logout: () => { logouts++; },
    openBrowser: async () => {}
  });
  const pendingEvents: Array<{ type: string }> = [];
  await pendingService.start(3, (event) => pendingEvents.push(event));
  await waitFor(() => logouts === 1);
  assert.deepEqual(pendingEvents, [{ type: 'code', code: 'TEST-1234' }]);

  const service = createHubLoginService({
    now: () => current,
    sleep: async (ms) => { current += ms; },
    request: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/oauth/device/code') return deviceResponse();
      if (parsed.pathname === '/oauth/token') return Response.json({ access_token: accessToken() });
      return Response.json({ data: { token: pat } }, { status: 201 });
    },
    login: () => new Promise((resolve) => { releaseLogin = resolve; }),
    logout: () => { logouts++; },
    openBrowser: async () => {}
  });
  await service.start(4, (event) => events.push(event));
  await waitFor(() => !!releaseLogin);
  service.cancel(4);
  service.cancel(99);
  assert.equal(logouts, 2);
  assert.ok(releaseLogin);
  releaseLogin('alice');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(events.some((event) => event.type === 'complete' || event.type === 'error'), false);
});

test('reports denied, expired, timed out, and rejected device responses without leaking secrets', async () => {
  const denied = harness({ tokenResponses: [Response.json({ error: 'access_denied', error_description: deviceCode }, { status: 403 })] });
  await denied.start();
  await waitFor(() => denied.events.some((event) => event.type === 'error'));
  assert.equal(denied.events.at(-1)?.detail, 'Docker Hub sign-in was denied');
  assert.equal(denied.loginCalls().length, 0);
  assert.equal(JSON.stringify(denied.events).includes(deviceCode), false);

  const expired = harness({ tokenResponses: [Response.json({ error: 'expired_token' })] });
  await expired.start();
  await waitFor(() => expired.events.some((event) => event.detail === 'Docker Hub sign-in expired'));

  let current = 1_000_000;
  const timed = createHubLoginService({
    now: () => current,
    sleep: async (ms) => { current += ms; },
    request: async (url) => new URL(url).pathname === '/oauth/device/code'
      ? deviceResponse({ expires_in: 2, interval: 1 })
      : Response.json({ error: 'authorization_pending' }, { status: 403 }),
    login: async () => { throw new Error('Timed out login must not complete'); },
    logout: () => {},
    openBrowser: async () => {}
  });
  let timeout = '';
  await timed.start(1, (event) => { if (event.type === 'error') timeout = event.detail; });
  await waitFor(() => timeout === 'Docker Hub login timed out');

  const invalid = harness();
  invalid.requests.length = 0;
  await assert.rejects(createHubLoginService({
    request: async () => deviceResponse({ user_code: '<script>' }),
    login: async () => { throw new Error('Invalid code must not sign in'); },
    logout: () => {},
    openBrowser: async () => { throw new Error('Browser must not open'); }
  }).start(1, () => {}), /could not start browser sign-in/);
});

test('rejects a bad access token before creating a personal access token and redacts secrets', async () => {
  const bad = harness({ tokenResponses: [Response.json({ access_token: accessToken('alice', { iss: 'https://evil.example/' }) })] });
  await bad.start();
  await waitFor(() => bad.events.some((event) => event.type === 'error'));
  assert.equal(bad.events.at(-1)?.detail, 'Invalid Docker Hub access token');
  assert.equal(bad.requests.some((item) => item.url.pathname === '/v2/access-tokens/desktop-generate'), false);

  const token = accessToken();
  const leaked = harness({
    login: async () => { throw new Error(`exchange failed ${token} ${pat} ${deviceCode}`); }
  });
  await leaked.start();
  await waitFor(() => leaked.events.some((event) => event.type === 'error'));
  const detail = leaked.events.at(-1)?.detail ?? '';
  assert.match(detail, /\[redacted\]/);
  assert.equal(detail.includes(token), false);
  assert.equal(detail.includes(pat), false);
  assert.equal(detail.includes(deviceCode), false);
});

test('stops when the browser cannot open and does not poll for a token', async () => {
  const flow = harness({ openBrowser: async () => { throw new Error('no browser'); } });
  await flow.start();
  await waitFor(() => flow.events.some((event) => event.type === 'error'));
  assert.equal(flow.events.at(-1)?.detail, 'Unable to open the browser');
  assert.equal(flow.requests.some((item) => item.url.pathname === '/oauth/token'), false);

  let release: (() => void) | undefined;
  let current = 1_000_000;
  const busy = createHubLoginService({
    now: () => current,
    sleep: () => new Promise((resolve) => { release = resolve; }),
    request: async (url) => new URL(url).pathname === '/oauth/device/code' ? deviceResponse() : Response.json({ access_token: accessToken() }),
    login: async (username) => username,
    logout: () => {},
    openBrowser: async () => {}
  });
  await busy.start(8, () => {});
  await assert.rejects(busy.start(8, () => {}), /already in progress/);
  assert.ok(release);
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
});

test('does not follow an oversized or non-token Hub response', async () => {
  const huge = createHubLoginService({
    request: async () => new Response(' '.repeat(65_537)),
    login: async () => { throw new Error('Oversized response must not sign in'); },
    logout: () => {},
    openBrowser: async () => {}
  });
  await assert.rejects(huge.start(1, () => {}), /too large/);

  const missing = harness({ patResponse: Response.json({ data: { token: 'line\nbreak' } }, { status: 201 }) });
  await missing.start();
  await waitFor(() => missing.events.some((event) => event.detail === 'Docker Hub did not issue an access token'));
  assert.equal(missing.loginCalls().length, 0);
});
