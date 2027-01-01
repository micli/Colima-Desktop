// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { validHubRepository, validImageTag, validateHubQuery } from '../../containerCreation';
import { mergeHubTags } from '../../hubTags';
import type { HubImage, HubRepositoryPage, HubTag, HubTagPage } from '../../types';

const pageSize = 100;
const maxResponseSize = 8 * 1024 * 1024;

interface HubSessionStore {
  save(username: string, secret: string): void;
  clear(): void;
}

interface HubServiceOptions {
  request?: (url: string, init?: RequestInit) => Promise<Response>;
  sessions?: HubSessionStore;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function json(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('Docker Hub response has no body');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxResponseSize) {
        await reader.cancel();
        throw new Error('Docker Hub response is too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('Invalid Docker Hub JSON response');
  }
}

function parseTag(value: unknown): HubTag {
  if (!record(value) || typeof value.name !== 'string' || !validImageTag(value.name) ||
      (value.last_updated !== null && (typeof value.last_updated !== 'string' || !Number.isFinite(Date.parse(value.last_updated))))) {
    throw new Error('Invalid Docker Hub tag metadata');
  }
  return { name: value.name, lastUpdated: value.last_updated };
}

export function createHubService({ request = fetch, sessions }: HubServiceOptions = {}) {
  let session: { username: string; secret: string; accessToken: string } | null = null;
  let revision = 0;

  async function send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await request(url, init);
    } catch {
      throw new Error('Docker Hub network request failed');
    }
  }

  async function authenticate(username: string, secret: string): Promise<string> {
    const response = await send('https://hub.docker.com/v2/auth/token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: username, secret }),
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000)
    });
    if (!response.ok) throw new Error(`Docker Hub authentication failed: HTTP ${response.status}`);
    const data = await json(response);
    if (!record(data) || typeof data.access_token !== 'string' || !data.access_token ||
        data.access_token.length > 16384 || /[\r\n]/.test(data.access_token)) {
      throw new Error('Invalid Docker Hub authentication response');
    }
    return data.access_token;
  }

  function currentSession() {
    if (!session) throw new Error('Sign in to Docker Hub first');
    return session;
  }

  function registryCredentials(current: ReturnType<typeof currentSession>) {
    return { username: current.username, password: current.secret, serveraddress: 'https://index.docker.io/v1/' };
  }

  async function get(url: string, authenticated = false): Promise<Response> {
    const current = authenticated ? currentSession() : null;
    const getResponse = (accessToken?: string) => send(url, {
      headers: { Accept: 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000)
    });
    let response = await getResponse(current?.accessToken);
    if (current && session !== current) throw new Error('Docker Hub session changed');
    if (current && response.status === 401) {
      const accessToken = await authenticate(current.username, current.secret);
      if (session !== current) throw new Error('Docker Hub session changed');
      current.accessToken = accessToken;
      response = await getResponse(accessToken);
      if (session !== current) throw new Error('Docker Hub session changed');
    }
    return response;
  }

  async function listTags(repository: unknown, page: unknown, authenticated: boolean): Promise<HubTagPage> {
    if (typeof repository !== 'string' || !validHubRepository(repository) ||
        typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1 || page > 100_000) {
      throw new Error('Invalid Docker Hub repository or page');
    }
    const current = authenticated ? currentSession() : null;
    const parts = repository.split('/');
    const namespace = parts.length === 1 ? 'library' : parts[0];
    const name = parts.length === 1 ? parts[0] : parts[1];
    if (!namespace || !name || current && namespace !== current.username) throw new Error('Invalid Docker Hub repository');
    const base = `https://hub.docker.com/v2/namespaces/${encodeURIComponent(namespace)}/repositories/${encodeURIComponent(name)}/tags`;
    const params = new URLSearchParams({ page: String(page), page_size: String(pageSize), ordering: 'last_updated' });
    const response = await get(`${base}?${params}`, authenticated);
    if (!response.ok) throw new Error(`Docker Hub tags request failed: HTTP ${response.status}`);
    const data = await json(response);
    if (!record(data) || !Array.isArray(data.results) || data.results.length > pageSize ||
        typeof data.count !== 'number' || !Number.isSafeInteger(data.count) || data.count < 0 ||
        (data.next !== null && (typeof data.next !== 'string' || !data.next || data.results.length === 0))) {
      throw new Error('Invalid Docker Hub tag list');
    }
    const tags = mergeHubTags([], data.results.map(parseTag));
    let latestAvailable: boolean | null = null;
    if (page === 1) {
      latestAvailable = tags.some((tag) => tag.name === 'latest');
      if (!latestAvailable) {
        const latest = await get(`${base}/latest`, authenticated);
        if (latest.status === 404) latestAvailable = false;
        else {
          if (!latest.ok) throw new Error(`Docker Hub latest tag request failed: HTTP ${latest.status}`);
          if (parseTag(await json(latest)).name !== 'latest') throw new Error('Invalid Docker Hub latest tag');
          latestAvailable = true;
        }
      }
    }
    if (current && session !== current) throw new Error('Docker Hub session changed');
    return { tags, total: data.count, hasMore: data.next !== null, latestAvailable };
  }

  return {
    async searchImages(value: unknown): Promise<HubImage[]> {
      const query = validateHubQuery(value);
      const params = new URLSearchParams({ query, page_size: '25' });
      const response = await get(`https://hub.docker.com/v2/search/repositories/?${params}`);
      if (!response.ok) throw new Error(`Docker Hub search failed: HTTP ${response.status}`);
      const data = await json(response);
      if (!record(data) || !Array.isArray(data.results) || data.results.length > 25) throw new Error('Invalid Docker Hub search response');
      return data.results.map((item: unknown) => {
        if (!record(item) || typeof item.repo_name !== 'string' || !validHubRepository(item.repo_name)) {
          throw new Error('Invalid Docker Hub image search result');
        }
        return {
          name: item.repo_name, description: typeof item.short_description === 'string' ? item.short_description : '',
          official: item.is_official === true,
          stars: typeof item.star_count === 'number' && Number.isSafeInteger(item.star_count) && item.star_count >= 0 ? item.star_count : null
        };
      });
    },

    account(): string | null {
      return session?.username ?? null;
    },

    async login(username: unknown, secret: unknown): Promise<string> {
      if (typeof username !== 'string' || !validHubRepository(username) || username.includes('/') ||
          typeof secret !== 'string' || !secret || secret.length > 4096 || /[\r\n]/.test(secret)) {
        throw new Error('Invalid Docker ID or personal access token');
      }
      const current = ++revision;
      const accessToken = await authenticate(username, secret);
      if (current !== revision) throw new Error('Docker Hub session changed');
      session = { username, secret, accessToken };
      try {
        sessions?.save(username, secret);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown error';
        console.error('Unable to save Docker Hub session:', message.replaceAll(secret, '[redacted]'));
      }
      return username;
    },

    logout(forget = true): void {
      revision++;
      session = null;
      if (!forget) return;
      try {
        sessions?.clear();
      } catch (error) {
        console.error('Unable to forget Docker Hub session:', error instanceof Error ? error.message : 'unknown error');
      }
    },

    credentials(repository: unknown): { username: string; password: string; serveraddress: string } {
      const current = currentSession();
      if (typeof repository !== 'string' || !validHubRepository(repository) ||
          !repository.startsWith(`${current.username}/`)) throw new Error('Invalid Docker Hub repository');
      return registryCredentials(current);
    },

    pushCredentials() {
      return session ? registryCredentials(session) : null;
    },

    async listRepositories(query: unknown, page: unknown): Promise<HubRepositoryPage> {
      const current = currentSession();
      if (typeof query !== 'string' || query.length > 128 || /[\r\n]/.test(query) ||
          typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1 || page > 100_000) {
        throw new Error('Invalid Docker Hub repository search or page');
      }
      const params = new URLSearchParams({ page: String(page), page_size: String(pageSize), ordering: 'name' });
      if (query) params.set('name', query);
      const response = await get(`https://hub.docker.com/v2/namespaces/${encodeURIComponent(current.username)}/repositories?${params}`, true);
      if (!response.ok) throw new Error(`Docker Hub repositories request failed: HTTP ${response.status}`);
      const data = await json(response);
      if (!record(data) || !Array.isArray(data.results) || data.results.length > pageSize ||
          typeof data.count !== 'number' || !Number.isSafeInteger(data.count) || data.count < 0 ||
          (data.next !== null && (typeof data.next !== 'string' || !data.next || data.results.length === 0))) {
        throw new Error('Invalid Docker Hub repository list');
      }
      const repositories = data.results.map((item: unknown) => {
        if (!record(item) || item.namespace !== current.username || typeof item.name !== 'string' ||
            !validHubRepository(`${current.username}/${item.name}`) || typeof item.is_private !== 'boolean' ||
            (item.description !== null && typeof item.description !== 'string')) throw new Error('Invalid Docker Hub repository metadata');
        return { name: `${current.username}/${item.name}`, description: item.description ?? '', private: item.is_private };
      });
      if (session !== current) throw new Error('Docker Hub session changed');
      return { repositories, total: data.count, hasMore: data.next !== null };
    },

    listMyTags(repository: unknown, page: unknown): Promise<HubTagPage> {
      return listTags(repository, page, true);
    },

    listTags(repository: unknown, page: unknown): Promise<HubTagPage> {
      return listTags(repository, page, false);
    }
  };
}
