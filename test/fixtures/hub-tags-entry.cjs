// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const path = require('node:path');
const fs = require('node:fs');
const { app, net, shell } = require('electron');
if (process.env.COLIMA_TEST_DISABLE_SINGLE_INSTANCE === '1') app.requestSingleInstanceLock = () => true;
if (process.env.FAKE_HUB_BROWSER_LOG) {
  shell.openExternal = async (url) => { fs.writeFileSync(process.env.FAKE_HUB_BROWSER_LOG, url); };
}
const originalFetch = net.fetch.bind(net);
let busyboxRequests = 0;
let nginxSecondPageRequests = 0;

function hubAccessToken(username) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    'https://hub.docker.com': { username },
    iss: 'https://login.docker.com/',
    aud: 'https://hub.docker.com',
    exp: Math.floor(Date.now() / 1000) + 3600
  })}.${encode('sig')}`;
}

let deviceAccessToken = '';

function header(init, name) {
  const headers = init?.headers;
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || headers.get(name.toLowerCase()) || '';
  const value = headers[name] ?? headers[name.toLowerCase()];
  return typeof value === 'string' ? value : '';
}

net.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.origin === 'https://login.docker.com') {
    const body = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    if (url.pathname === '/oauth/device/code' && body.get('client_id') === 'L4v0dmlNBpYUjGGab0C2JtgTgXr1Qz4d') {
      return Response.json({
        device_code: 'device-code-secret-value',
        user_code: 'TEST-1234',
        verification_uri_complete: 'https://login.docker.com/activate?user_code=TEST-1234',
        expires_in: 600,
        interval: 1
      });
    }
    if (url.pathname === '/oauth/token' && body.get('device_code') === 'device-code-secret-value') {
      deviceAccessToken = hubAccessToken('alice');
      return Response.json({ access_token: deviceAccessToken, token_type: 'Bearer', expires_in: 3600 });
    }
    return new Response(null, { status: 404 });
  }
  if (url.origin !== 'https://hub.docker.com') return originalFetch(input, init);
  if (url.pathname === '/v2/access-tokens/desktop-generate') {
    return header(init, 'Authorization') === `Bearer ${deviceAccessToken}`
      ? Response.json({ data: { token: 'fixture-token' } }, { status: 201 })
      : new Response(null, { status: 401 });
  }
  if (url.pathname === '/v2/search/repositories/') return Response.json({
    results: url.searchParams.get('query') === 'nginx'
      ? [{ repo_name: 'nginx', short_description: 'Nginx search fixture', is_official: true, star_count: 99 }] : []
  });
  if (url.pathname === '/v2/auth/token') {
    const body = JSON.parse(String(init?.body));
    return body.identifier === 'alice' && body.secret === 'fixture-token'
      ? Response.json({ access_token: 'fixture-access' })
      : new Response(null, { status: 401 });
  }
  if (url.pathname.startsWith('/v2/namespaces/alice/repositories')) {
    if (init?.headers?.Authorization !== 'Bearer fixture-access') return new Response(null, { status: 401 });
    const page = Number(url.searchParams.get('page') || '1');
    if (url.pathname.endsWith('/tags')) return Response.json({
      count: 2, next: page === 1 ? 'https://hub.docker.com/unused' : null,
      results: [{ name: page === 1 ? 'latest' : 'v1', last_updated: '2025-01-01T00:00:00Z' }]
    });
    if (url.searchParams.get('name') === 'missing') return Response.json({ count: 0, next: null, results: [] });
    return Response.json({
      count: 2, next: page === 1 ? 'https://hub.docker.com/unused' : null,
      results: [{ namespace: 'alice', name: page === 1 ? 'private-app' : 'second-app', is_private: true, description: 'Private fixture' }]
    });
  }
  if (!url.pathname.startsWith('/v2/namespaces/library/repositories/')) return new Response(null, { status: 404 });
  const parts = url.pathname.split('/');
  const repository = parts[5];
  const latest = parts.at(-1) === 'latest';
  const page = Number(url.searchParams.get('page') || '1');
  if (repository === 'slow') await new Promise((resolve) => setTimeout(resolve, 300));
  if (repository === 'alpine' && latest) return new Response(null, { status: 404 });
  if (repository === 'busybox' && !latest && busyboxRequests++ === 0) return new Response(null, { status: 429 });
  if (repository === 'nginx' && page === 2 && nginxSecondPageRequests++ === 0) return new Response(null, { status: 429 });
  if (latest) return Response.json({ name: 'latest', last_updated: '2020-01-01T00:00:00Z' });
  if (repository === 'nginx') {
    return Response.json(page === 1 ? {
      count: 5, next: 'https://hub.docker.com/unused', results: [
        { name: '1.25', last_updated: '2025-01-01T00:00:00Z' },
        { name: 'latest', last_updated: '2020-01-01T00:00:00Z' },
        { name: '1.27', last_updated: '2026-01-01T00:00:00Z' }
      ]
    } : {
      count: 5, next: null, results: [
        { name: '1.24', last_updated: '2023-01-01T00:00:00Z' },
        { name: '1.26', last_updated: '2025-06-01T00:00:00Z' }
      ]
    });
  }
  if (repository === 'alpine') return Response.json({
    count: 2, next: null, results: [
      { name: '3.18', last_updated: '2024-01-01T00:00:00Z' },
      { name: '3.20', last_updated: '2026-01-01T00:00:00Z' }
    ]
  });
  if (repository === 'busybox' || repository === 'slow') return Response.json({
    count: 1, next: null, results: [{ name: 'latest', last_updated: '2025-01-01T00:00:00Z' }]
  });
  return new Response(null, { status: 404 });
};

require(process.env.COLIMA_TEST_MAIN_ENTRY || path.join(process.cwd(), 'out', 'main', 'index.js'));
