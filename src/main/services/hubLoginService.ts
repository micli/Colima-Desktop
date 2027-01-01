// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Docker Hub browser sign-in. The main process runs Docker's public device-code
// flow itself, then exchanges the access token for a registry token and hands
// that to the existing Hub session. It does not start the Docker CLI, register
// a custom protocol, or write the user's Docker configuration. The exchange is
// HTTPS only, so Windows does not need a PTY, a credential helper, or WSL.
import { validHubRepository } from '../../containerCreation';

type Event = { type: 'code'; code: string } | { type: 'complete'; account: string } | { type: 'error'; detail: string };

interface Options {
  login(username: string, secret: string): Promise<string>;
  logout(): void;
  openBrowser(url: string): Promise<void>;
  request?: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

interface DeviceState {
  deviceCode: string;
  userCode: string;
  expiresIn: number;
  interval: number;
}

interface Run {
  owner: number;
  cancelled: boolean;
  abort: AbortController;
}

// Public device-code client published by docker/cli. It is not a secret and it
// is not Docker Desktop's private Auth0 application.
const deviceClientId = 'L4v0dmlNBpYUjGGab0C2JtgTgXr1Qz4d';
const tenant = 'https://login.docker.com';
const audience = 'https://hub.docker.com';
const maxBody = 65_536;
const requestTimeout = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

function activationUrl(code: string): string {
  const url = new URL('https://login.docker.com/activate');
  url.searchParams.set('user_code', code);
  return url.href;
}

function validDeviceCode(value: string): boolean {
  return value.length >= 16 && value.length <= 1024 && !/[\s\u0000-\u001f\u007f]/.test(value);
}

function validAccessToken(value: string): boolean {
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value) && value.length <= 16384;
}

function validPat(value: string): boolean {
  return value.length > 0 && value.length <= 4096 && !/[\r\n]/.test(value);
}

function redact(error: unknown, secrets: string[]): string {
  let text = error instanceof Error && error.message ? error.message : 'Docker Hub login failed';
  for (const secret of secrets) {
    if (secret.length >= 8) text = text.replaceAll(secret, '[redacted]');
  }
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

function parseDevice(value: unknown): DeviceState {
  if (!isRecord(value) || typeof value.user_code !== 'string' || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(value.user_code) ||
      typeof value.device_code !== 'string' || !validDeviceCode(value.device_code) || value.device_code === value.user_code ||
      typeof value.expires_in !== 'number' || !Number.isSafeInteger(value.expires_in) || value.expires_in < 1 ||
      typeof value.interval !== 'number' || !Number.isSafeInteger(value.interval) || value.interval < 1) {
    throw new Error('Docker Hub could not start browser sign-in');
  }
  return {
    deviceCode: value.device_code,
    userCode: value.user_code,
    expiresIn: Math.min(value.expires_in, 1800),
    interval: Math.min(value.interval, 60)
  };
}

function usernameFromAccessToken(token: string, now: number): string {
  const parts = token.split('.');
  if (!validAccessToken(token) || parts.length !== 3) throw new Error('Invalid Docker Hub access token');
  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(Buffer.from(parts[0] ?? '', 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    throw new Error('Invalid Docker Hub access token');
  }
  const claim = isRecord(payload) ? payload['https://hub.docker.com'] : null;
  const username = isRecord(claim) ? claim.username : null;
  const audienceClaim = isRecord(payload) ? payload.aud : null;
  const audienceMatches = audienceClaim === audience || (Array.isArray(audienceClaim) && audienceClaim.includes(audience));
  if (!isRecord(header) || header.alg !== 'RS256' || !isRecord(payload) || payload.iss !== 'https://login.docker.com/' ||
      !audienceMatches || typeof payload.exp !== 'number' || !Number.isSafeInteger(payload.exp) ||
      payload.exp * 1000 + 60_000 < now || typeof username !== 'string' || username.includes('/') ||
      !validHubRepository(username)) {
    throw new Error('Invalid Docker Hub access token');
  }
  return username;
}

export function createHubLoginService(options: Options) {
  const request = options.request ?? fetch;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  let active: Run | null = null;

  function cancel(owner: number) {
    if (!active || active.owner !== owner) return;
    const run = active;
    run.cancelled = true;
    run.abort.abort();
    if (active === run) active = null;
    options.logout();
  }

  async function send(run: Run, url: string, init: RequestInit): Promise<Response> {
    const timeout = AbortSignal.timeout(requestTimeout);
    try {
      return await request(url, {
        ...init,
        signal: AbortSignal.any([run.abort.signal, timeout]),
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer'
      });
    } catch {
      if (run.abort.signal.aborted) throw Object.assign(new Error('Docker Hub login canceled'), { name: 'AbortError' });
      if (timeout.aborted) throw new Error('Docker Hub login request timed out');
      throw new Error('Docker Hub login request failed');
    }
  }

  async function readJson(response: Response): Promise<unknown> {
    if (!response.body) throw new Error('Invalid Docker Hub login response');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBody) {
          await reader.cancel();
          throw new Error('Docker Hub login response is too large');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (error) {
      if (error instanceof Error && error.message === 'Docker Hub login response is too large') throw error;
      throw new Error('Invalid Docker Hub login response');
    }
  }

  async function requestDeviceCode(run: Run): Promise<DeviceState> {
    const response = await send(run, `${tenant}/oauth/device/code`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: deviceClientId, audience, scope: 'openid offline_access' }).toString()
    });
    if (response.status !== 200) throw new Error('Docker Hub could not start browser sign-in');
    return parseDevice(await readJson(response));
  }

  async function pollOnce(run: Run, deviceCode: string): Promise<{ type: 'pending' | 'slow' } | { type: 'token'; accessToken: string }> {
    const response = await send(run, `${tenant}/oauth/token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: deviceClientId,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: deviceCode
      }).toString()
    });
    const data = await readJson(response);
    if (!isRecord(data)) throw new Error('Invalid Docker Hub login response');
    if (typeof data.error === 'string' && data.error) {
      if (data.error === 'authorization_pending') return { type: 'pending' };
      if (data.error === 'slow_down') return { type: 'slow' };
      if (data.error === 'access_denied') throw new Error('Docker Hub sign-in was denied');
      if (data.error === 'expired_token') throw new Error('Docker Hub sign-in expired');
      throw new Error('Docker Hub sign-in failed');
    }
    if (response.status !== 200 || typeof data.access_token !== 'string' || !validAccessToken(data.access_token)) {
      throw new Error('Invalid Docker Hub access token');
    }
    return { type: 'token', accessToken: data.access_token };
  }

  async function pollForAccessToken(run: Run, state: DeviceState): Promise<string> {
    const deadline = now() + state.expiresIn * 1000;
    let interval = state.interval;
    while (now() < deadline) {
      await sleep(interval * 1000, run.abort.signal);
      if (run.cancelled || run.abort.signal.aborted) throw Object.assign(new Error('Docker Hub login canceled'), { name: 'AbortError' });
      const outcome = await pollOnce(run, state.deviceCode);
      if (outcome.type === 'token') return outcome.accessToken;
      if (outcome.type === 'slow') interval = Math.min(interval + 5, 60);
    }
    throw new Error('Docker Hub login timed out');
  }

  async function exchangeAccessToken(run: Run, accessToken: string): Promise<string> {
    const response = await send(run, `${audience}/v2/access-tokens/desktop-generate`, {
      method: 'POST',
      headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }
    });
    if (response.status !== 201) throw new Error('Docker Hub did not issue an access token');
    const data = await readJson(response);
    if (!isRecord(data) || !isRecord(data.data) || typeof data.data.token !== 'string' || !validPat(data.data.token)) {
      throw new Error('Docker Hub did not issue an access token');
    }
    return data.data.token;
  }

  async function finish(run: Run, state: DeviceState, emit: (event: Event) => void) {
    const secrets = [state.deviceCode];
    try {
      const accessToken = await pollForAccessToken(run, state);
      if (run.cancelled) return;
      secrets.push(accessToken);
      const username = usernameFromAccessToken(accessToken, now());
      const pat = await exchangeAccessToken(run, accessToken);
      if (run.cancelled) return;
      secrets.push(pat);
      const account = await options.login(username, pat);
      if (run.cancelled) return;
      emit({ type: 'complete', account });
    } catch (error) {
      if (!run.cancelled && !run.abort.signal.aborted) emit({ type: 'error', detail: redact(error, secrets) });
    } finally {
      if (active === run) active = null;
    }
  }

  async function start(owner: number, emit: (event: Event) => void): Promise<void> {
    if (active) throw new Error('Docker Hub login is already in progress');
    const run: Run = { owner, cancelled: false, abort: new AbortController() };
    active = run;
    let handedOff = false;
    try {
      const state = await requestDeviceCode(run);
      if (run.cancelled) return;
      emit({ type: 'code', code: state.userCode });
      try {
        await options.openBrowser(activationUrl(state.userCode));
      } catch {
        if (!run.cancelled) emit({ type: 'error', detail: 'Unable to open the browser' });
        return;
      }
      if (run.cancelled) return;
      handedOff = true;
      void finish(run, state, emit);
    } catch (error) {
      if (!run.cancelled) throw error;
    } finally {
      if (!handedOff && active === run) active = null;
    }
  }

  return { start, cancel };
}
