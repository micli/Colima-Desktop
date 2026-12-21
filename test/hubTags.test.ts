// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeHubTags } from '../src/hubTags';
import { createHubService } from '../src/main/services/hubService';

test('places latest first and merges tags by update time, including sub-millisecond timestamps', () => {
  const result = mergeHubTags([
    { name: 'latest', lastUpdated: '2020-01-01T00:00:00Z' },
    { name: 'old', lastUpdated: '2023-01-01T00:00:00Z' },
    { name: 'missing-date', lastUpdated: null },
    { name: 'same-millisecond-early', lastUpdated: '2024-01-01T00:00:00.123456Z' }
  ], [
    { name: 'same-millisecond-late', lastUpdated: '2024-01-01T00:00:00.123457Z' },
    { name: 'old', lastUpdated: '2025-01-01T01:00:00+01:00' },
    { name: 'unknown-2', lastUpdated: null }
  ]);
  assert.deepEqual(result.map((tag) => tag.name), [
    'latest', 'old', 'same-millisecond-late', 'same-millisecond-early', 'missing-date', 'unknown-2'
  ]);
  assert.equal(result.find((tag) => tag.name === 'old')?.lastUpdated, '2025-01-01T01:00:00+01:00');
});

test('loads public Hub tag pages and checks latest without following response URLs', async () => {
  const requests: { url: URL; init?: RequestInit }[] = [];
  const request = async (value: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(value);
    requests.push({ url, init });
    if (url.pathname.endsWith('/latest')) {
      return Response.json({ name: 'latest', last_updated: '2020-01-01T00:00:00Z' });
    }
    return Response.json(url.searchParams.get('page') === '1' ? {
      count: 4, next: 'http://127.0.0.1/private', results: [
        { name: 'older', last_updated: '2022-01-01T00:00:00Z' },
        { name: 'newer', last_updated: '2024-01-01T00:00:00Z' }
      ]
    } : {
      count: 4, next: null, results: [{ name: 'oldest', last_updated: '2021-01-01T00:00:00Z' }]
    });
  };
  const hub = createHubService({ request });
  const first = await hub.listTags('nginx', 1);
  assert.deepEqual(first, {
    tags: [{ name: 'newer', lastUpdated: '2024-01-01T00:00:00Z' }, { name: 'older', lastUpdated: '2022-01-01T00:00:00Z' }],
    total: 4, hasMore: true, latestAvailable: true
  });
  assert.equal(requests[0]?.url.origin, 'https://hub.docker.com');
  assert.equal(requests[0]?.url.pathname, '/v2/namespaces/library/repositories/nginx/tags');
  assert.equal(requests[0]?.url.searchParams.get('page_size'), '100');
  assert.equal(requests[0]?.url.searchParams.get('ordering'), 'last_updated');
  assert.equal(requests[0]?.init?.credentials, 'omit');
  assert.equal(requests[0]?.init?.redirect, 'error');
  const second = await hub.listTags('nginx', 2);
  assert.equal(second.latestAvailable, null);
  assert.equal(second.hasMore, false);
  assert.ok(requests.every((item) => item.url.origin === 'https://hub.docker.com'));
  assert.equal(requests.filter((item) => item.url.pathname.endsWith('/latest')).length, 1);
});

test('handles missing latest, Hub errors, and invalid input explicitly', async () => {
  const calls: string[] = [];
  const missingLatest = createHubService({ request: async (url) => {
    calls.push(url);
    return url.endsWith('/latest') ? new Response(null, { status: 404 }) : Response.json({
      count: 1, next: null, results: [{ name: '1.0', last_updated: '2024-01-01T00:00:00Z' }]
    });
  } });
  assert.deepEqual(await missingLatest.listTags('team/app', 1), {
    tags: [{ name: '1.0', lastUpdated: '2024-01-01T00:00:00Z' }], total: 1, hasMore: false, latestAvailable: false
  });
  assert.match(calls[0] ?? '', /\/namespaces\/team\/repositories\/app\/tags/);
  const count = calls.length;
  await assert.rejects(missingLatest.listTags('../private', 1), /Invalid Docker Hub repository/);
  await assert.rejects(missingLatest.listTags('team/app', 0), /Invalid Docker Hub repository/);
  assert.equal(calls.length, count);
  await assert.rejects(createHubService({ request: async () => new Response(null, { status: 429 }) }).listTags('nginx', 1), /HTTP 429/);
  await assert.rejects(createHubService({ request: async () => Response.json({
    count: 1, next: null, results: [{ name: 'latest', last_updated: 'not-a-date' }]
  }) }).listTags('nginx', 1), /Invalid Docker Hub tag metadata/);
  await assert.rejects(createHubService({ request: async () => Response.json({
    count: 1, next: 'https://hub.docker.com/next', results: []
  }) }).listTags('nginx', 1), /Invalid Docker Hub tag list/);
  await assert.rejects(createHubService({ request: async () => new Response(' '.repeat(8 * 1024 * 1024 + 1)) }).listTags('nginx', 1), /response is too large/);
  await assert.rejects(createHubService({ request: async (url) => url.endsWith('/latest')
    ? new Response(null, { status: 500 })
    : Response.json({ count: 1, next: null, results: [{ name: '1.0', last_updated: '2024-01-01T00:00:00Z' }] })
  }).listTags('nginx', 1), /latest tag request failed: HTTP 500/);
});

test('does not request latest separately when it is already in the first page', async () => {
  let requests = 0;
  const hub = createHubService({ request: async () => {
    requests++;
    return Response.json({ count: 1, next: null, results: [{ name: 'latest', last_updated: '2024-01-01T00:00:00Z' }] });
  } });
  assert.equal((await hub.listTags('nginx', 1)).latestAvailable, true);
  assert.equal(requests, 1);
});

test('authenticates, searches private repositories, refreshes expired tokens and keeps credentials in the service', async () => {
  const requests: { url: URL; init?: RequestInit }[] = [];
  let logins = 0;
  const hub = createHubService({ request: async (value, init) => {
    const url = new URL(value);
    requests.push({ url, init });
    if (url.pathname === '/v2/auth/token') {
      logins++;
      assert.deepEqual(JSON.parse(String(init?.body)), { identifier: 'alice', secret: 'fixture-token' });
      return Response.json({ access_token: `access-${logins}` });
    }
    const authorization = (init?.headers as Record<string, string>).Authorization;
    if (authorization === 'Bearer access-1') return new Response(null, { status: 401 });
    assert.equal(authorization, 'Bearer access-2');
    if (url.pathname.endsWith('/tags')) return Response.json({
      count: 1, next: null, results: [{ name: 'latest', last_updated: null }]
    });
    return Response.json({
      count: 2, next: 'https://other.invalid/private', results: [
        { namespace: 'alice', name: 'private-app', is_private: true, description: null }
      ]
    });
  } });
  assert.equal(hub.account(), null);
  assert.equal(await hub.login('alice', 'fixture-token'), 'alice');
  assert.equal(hub.account(), 'alice');
  assert.deepEqual(await hub.listRepositories('private', 1), {
    repositories: [{ name: 'alice/private-app', private: true, description: '' }],
    total: 2, hasMore: true
  });
  assert.equal(logins, 2);
  const listing = requests.find((entry) => entry.url.searchParams.get('name') === 'private');
  assert.equal(listing?.url.pathname, '/v2/namespaces/alice/repositories');
  assert.equal(listing?.url.searchParams.get('page_size'), '100');
  assert.ok(requests.every(({ url, init }) => url.origin === 'https://hub.docker.com' && init?.redirect === 'error'));
  assert.deepEqual((await hub.listMyTags('alice/private-app', 1)).tags, [{ name: 'latest', lastUpdated: null }]);
  assert.deepEqual(hub.credentials('alice/private-app'), {
    username: 'alice', password: 'fixture-token', serveraddress: 'https://index.docker.io/v1/'
  });
  await assert.rejects(hub.listMyTags('someone/private-app', 1), /Invalid Docker Hub repository/);
  assert.throws(() => hub.credentials('someone/private-app'), /Invalid Docker Hub repository/);
  await assert.rejects(hub.listRepositories('', 0), /Invalid Docker Hub repository search/);
  hub.logout();
  assert.equal(hub.account(), null);
  await assert.rejects(hub.listRepositories('', 1), /Sign in/);
});

test('does not complete a stale login after sign-out and reports authentication errors without the secret', async () => {
  let finish: ((response: Response) => void) | undefined;
  const hub = createHubService({ request: () => new Promise((resolve) => { finish = resolve; }) });
  const login = hub.login('alice', 'fixture-secret');
  hub.logout();
  assert.ok(finish);
  finish(Response.json({ access_token: 'fixture-access' }));
  await assert.rejects(login, /session changed/);
  assert.equal(hub.account(), null);
  await assert.rejects(hub.login('../bad', 'fixture-secret'), /Invalid Docker ID/);
  const failed = createHubService({ request: async () => { throw new Error('fixture-secret'); } });
  await assert.rejects(failed.login('alice', 'fixture-secret'), (error: Error) =>
    error.message === 'Docker Hub network request failed' && !error.message.includes('fixture-secret'));
  const denied = createHubService({ request: async () => new Response(null, { status: 401 }) });
  await assert.rejects(denied.login('alice', 'fixture-secret'), /HTTP 401/);
});

test('discards repository responses that finish after sign-out', async () => {
  let finish: ((response: Response) => void) | undefined;
  const hub = createHubService({ request: (url) => url.endsWith('/v2/auth/token')
    ? Promise.resolve(Response.json({ access_token: 'fixture-access' }))
    : new Promise((resolve) => { finish = resolve; }) });
  await hub.login('alice', 'fixture-secret');
  const listing = hub.listRepositories('', 1);
  hub.logout();
  assert.ok(finish);
  finish(Response.json({ count: 0, next: null, results: [] }));
  await assert.rejects(listing, /session changed/);
});
