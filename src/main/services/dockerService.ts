// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Docker adapter for the selected Colima socket. It implements ContainerRuntime
// plus the Docker-only search, ping, and Buildx image-list operations. It does
// not choose the active profile; DesktopSession does that and constructs a new
// adapter when the socket changes.
import os from 'node:os';
import path from 'node:path';
import { isIP } from 'node:net';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import Docker from 'dockerode';
import { ContainerCreationError, validateContainerCreate, validateContainerPorts, validateHubQuery, validHubRepository, validImageTag } from '../../containerCreation';
import { dockerCliCommand, dockerConnectionOptions } from '../../dockerEndpoint';
import { errorDetail } from '../../errors';
import { taggedImageReference } from '../../imageReferences';
import { checkedConfiguration, configurationFromInspect, rejectStaticAddresses } from './containerInspect';
import { ColimaError, commandEnvironment } from './colimaService';
import { restartWithConfiguration } from './containerReconfigure';
import type { DockerRuntime, RegistryAuth } from '../runtime/contracts';
import type { ContainerCreateResult, ContainerCreateStage, ContainerImage, ContainerMetrics, ContainerProperties, ContainerResourceChanges, ContainerResources, ContainerResourceUpdateResult, ContainerSummary, HubImage, ImageHistoryEntry, ImageSummary, ImageTarget, ImageTransferProgress } from '../../types';

export class ContainerStartError extends Error {
  constructor(readonly id: string, readonly detail: string) {
    super(`Container ${id} was created but could not be started: ${detail}`);
  }
}

export const defaultDockerSocket = path.join(os.homedir(), '.colima', 'default', 'docker.sock');

export function containerId(id: unknown): string {
  if (typeof id !== 'string' || !/^[a-f0-9]{12,64}$/i.test(id)) {
    throw new Error('Invalid container ID');
  }
  return id;
}

export function validatePortBindings(value: unknown): void {
  const ports = validateContainerPorts(value);
  if (ports.some((port) => !isIP(port.hostIp))) throw new ContainerCreationError('invalidContainerPort');
}

function imageId(id: unknown): string {
  if (typeof id !== 'string' || !/^sha256:[a-f0-9]{64}$/i.test(id)) {
    throw new Error('Invalid image ID');
  }
  return id;
}

function imageTarget(value: unknown): ImageTarget {
  if (!value || typeof value !== 'object' || !('id' in value) || !('reference' in value)) {
    throw new Error('Invalid image target');
  }
  const id = imageId(value.id);
  if (value.reference !== null && (typeof value.reference !== 'string' || !value.reference || value.reference.length > 1024)) {
    throw new Error('Invalid image reference');
  }
  return { id, reference: value.reference };
}

function imageDetails(image: Docker.ImageInspectInfo): ContainerImage {
  return {
    id: image.Id,
    tags: image.RepoTags ?? [],
    created: image.Created,
    os: image.Os,
    architecture: image.Architecture,
    size: image.Size
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringList(value: unknown, field: string): string[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`Invalid container ${field}`);
  }
  return value;
}

export function containerResources(host: unknown): ContainerResources {
  if (!record(host) || typeof host.CpuShares !== 'number' || !Number.isSafeInteger(host.CpuShares) || host.CpuShares < 0 ||
      typeof host.Memory !== 'number' || !Number.isSafeInteger(host.Memory) || host.Memory < 0 ||
      typeof host.MemorySwap !== 'number' || !Number.isSafeInteger(host.MemorySwap) || host.MemorySwap < -1) {
    throw new Error('Docker did not return valid container resource settings');
  }
  return { cpuShares: host.CpuShares, memoryBytes: host.Memory, memorySwapBytes: host.MemorySwap };
}

function portMap(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  if (!record(value)) throw new Error('Invalid container port bindings');
  return value;
}

export function containerPropertiesFromInspect(info: unknown, readOnly = false): ContainerProperties {
  if (!record(info) || !record(info.Config) || !record(info.HostConfig)) {
    throw new Error('Incomplete container properties');
  }
  const { Config: config, HostConfig: host, NetworkSettings: networkSettings } = info;
  const { Image: image, WorkingDir: workingDirectory } = config;
  const { NetworkMode: networkMode, PublishAllPorts: publishAllPorts } = host;
  if (typeof image !== 'string' || typeof info.Image !== 'string' ||
      (workingDirectory != null && typeof workingDirectory !== 'string') ||
      (networkMode != null && typeof networkMode !== 'string') ||
      (publishAllPorts != null && typeof publishAllPorts !== 'boolean') ||
      (networkSettings != null && !record(networkSettings))) {
    throw new Error('Incomplete container properties');
  }
  const configuredPorts = portMap(host.PortBindings);
  const activePorts = portMap(networkSettings?.Ports);
  const exposedPorts = portMap(config.ExposedPorts);
  const portNames = new Set([...Object.keys(exposedPorts), ...Object.keys(configuredPorts), ...Object.keys(activePorts)]);
  const ports = [...portNames].map((port) => {
    const active = activePorts[port];
    const value = Array.isArray(active) && active.length ? active : configuredPorts[port] ?? active;
    if (value === null || value === undefined) return { port, bindings: [] };
    if (!Array.isArray(value)) throw new Error('Invalid container port bindings');
    const bindings = value.map((binding: unknown) => {
      if (!record(binding) || typeof binding.HostIp !== 'string' || typeof binding.HostPort !== 'string') {
        throw new Error('Invalid container port binding');
      }
      return { hostIp: binding.HostIp, hostPort: binding.HostPort };
    });
    return { port, bindings };
  });
  const networkMap = networkSettings?.Networks;
  if (networkMap != null && !record(networkMap)) throw new Error('Invalid container network details');
  const networks = Object.entries(networkMap ?? {}).map(([name, network]) => {
    if (!record(network) || (network.IPAddress != null && typeof network.IPAddress !== 'string') ||
        (network.GlobalIPv6Address != null && typeof network.GlobalIPv6Address !== 'string')) {
      throw new Error('Invalid container network details');
    }
    return { name, addresses: [network.IPAddress, network.GlobalIPv6Address].filter((address): address is string =>
      typeof address === 'string' && !!address) };
  });
  const rawMounts = readOnly && info.Mounts == null ? [] : info.Mounts;
  if (!Array.isArray(rawMounts)) throw new Error('Invalid container mount details');
  const mounts = rawMounts.map((mount: unknown) => {
    if (!record(mount) || typeof mount.Type !== 'string' || typeof mount.Destination !== 'string' ||
        (typeof mount.Source !== 'string' && !(readOnly && mount.Source === undefined)) ||
        (typeof mount.RW !== 'boolean' && !(readOnly && mount.RW === undefined))) {
      throw new Error('Invalid container mount details');
    }
    return {
      type: mount.Type, name: typeof mount.Name === 'string' ? mount.Name : null,
      source: typeof mount.Source === 'string' ? mount.Source : '', destination: mount.Destination, readOnly: mount.RW !== true
    };
  });
  const entrypoint = config.Entrypoint;
  const command = readOnly && config.Cmd == null && entrypoint == null && typeof info.Path === 'string' && info.Path
    ? [info.Path, ...stringList(info.Args, 'process arguments')] : stringList(config.Cmd, 'command');
  return {
    image, imageId: info.Image, networkMode: networkMode ?? '',
    publishAllPorts: publishAllPorts === true,
    networks, ports, mounts, environment: stringList(config.Env, 'environment'),
    entrypoint: typeof entrypoint === 'string' ? [entrypoint] : stringList(entrypoint, 'entrypoint'),
    command, workingDirectory: workingDirectory ?? '',
    resources: readOnly ? null : containerResources(host)
  };
}

export function validateContainerResourceChanges(value: unknown): ContainerResourceChanges {
  if (!record(value) || !Object.keys(value).length ||
      Object.keys(value).some((key) => key !== 'cpuShares' && key !== 'memoryBytes')) {
    throw new Error('Invalid container resource changes');
  }
  const changes: ContainerResourceChanges = {};
  if ('cpuShares' in value) {
    if (typeof value.cpuShares !== 'number' || !Number.isInteger(value.cpuShares) ||
        (value.cpuShares !== 0 && (value.cpuShares < 2 || value.cpuShares > 262144))) {
      throw new Error('Invalid CPU shares');
    }
    changes.cpuShares = value.cpuShares;
  }
  if ('memoryBytes' in value) {
    if (typeof value.memoryBytes !== 'number' || !Number.isSafeInteger(value.memoryBytes) || value.memoryBytes < 0) {
      throw new Error('Invalid memory limit');
    }
    changes.memoryBytes = value.memoryBytes;
  }
  return changes;
}

export function validateExpectedResources(value: unknown): ContainerResources {
  if (!record(value) || typeof value.cpuShares !== 'number' || !Number.isSafeInteger(value.cpuShares) ||
      value.cpuShares < 0 || typeof value.memoryBytes !== 'number' || !Number.isSafeInteger(value.memoryBytes) ||
      value.memoryBytes < 0 || typeof value.memorySwapBytes !== 'number' ||
      !Number.isSafeInteger(value.memorySwapBytes) || value.memorySwapBytes < -1) {
    throw new Error('Invalid expected container resources');
  }
  return { cpuShares: value.cpuShares, memoryBytes: value.memoryBytes, memorySwapBytes: value.memorySwapBytes };
}

function updateWarnings(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (!record(value)) return ['Docker returned an invalid update response.'];
  if (value.Warnings === null || value.Warnings === undefined) return [];
  if (!Array.isArray(value.Warnings) || !value.Warnings.every((warning) => typeof warning === 'string')) {
    return ['Docker returned invalid update warnings.'];
  }
  return value.Warnings;
}

function imageReferenceIsDigest(reference: string): boolean {
  return /^(?:sha256:)?[a-f0-9]{12,64}$/i.test(reference) || reference.includes('@sha256:');
}

function imageReferenceNeedsTags(reference: string): boolean {
  return !reference || reference === '<none>' || reference === '<none>:<none>' || imageReferenceIsDigest(reference);
}

function containerImageReference(reference: string, aliases: string[]): string | null {
  if (!reference || reference === '<none>' || reference === '<none>:<none>') return aliases[0] ?? null;
  if (imageReferenceIsDigest(reference)) {
    const repository = reference.includes('@sha256:') ? reference.split('@')[0] : undefined;
    return aliases.find((tag) => repository && tag.slice(0, tag.lastIndexOf(':')) === repository) ?? aliases[0] ?? repository ?? null;
  }
  return reference.lastIndexOf(':') > reference.lastIndexOf('/') ? reference : `${reference}:latest`;
}

function nextImageMessage(input: string, action: 'pull' | 'push'): { value: unknown; rest: string } | null {
  let index = 0;
  while (index < input.length && /\s/.test(input.charAt(index))) index++;
  if (index >= input.length) return null;
  if (input.charAt(index) !== '{') throw new Error(`Invalid image ${action} response`);
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let cursor = index; cursor < input.length; cursor++) {
    const char = input[cursor];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) {
        try {
          return { value: JSON.parse(input.slice(index, cursor + 1)), rest: input.slice(cursor + 1) };
        } catch {
          throw new Error(`Invalid image ${action} response`);
        }
      }
    }
  }
  return null;
}

async function consumeImageTransfer(stream: NodeJS.ReadableStream, progress: (detail: ImageTransferProgress) => void,
  action: 'pull' | 'push' = 'pull'): Promise<void> {
  if (!(stream instanceof Readable)) throw new Error(`Invalid image ${action} stream`);
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let messages = 0;
  function processMessage(value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid image ${action} response`);
    messages++;
    if ('errorDetail' in value && value.errorDetail && typeof value.errorDetail === 'object' &&
        'message' in value.errorDetail && typeof value.errorDetail.message === 'string') {
      throw new Error(value.errorDetail.message);
    }
    if ('error' in value && typeof value.error === 'string' && value.error) throw new Error(value.error);
    if ('status' in value && typeof value.status === 'string' && value.status.trim()) {
      const detail: ImageTransferProgress = { status: value.status.trim().slice(0, 160) };
      if ('id' in value && typeof value.id === 'string' && value.id.trim()) detail.layer = value.id.trim().slice(0, 128);
      if ('progressDetail' in value && value.progressDetail && typeof value.progressDetail === 'object' &&
          'current' in value.progressDetail && 'total' in value.progressDetail &&
          typeof value.progressDetail.current === 'number' && Number.isFinite(value.progressDetail.current) &&
          typeof value.progressDetail.total === 'number' && Number.isFinite(value.progressDetail.total) &&
          value.progressDetail.current >= 0 && value.progressDetail.total > 0 &&
          value.progressDetail.current <= value.progressDetail.total) {
        detail.current = value.progressDetail.current;
        detail.total = value.progressDetail.total;
      }
      progress(detail);
    }
  }
  function drain(final: boolean) {
    while (true) {
      const message = nextImageMessage(pending, action);
      if (!message) break;
      pending = message.rest;
      processMessage(message.value);
    }
    if (final && pending.trim()) throw new Error(`Invalid image ${action} response`);
  }
  for await (const chunk of stream) {
    pending += decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    if (pending.length > 1024 * 1024) throw new Error(`Image ${action} response is too large`);
    drain(false);
  }
  pending += decoder.end();
  drain(true);
  if (!messages) throw new Error(`Empty image ${action} response`);
}

function pushWithDockerCli(socketPath: string, reference: string, progress: (detail: ImageTransferProgress) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const env = commandEnvironment();
    for (const key of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']) delete env[key];
    const invocation = dockerCliCommand(socketPath, ['image', 'push', '--', reference], process.platform, env);
    const child = spawn(invocation.file, invocation.args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let tail = '';
    const flushers = [child.stdout, child.stderr].map((stream) => {
      let pending = '';
      const emit = (line: string) => {
        const clean = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim();
        if (clean) progress({ status: clean.slice(0, 500) });
      };
      stream.setEncoding('utf8').on('data', (chunk: string) => {
        tail = (tail + chunk).slice(-2000);
        const lines = (pending + chunk).split(/[\r\n]/);
        pending = (lines.pop() ?? '').slice(-500);
        for (const line of lines) emit(line);
      });
      return () => emit(pending);
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      for (const flush of flushers) flush();
      if (code === 0) resolve();
      else reject(new Error(tail.trim() || `Docker push exited with ${signal ?? code}`));
    });
  });
}

async function mapContainers<T>(containers: Docker.ContainerInfo[], operation: (container: Docker.ContainerInfo) => Promise<T>): Promise<T[]> {
  const results: T[] = [];
  let next = 0;
  let failed = false;
  await Promise.all(Array.from({ length: Math.min(containers.length, 8) }, async () => {
    while (!failed) {
      const index = next++;
      const container = containers[index];
      if (!container) return;
      try {
        results[index] = await operation(container);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }));
  return results;
}

function usage(stats: Docker.ContainerStats, cpus: number): { cpu: number | null; memory: number | null } {
  const cpuDelta = stats.cpu_stats?.cpu_usage?.total_usage - stats.precpu_stats?.cpu_usage?.total_usage;
  const systemDelta = stats.cpu_stats?.system_cpu_usage - stats.precpu_stats?.system_cpu_usage;
  const online = stats.cpu_stats?.online_cpus || stats.cpu_stats?.cpu_usage?.percpu_usage?.length || cpus;
  const cpu = Number.isFinite(cpuDelta) && cpuDelta >= 0 && Number.isFinite(systemDelta) && systemDelta > 0
    ? cpuDelta / systemDelta * online * 100 : null;
  const used = stats.memory_stats?.usage;
  const inactive = stats.memory_stats?.stats?.inactive_file ?? stats.memory_stats?.stats?.total_inactive_file ?? 0;
  const memory = Number.isFinite(used) && used >= 0
    ? Math.max(0, used - (Number.isFinite(inactive) && inactive >= 0 ? inactive : 0)) : null;
  return { cpu, memory };
}

export function createDockerService(socketPath = defaultDockerSocket): DockerRuntime {
  const docker = new Docker({ ...dockerConnectionOptions(socketPath), timeout: 10_000 });
  const searchDocker = new Docker({ ...dockerConnectionOptions(socketPath), timeout: 45_000 });
  const pullDocker = new Docker({ ...dockerConnectionOptions(socketPath), timeout: 300_000 });

  async function findLocalImageId(reference: string): Promise<string | null> {
    try {
      return (await docker.getImage(encodeURIComponent(reference)).inspect()).Id;
    } catch (error) {
      if (record(error) && error.statusCode === 404) return null;
      throw error;
    }
  }

  function directHubReference(repository: string, tag: string): string {
    const name = repository.includes('/') ? repository : `library/${repository}`;
    return `registry-1.docker.io/${name}:${tag}`;
  }

  async function pullHubReference(reference: string, progress: (detail: ImageTransferProgress) => void, authconfig?: Docker.AuthConfig) {
    const stream = authconfig ? await pullDocker.pull(reference, { authconfig }) : await pullDocker.pull(reference);
    await consumeImageTransfer(stream, progress);
  }

  async function pullWithHubFallback(repository: string, tag: string, progress: (detail: ImageTransferProgress) => void, authconfig?: Docker.AuthConfig) {
    try {
      await pullHubReference(`docker.io/${repository}:${tag}`, progress, authconfig);
    } catch (error) {
      try {
        await pullHubReference(directHubReference(repository, tag), progress, authconfig);
      } catch {
        throw error;
      }
    }
  }

  async function pullPublicHubImage(repository: unknown, tag: unknown, progress: (detail: ImageTransferProgress) => void = () => {}): Promise<void> {
    if (typeof repository !== 'string' || !validHubRepository(repository) ||
        typeof tag !== 'string' || !validImageTag(tag)) throw new ContainerCreationError('invalidCreateImage');
    await pullWithHubFallback(repository, tag, progress);
  }

  async function createContainer(value: unknown, progress: (stage: ContainerCreateStage, detail?: ImageTransferProgress) => void = () => {}): Promise<ContainerCreateResult> {
    const request = validateContainerCreate(value);
    validatePortBindings(request.ports);
    let image: string;
    if (request.image.source === 'hub') {
      const reference = `docker.io/${request.image.repository}:${request.image.tag}`;
      progress('pulling');
      await pullPublicHubImage(request.image.repository, request.image.tag, (detail) => progress('pulling', detail));
      image = imageId((await docker.getImage(encodeURIComponent(reference)).inspect()).Id);
    } else {
      image = request.image.id;
    }
    const exposed: Record<string, object> = {};
    const bindings: Record<string, { HostIp: string; HostPort: string }[]> = {};
    for (const port of request.ports) {
      const key = `${port.containerPort}/${port.protocol}`;
      exposed[key] = {};
      (bindings[key] ??= []).push({ HostIp: port.hostIp, HostPort: port.hostPort === null ? '' : String(port.hostPort) });
    }
    const options: Docker.ContainerCreateOptions = {
      Image: image,
      ...(request.name ? { name: request.name } : {}),
      ...(request.environment.length ? { Env: request.environment } : {}),
      ...(request.command.length ? { Cmd: request.command } : {}),
      ...(request.ports.length ? { ExposedPorts: exposed } : {}),
      ...(request.ports.length || request.mounts.length ? {
        HostConfig: {
          ...(request.ports.length ? { PortBindings: bindings } : {}),
          ...(request.mounts.length ? { Mounts: request.mounts.map((mount) => ({
            Type: mount.type, Source: mount.source, Target: mount.target, ReadOnly: mount.readOnly
          })) } : {})
        }
      } : {})
    };
    progress('creating');
    const container = await docker.createContainer(options);
    const id = containerId(container.id);
    if (request.start) {
      progress('starting');
      try {
        await container.start();
      } catch (error) {
        throw new ContainerStartError(id, errorDetail(error));
      }
    }
    return { id, started: request.start };
  }

  return {
    async ping(): Promise<void> {
      await docker.ping();
    },

    async containerProperties(id: unknown): Promise<ContainerProperties> {
      return containerPropertiesFromInspect(await docker.getContainer(containerId(id)).inspect());
    },

    async containerConfiguration(id: unknown) {
      return configurationFromInspect(await docker.getContainer(containerId(id)).inspect());
    },

    async reconfigureContainer(value: unknown, input: unknown): Promise<void> {
      const id = containerId(value);
      const container = docker.getContainer(id);
      const info = await container.inspect();
      const current = configurationFromInspect(info);
      const next = checkedConfiguration(input, current);
      validatePortBindings(next.ports);
      rejectStaticAddresses(info.NetworkSettings);
      const exposed: Record<string, object> = Object.fromEntries(next.exposedPorts.map((port) => [port, {}]));
      const portBindings: Record<string, { HostIp: string; HostPort: string }[]> = {};
      for (const port of next.ports) {
        const key = `${port.containerPort}/${port.protocol}`;
        exposed[key] = {};
        (portBindings[key] ??= []).push({ HostIp: port.hostIp, HostPort: port.hostPort === null ? '' : String(port.hostPort) });
      }
      const endpoints = info.NetworkSettings.Networks;
      const options: Docker.ContainerCreateOptions = {
        ...info.Config, name: next.name, Image: current.imageId, Env: next.environment, Cmd: next.command,
        Entrypoint: next.entrypoint.length ? next.entrypoint : [''], WorkingDir: next.workingDirectory, ExposedPorts: exposed,
        HostConfig: {
          ...info.HostConfig, NetworkMode: next.networkMode, PublishAllPorts: next.publishAllPorts,
          PortBindings: portBindings, Binds: [], VolumesFrom: [],
          Mounts: next.mounts.map((mount) => ({ Type: mount.type, Source: mount.source, Target: mount.target, ReadOnly: mount.readOnly }))
        },
        ...(next.networkMode === current.networkMode ? {
          NetworkingConfig: { EndpointsConfig: Object.fromEntries(Object.entries(endpoints).map(([name, endpoint]) =>
            [name, { Aliases: endpoint.Aliases, Links: endpoint.Links }])) }
        } : {})
      };
      await restartWithConfiguration(id, current, next, {
        stop: () => container.stop(),
        rename: (target, name) => docker.getContainer(target).rename({ name }),
        create: async () => containerId((await docker.createContainer(options)).id),
        start: (target) => docker.getContainer(target).start(),
        remove: (target) => docker.getContainer(target).remove({ force: true, v: false })
      });
    },

    async updateContainerResources(id: unknown, expected: unknown, value: unknown): Promise<ContainerResourceUpdateResult> {
      const container = docker.getContainer(containerId(id));
      const changes = validateContainerResourceChanges(value);
      const expectedResources = validateExpectedResources(expected);
      const previous = containerResources((await container.inspect()).HostConfig);
      if ((changes.cpuShares !== undefined && previous.cpuShares !== expectedResources.cpuShares) ||
          (changes.memoryBytes !== undefined && (previous.memoryBytes !== expectedResources.memoryBytes ||
            previous.memorySwapBytes !== expectedResources.memorySwapBytes))) {
        throw new Error('Container resources changed outside the application; reload before saving');
      }
      const options: { CpuShares?: number; Memory?: number } = {};
      if (changes.cpuShares !== undefined) options.CpuShares = changes.cpuShares;
      if (changes.memoryBytes !== undefined) options.Memory = changes.memoryBytes;
      let warnings: string[];
      try {
        warnings = updateWarnings(await container.update(options));
      } catch (error) {
        return { status: 'unverified', detail: errorDetail(error), warnings: [] };
      }
      try {
        const current = containerResources((await container.inspect()).HostConfig);
        const unapplied: (keyof ContainerResourceChanges)[] = [];
        if (changes.cpuShares !== undefined && changes.cpuShares !== current.cpuShares) unapplied.push('cpuShares');
        if (changes.memoryBytes !== undefined && changes.memoryBytes !== current.memoryBytes) unapplied.push('memoryBytes');
        return { status: 'verified', resources: current, unapplied, warnings };
      } catch (error) {
        return { status: 'unverified', detail: errorDetail(error), warnings };
      }
    },

    async listContainers(): Promise<ContainerSummary[]> {
      const containers = await docker.listContainers({ all: true });
      const needsTags = containers.some((container) => imageReferenceNeedsTags(container.Image));
      const images = needsTags ? await docker.listImages({ all: true }) : [];
      const tagsById = new Map<string, string[]>();
      for (const image of images) {
        const tags = (image.RepoTags ?? []).filter((tag) => tag !== '<none>:<none>' && !imageReferenceIsDigest(tag));
        tagsById.set(image.Id, [...new Set([...(tagsById.get(image.Id) ?? []), ...tags])].sort());
      }
      return mapContainers(containers, async (container) => {
        const details = await docker.getContainer(containerId(container.Id)).inspect();
        const startedAt = details.State.StartedAt;
        const aliases = imageReferenceNeedsTags(container.Image) ? tagsById.get(container.ImageID || container.Image) ?? [] : [];
        return {
          id: container.Id,
          name: container.Names[0]?.replace(/^\//, '') || container.Id.slice(0, 12),
          image: containerImageReference(container.Image, aliases),
          imageId: container.ImageID || '',
          imageAliases: aliases,
          state: container.State,
          status: container.Status,
          namespace: container.Labels?.['io.kubernetes.pod.namespace'] || null,
          project: container.Labels?.['com.docker.compose.project'] || null,
          startedAt: startedAt && !startedAt.startsWith('0001-01-01') ? startedAt : null,
          ports: container.Ports.map((port) => ({
            ip: port.IP,
            privatePort: port.PrivatePort,
            publicPort: port.PublicPort,
            protocol: port.Type
          }))
        };
      });
    },

    async metrics(): Promise<ContainerMetrics> {
      const [info, running]: [unknown, Docker.ContainerInfo[]] = await Promise.all([
        docker.info(),
        docker.listContainers({ all: false })
      ]);
      if (!info || typeof info !== 'object' || !('NCPU' in info) || !('MemTotal' in info) ||
          typeof info.NCPU !== 'number' || !Number.isFinite(info.NCPU) || info.NCPU <= 0 ||
          typeof info.MemTotal !== 'number' || !Number.isFinite(info.MemTotal) || info.MemTotal <= 0) {
        throw new Error('Invalid Docker system resource information');
      }
      const cpus = info.NCPU;
      const samples = await mapContainers(running.filter((container) => container.State === 'running' || container.State === 'paused'), async (container) => {
        const id = containerId(container.Id);
        if (container.State === 'paused') return [id, { cpu: 0, memory: null }] as const;
        const stats = await docker.getContainer(id).stats({ stream: false });
        return [id, usage(stats, cpus)] as const;
      });
      return { cpus, memoryTotal: info.MemTotal, containers: Object.fromEntries(samples) };
    },

    async image(id: unknown): Promise<ContainerImage> {
      const container = await docker.getContainer(containerId(id)).inspect();
      return imageDetails(await docker.getImage(container.Image).inspect());
    },

    async listBuildImages() {
      return (await docker.listImages({ all: true })).map(({ Id, RepoTags, RepoDigests }) => ({ Id, RepoTags, RepoDigests }));
    },

    async listImages(): Promise<ImageSummary[]> {
      const [images, containers] = await Promise.all([
        docker.listImages(),
        docker.listContainers({ all: true })
      ]);
      const used = new Set(containers.map((container) => container.ImageID));
      return images.flatMap((image) => {
        const references = (image.RepoTags ?? []).filter((tag) => tag !== '<none>:<none>');
        return (references.length ? references : [null]).map((reference) => ({
          id: image.Id,
          reference,
          created: image.Created,
          size: image.Size,
          inUse: used.has(image.Id)
        }));
      });
    },

    async inspectImage(id: unknown): Promise<ContainerImage> {
      return imageDetails(await docker.getImage(imageId(id)).inspect());
    },

    async imageHistory(id: unknown): Promise<ImageHistoryEntry[]> {
      const history: unknown = await docker.getImage(imageId(id)).history();
      if (!Array.isArray(history)) throw new Error('Invalid Docker image history');
      return history.map((entry: unknown) => {
        if (!record(entry) || typeof entry.Created !== 'number' || !Number.isSafeInteger(entry.Created) || entry.Created < 0 ||
            typeof entry.CreatedBy !== 'string' || typeof entry.Size !== 'number' || !Number.isSafeInteger(entry.Size) || entry.Size < 0) {
          throw new Error('Invalid Docker image history entry');
        }
        return { created: entry.Created, createdBy: entry.CreatedBy, size: entry.Size };
      });
    },

    async searchHub(value: unknown): Promise<HubImage[]> {
      const term = validateHubQuery(value);
      const results: unknown = await searchDocker.searchImages({ term, limit: 25 });
      if (!Array.isArray(results)) throw new Error('Invalid Docker Hub search response');
      return results.slice(0, 25).map((item: unknown) => {
        if (!item || typeof item !== 'object' || !('name' in item) || typeof item.name !== 'string' ||
            !validHubRepository(item.name)) throw new Error('Invalid Docker Hub search result');
        return {
          name: item.name,
          description: 'description' in item && typeof item.description === 'string' ? item.description : '',
          official: 'is_official' in item && item.is_official === true,
          stars: 'star_count' in item && typeof item.star_count === 'number' && Number.isFinite(item.star_count) && item.star_count >= 0 ? item.star_count : null
        };
      });
    },

    createContainer,
    pullPublicHubImage,

    async pullHubImage(repository: unknown, tag: unknown, authconfig: RegistryAuth, progress?: (detail: ImageTransferProgress) => void): Promise<void> {
      if (typeof repository !== 'string' || !validHubRepository(repository) || !repository.includes('/') ||
          typeof tag !== 'string' || !validImageTag(tag)) throw new Error('Invalid Docker Hub image');
      await pullWithHubFallback(repository, tag, progress ?? (() => {}), authconfig);
    },

    async tagImage(id: unknown, value: unknown): Promise<void> {
      const source = imageId(id);
      const destination = taggedImageReference(value);
      if (!destination) throw new ColimaError('invalidImageReference');
      const existing = await findLocalImageId(destination.reference);
      if (existing !== null && existing !== source) throw new ColimaError('imageTagConflict', { image: destination.reference });
      if (existing === null) await docker.getImage(source).tag({ repo: destination.repository, tag: destination.tag });
    },

    async pushImage(value: unknown, hubAuth: RegistryAuth | null, progress: (detail: ImageTransferProgress) => void): Promise<void> {
      const target = imageTarget(value);
      const destination = taggedImageReference(target.reference);
      if (!destination) throw new ColimaError('invalidImageReference');
      if (await findLocalImageId(destination.reference) !== target.id) throw new ColimaError('imagePushSourceChanged');
      if (destination.dockerHub && hubAuth) {
        const stream = await pullDocker.getImage(encodeURIComponent(destination.qualifiedRepository))
          .push({ tag: destination.tag, authconfig: hubAuth });
        await consumeImageTransfer(stream, progress, 'push');
      } else {
        await pushWithDockerCli(socketPath, destination.reference, progress);
      }
    },

    async runImage(id: unknown, name: unknown): Promise<void> {
      const image = imageId(id);
      if (typeof name !== 'string' || (name !== '' && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name))) {
        throw new Error('Invalid container name');
      }
      const container = await docker.createContainer({ Image: image, ...(name ? { name } : {}) });
      try {
        await container.start();
      } catch (error) {
        throw new Error(`Container ${container.id} was created but could not be started: ${errorDetail(error)}`);
      }
    },

    async removeImage(value: unknown): Promise<void> {
      const target = imageTarget(value);
      const images = await docker.listImages();
      const image = images.find((item) => item.Id === target.id);
      const references = (image?.RepoTags ?? []).filter((tag) => tag !== '<none>:<none>');
      if (!image || (target.reference === null ? references.length > 0 : !references.includes(target.reference))) {
        throw new Error('Image or tag changed; refresh the image list');
      }
      await docker.getImage(target.reference === null ? target.id : encodeURIComponent(target.reference)).remove({ force: false });
    },

    async perform(action: unknown, id: unknown): Promise<void> {
      const container = docker.getContainer(containerId(id));
      switch (action) {
        case 'start': await container.start(); break;
        case 'stop': await container.stop(); break;
        case 'restart': await container.restart(); break;
        case 'pause': await container.pause(); break;
        case 'unpause': await container.unpause(); break;
        case 'remove': await container.remove({ force: true }); break;
        default: throw new Error('Invalid container action');
      }
    }
  };
}
