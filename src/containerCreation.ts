// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { dockerHostFlag } from './dockerEndpointShared';
import type { TranslationKey } from './i18n';
import type { ContainerCreateRequest } from './types';

export class ContainerCreationError extends Error {
  constructor(readonly key: TranslationKey) {
    super(key);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validHubRepository(value: string): boolean {
  return value.length <= 255 && /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)?$/.test(value);
}

export function validImageTag(value: string): boolean {
  return /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(value);
}

export function validateHubQuery(value: unknown): string {
  if (typeof value !== 'string') throw new ContainerCreationError('invalidHubSearch');
  const query = value.trim();
  const first = query.split('/')[0] ?? '';
  if (!query || query.length > 128 || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(query) ||
      (query.includes('/') && (first.includes('.') || first.toLowerCase() === 'localhost'))) {
    throw new ContainerCreationError('invalidHubSearch');
  }
  return query;
}

export function validateContainerPorts(value: unknown): ContainerCreateRequest['ports'] {
  if (!Array.isArray(value) || value.length > 64) throw new ContainerCreationError('invalidContainerPort');
  const ports: ContainerCreateRequest['ports'] = [];
  const bindings = new Set<string>();
  for (const port of value) {
    if (!record(port) || typeof port.hostIp !== 'string' || !port.hostIp || port.hostIp.length > 45 ||
        (port.hostPort !== null && (typeof port.hostPort !== 'number' || !Number.isInteger(port.hostPort) || port.hostPort < 1 || port.hostPort > 65535)) ||
        typeof port.containerPort !== 'number' || !Number.isInteger(port.containerPort) || port.containerPort < 1 || port.containerPort > 65535 ||
        (port.protocol !== 'tcp' && port.protocol !== 'udp')) {
      throw new ContainerCreationError('invalidContainerPort');
    }
    const hostPort = port.hostPort;
    const containerPort = port.containerPort;
    const key = `${port.hostIp}/${port.protocol}/${hostPort}`;
    if (hostPort !== null && bindings.has(key)) throw new ContainerCreationError('invalidContainerPort');
    bindings.add(key);
    ports.push({ hostIp: port.hostIp, hostPort, containerPort, protocol: port.protocol });
  }
  return ports;
}

export function validateContainerEnvironment(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 128) throw new ContainerCreationError('invalidContainerEnv');
  const environment: string[] = [];
  const names = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length > 8192 || entry.includes('\0') || !/^[a-zA-Z_][a-zA-Z0-9_]*=/.test(entry)) {
      throw new ContainerCreationError('invalidContainerEnv');
    }
    const name = entry.slice(0, entry.indexOf('='));
    if (names.has(name)) throw new ContainerCreationError('invalidContainerEnv');
    names.add(name);
    environment.push(entry);
  }
  return environment;
}

export function validateContainerCreate(value: unknown): ContainerCreateRequest {
  if (!record(value) || !record(value.image)) throw new ContainerCreationError('invalidCreateImage');
  let image: ContainerCreateRequest['image'];
  if (value.image.source === 'local' && typeof value.image.id === 'string' && /^sha256:[a-f0-9]{64}$/i.test(value.image.id)) {
    image = { source: 'local', id: value.image.id };
  } else if (value.image.source === 'hub' && typeof value.image.repository === 'string' && validHubRepository(value.image.repository) &&
      typeof value.image.tag === 'string' && validImageTag(value.image.tag)) {
    image = { source: 'hub', repository: value.image.repository, tag: value.image.tag };
  } else {
    throw new ContainerCreationError('invalidCreateImage');
  }
  if (typeof value.name !== 'string' || value.name.length > 128 ||
      (value.name !== '' && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(value.name))) {
    throw new ContainerCreationError('invalidContainerName');
  }
  if (typeof value.start !== 'boolean') throw new ContainerCreationError('invalidCreateImage');
  const ports = validateContainerPorts(value.ports);
  const environment = validateContainerEnvironment(value.environment);
  if (!Array.isArray(value.mounts) || value.mounts.length > 64) throw new ContainerCreationError('invalidContainerMount');
  const mounts: ContainerCreateRequest['mounts'] = [];
  const targets = new Set<string>();
  for (const mount of value.mounts) {
    if (!record(mount) || (mount.type !== 'volume' && mount.type !== 'bind') ||
        typeof mount.source !== 'string' || mount.source.length > 4096 ||
        typeof mount.target !== 'string' || !mount.target.startsWith('/') || mount.target === '/' ||
        mount.target.length > 4096 || mount.target.includes('\0') || typeof mount.readOnly !== 'boolean' ||
        (mount.type === 'volume' ? !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(mount.source) : !mount.source.startsWith('/') || mount.source.includes('\0')) ||
        targets.has(mount.target)) {
      throw new ContainerCreationError('invalidContainerMount');
    }
    targets.add(mount.target);
    mounts.push({ type: mount.type, source: mount.source, target: mount.target, readOnly: mount.readOnly });
  }
  if (!Array.isArray(value.command) || value.command.length > 128) throw new ContainerCreationError('invalidContainerCommand');
  const command: string[] = [];
  for (const arg of value.command) {
    if (typeof arg !== 'string' || arg.length > 8192 || arg.includes('\0')) throw new ContainerCreationError('invalidContainerCommand');
    command.push(arg);
  }
  return { image, name: value.name, start: value.start, ports, environment, mounts, command };
}

function shellQuote(value: string): string {
  return value && /^[a-zA-Z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

function mountField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function containerCreateArguments(request: ContainerCreateRequest): { image: string; options: string[][] } {
  const image = request.image.source === 'local'
    ? request.image.id
    : `docker.io/${request.image.repository}:${request.image.tag}`;
  const options: string[][] = [];
  if (request.name) options.push(['--name', request.name]);
  for (const port of request.ports) {
    const host = port.hostIp.includes(':') ? `[${port.hostIp}]` : port.hostIp;
    options.push(['--publish', `${host}:${port.hostPort ?? ''}:${port.containerPort}/${port.protocol}`]);
  }
  for (const mount of request.mounts) {
    const fields = [`type=${mount.type}`, `source=${mount.source}`, `target=${mount.target}`].map(mountField);
    if (mount.readOnly) fields.push('readonly');
    options.push(['--mount', fields.join(',')]);
  }
  for (const entry of request.environment) options.push(['--env', entry]);
  return { image, options };
}

export function containerCreateCommand(request: ContainerCreateRequest, socketPath?: string, containerdProfile?: string): string {
  const cli = containerdProfile ? ['colima', ...nerdctlArgs(containerdProfile, [])].map(shellQuote).join(' ')
    : socketPath ? `docker --host ${shellQuote(dockerHostFlag(socketPath))}` : 'docker --host "unix://$HOME/.colima/default/docker.sock"';
  const { image, options } = containerCreateArguments(request);
  const lines = [`${cli} ${request.start ? 'run --detach' : 'create'} --pull=never`];
  lines.push(...options.map((args) => `  ${args.map(shellQuote).join(' ')}`));
  lines.push(`  ${[image, ...request.command].map(shellQuote).join(' ')}`);
  const command = lines.join(' \\\n');
  return request.image.source === 'hub' ? `${cli} pull ${shellQuote(image)} && \\\n${command}` : command;
}
import { nerdctlArgs } from './colimaProfiles';
