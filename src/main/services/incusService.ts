// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ContainerProperties, ContainerSummary, IncusImage } from '../../types';
import { taggedImageReference } from '../../imageReferences';
import { commandEnvironment } from './colimaService';

const project = 'default';
const responseLimit = 8 * 1024 * 1024;
const operationPath = /^\/1\.0\/operations\/[a-f0-9-]{36}$/;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Incus response object');
  return value as Record<string, unknown>;
}

function objects(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error('Invalid Incus list');
  return value.map(object);
}

function string(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new Error('Missing Incus response field');
  return value;
}

export function incusContainerName(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(value)) {
    throw new Error('Invalid Incus container name');
  }
  return value;
}

export async function incusShellCommand(socketPath: string, directory: string, name: unknown) {
  const id = incusContainerName(name);
  const remote = 'desktop-local';
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(directory, 'config.yml'), JSON.stringify({
    'default-remote': remote,
    remotes: { [remote]: { addr: `unix://${socketPath}`, protocol: 'incus', project } }
  }), { mode: 0o600 });
  return {
    file: 'incus', args: ['exec', '--project=default', '--mode=interactive', `${remote}:${id}`, '--', '/bin/sh'],
    env: { ...commandEnvironment(), INCUS_CONF: directory, INCUS_GLOBAL_CONF: path.join(directory, 'global') }
  };
}

function fingerprint(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('Invalid Incus image fingerprint');
  return value;
}

function containerState(status: unknown): string {
  switch (status) {
    case 'Running': return 'running';
    case 'Stopped': return 'exited';
    case 'Frozen': return 'paused';
    default: return string(status).toLowerCase();
  }
}

export function createIncusService(socketPath: string) {
  async function request(method: string, endpoint: string, data?: object, timeout = 15_000): Promise<Record<string, unknown>> {
    const body = data ? JSON.stringify(data) : undefined;
    const query = new URLSearchParams({ project });
    const [pathname, options] = endpoint.split('?');
    for (const [key, value] of new URLSearchParams(options)) query.set(key, value);
    return new Promise((resolve, reject) => {
      const req = http.request({
        socketPath, path: `${pathname}?${query}`, method, signal: AbortSignal.timeout(timeout),
        headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}
      }, (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > responseLimit) response.destroy(new Error('Incus response exceeds the 8 MiB limit'));
          else chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => {
          try {
            const result = object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            if ((response.statusCode ?? 500) >= 400 || result.type === 'error') {
              throw new Error(typeof result.error === 'string' && result.error ? result.error : `Incus HTTP ${response.statusCode}`);
            }
            if (result.type !== 'sync' && result.type !== 'async') throw new Error('Invalid Incus response type');
            resolve(result);
          } catch (error) {
            reject(error);
          }
        });
      });
      req.on('error', reject);
      req.end(body);
    });
  }

  async function write(method: string, endpoint: string, data?: object, seconds = 120): Promise<void> {
    const result = await request(method, endpoint, data);
    if (result.type === 'sync') return;
    const operation = string(result.operation);
    if (!operationPath.test(operation)) throw new Error('Invalid Incus operation path');
    const status = object((await request('GET', `${operation}/wait?timeout=${seconds}`, undefined, (seconds + 5) * 1000)).metadata);
    if (status.status_code !== 200) throw new Error(typeof status.err === 'string' && status.err ? status.err :
      'Incus operation did not complete successfully');
  }

  async function server() {
    const metadata = object((await request('GET', '/1.0')).metadata);
    const environment = object(metadata.environment);
    if (environment.server !== 'incus' || environment.project !== project) throw new Error('Unexpected Incus server or project');
    return { version: string(environment.server_version), oci: Array.isArray(metadata.api_extensions) && metadata.api_extensions.includes('instance_oci') };
  }

  async function instance(name: unknown) {
    const id = incusContainerName(name);
    const endpoint = `/1.0/instances/${encodeURIComponent(id)}`;
    const entry = object((await request('GET', endpoint)).metadata);
    if (entry.type !== 'container' || entry.name !== id || entry.project !== project) throw new Error('Only containers in the default Incus project can be managed');
    return { entry, endpoint };
  }

  async function listImages(): Promise<IncusImage[]> {
    const entries = objects((await request('GET', '/1.0/images?recursion=1')).metadata);
    return entries.filter((entry) => entry.type === 'container').map((entry) => {
      const properties = object(entry.properties);
      if (typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error('Invalid Incus image size');
      return {
        fingerprint: fingerprint(entry.fingerprint), aliases: objects(entry.aliases ?? []).map((alias) => string(alias.name)),
        description: typeof properties.description === 'string' ? properties.description : '',
        architecture: string(entry.architecture), size: entry.size, kind: properties.type === 'oci' ? 'oci' : 'system'
      };
    });
  }

  return {
    server,
    listImages,
    async listContainers(): Promise<ContainerSummary[]> {
      const entries = objects((await request('GET', '/1.0/instances?recursion=1')).metadata);
      return entries.filter((entry) => entry.type === 'container' && entry.project === project).map((entry) => {
        const name = incusContainerName(entry.name);
        const config = object(entry.config);
        return {
          name, id: name, state: containerState(entry.status), status: string(entry.status),
          image: typeof config['image.description'] === 'string' ? config['image.description'] : null,
          imageId: typeof config['volatile.base_image'] === 'string' ? config['volatile.base_image'] : '',
          imageAliases: [], namespace: null, project: null, startedAt: null, ports: []
        };
      });
    },
    async containerProperties(name: unknown): Promise<ContainerProperties> {
      const { entry } = await instance(name);
      const config = object(entry.expanded_config ?? entry.config);
      const devices = Object.entries(object(entry.expanded_devices ?? entry.devices)).map(([name, device]) => [name, object(device)] as const);
      const mounts = devices.filter(([, device]) => device.type === 'disk' && device.path !== '/').map(([name, device]) => ({
        name, type: device.pool ? 'volume' : 'bind', source: typeof device.source === 'string' ? device.source : '',
        destination: string(device.path), readOnly: device.readonly === 'true'
      }));
      return {
        image: typeof config['image.description'] === 'string' ? config['image.description'] : '',
        imageId: typeof config['volatile.base_image'] === 'string' ? config['volatile.base_image'] : '',
        networkMode: '', publishAllPorts: false,
        networks: devices.filter(([, device]) => device.type === 'nic').map(([name, device]) => ({
          name: typeof device.network === 'string' ? device.network : name,
          addresses: [device['ipv4.address'], device['ipv6.address']].filter((value): value is string => typeof value === 'string')
        })),
        ports: [], mounts, resources: null,
        environment: Object.entries(config).filter(([key, value]) => key.startsWith('environment.') && typeof value === 'string')
          .map(([key, value]) => `${key.slice('environment.'.length)}=${value}`),
        entrypoint: [], command: [], workingDirectory: ''
      };
    },
    async perform(action: unknown, name: unknown): Promise<void> {
      const { entry, endpoint } = await instance(name);
      if (action === 'remove') {
        if (entry.status !== 'Stopped') throw new Error('Stop the Incus container before deleting it');
        await write('DELETE', endpoint);
        return;
      }
      const command = action === 'pause' ? 'freeze' : action === 'unpause' ? 'unfreeze' : action;
      if (command !== 'start' && command !== 'stop' && command !== 'restart' && command !== 'freeze' && command !== 'unfreeze') {
        throw new Error('Invalid Incus container action');
      }
      await write('PUT', `${endpoint}/state`, { action: command, timeout: 60, force: false, stateful: false });
    },
    async checkShell(name: unknown): Promise<void> {
      const { entry } = await instance(name);
      if (entry.status !== 'Running') throw new Error('Start the Incus container before opening a shell');
    },
    async importImage(kind: unknown, value: unknown): Promise<void> {
      if (typeof value !== 'string') throw new Error('Invalid public image reference');
      if (kind === 'oci') {
        const image = taggedImageReference(value);
        if (!image?.dockerHub) throw new Error('Enter a public Docker Hub repository and tag');
        if (!(await server()).oci) throw new Error('This Incus server does not support OCI images');
        await write('POST', '/1.0/images', {
          source: { type: 'image', mode: 'pull', protocol: 'oci', server: 'https://docker.io', alias: `${image.qualifiedRepository.slice('docker.io/'.length)}:${image.tag}` }
        }, 600);
      } else if (kind === 'system' && /^[a-z0-9][a-z0-9./_-]{1,127}$/.test(value) && !value.includes('..')) {
        await write('POST', '/1.0/images', {
          source: { type: 'image', mode: 'pull', protocol: 'simplestreams', server: 'https://images.linuxcontainers.org', alias: value, image_type: 'container' }
        }, 600);
      } else throw new Error('Enter a valid system image alias or public Docker Hub repository and tag');
    },
    async createContainer(id: unknown, name: unknown, start: unknown): Promise<void> {
      if (typeof start !== 'boolean') throw new Error('Invalid Incus container start option');
      const image = fingerprint(id);
      if (!(await listImages()).some((entry) => entry.fingerprint === image)) throw new Error('Only Incus container images can be launched');
      await write('POST', '/1.0/instances', { name: incusContainerName(name), type: 'container', start, source: { type: 'image', fingerprint: image } });
    },
    async removeImage(id: unknown): Promise<void> {
      const image = fingerprint(id);
      if (!(await listImages()).some((entry) => entry.fingerprint === image)) throw new Error('Only Incus container images can be removed');
      await write('DELETE', `/1.0/images/${image}`);
    }
  };
}
