// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// containerd adapter for one Colima profile. Every call runs `colima nerdctl`
// in that profile's default namespace and implements the same ContainerRuntime
// port as the Docker adapter. The runner is bound by DesktopSession to the
// profile captured when the request started.
import { containerCreateArguments, ContainerCreationError, validHubRepository, validImageTag, validateContainerCreate } from '../../containerCreation';
import { containerdNamespace } from '../../colimaProfiles';
import { errorDetail, parseJson } from '../../errors';
import { taggedImageReference } from '../../imageReferences';
import type { ContainerRuntime, RegistryAuth } from '../runtime/contracts';
import type { ContainerCreateStage, ContainerImage, ContainerMetrics, ContainerProperties, ContainerResourceChanges, ContainerResources, ContainerResourceUpdateResult, ContainerSummary, ImageHistoryEntry, ImageSummary, ImageTransferProgress } from '../../types';
import { ColimaError } from './colimaService';
import { checkedConfiguration, configurationFromInspect, rejectStaticAddresses } from './containerInspect';
import { containerPropertiesFromInspect, containerResources, ContainerStartError, validateContainerResourceChanges, validateExpectedResources, validatePortBindings } from './dockerService';
import { restartWithConfiguration } from './containerReconfigure';

type Runner = (args: string[], timeout?: number, progress?: (line: string) => void) => Promise<string>;
export type RegistryCredentials = Pick<RegistryAuth, 'username' | 'password'>;
type AuthenticatedRunner = (args: string[], credentials: RegistryCredentials, progress?: (line: string) => void) => Promise<string>;
const json = '{{json .}}';
const transferTimeout = 15 * 60_000;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid nerdctl object');
  return value as Record<string, unknown>;
}

function objects(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error('Invalid nerdctl inspection response');
  return value.map(object);
}

function rows(output: string): Record<string, unknown>[] {
  return output.split(/\r?\n/).filter((line) => line.trim()).map((line, index) =>
    object(parseJson(line, `nerdctl JSON on line ${index + 1}`)));
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid nerdctl text field');
  return value;
}

export function containerdContainerId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value)) throw new Error('Invalid containerd container ID');
  return value;
}

export function containerdShellArgs(value: unknown): string[] {
  return ['exec', '-it', '--', containerdContainerId(value), '/bin/sh'];
}

function imageId(value: unknown): string {
  if (typeof value !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(value)) throw new Error('Invalid containerd image ID');
  return value;
}

function imageKey(value: unknown): string {
  const image = text(value);
  const digest = /(?:^|@)(sha256:[a-f0-9]{64})$/.exec(image)?.[1];
  if (digest) return digest;
  return taggedImageReference(image)?.reference ?? image;
}

function timestamp(value: unknown): number {
  const raw = text(value);
  const parsed = Date.parse(raw.replace(/^(.* [+-]\d{4}) \S+$/, '$1'));
  if (!Number.isFinite(parsed)) throw new Error('Invalid nerdctl timestamp');
  return Math.floor(parsed / 1000);
}

function bytes(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  const match = /^(\d+(?:\.\d+)?)\s*([kmgtep]?i?b)?$/i.exec(text(value));
  if (!match) throw new Error('Invalid nerdctl size');
  const unit = match[2]?.toLowerCase() ?? 'b';
  const exponent = unit === 'b' ? 0 : 'kmgtpe'.indexOf(unit[0] ?? '') + 1;
  return Math.round(Number(match[1]) * (unit.includes('i') ? 1024 : 1000) ** exponent);
}

function transferProgress(line: string): ImageTransferProgress {
  const match = /((?:index|manifest|config|layer)-sha256:[a-f0-9]+)\s+(downloading|uploading|extracting)\s+\|[^|]*\|\s*(\d+(?:\.\d+)?)\s*([kmgtpe]?i?b)\s*\/\s*(\d+(?:\.\d+)?)\s*([kmgtpe]?i?b)/i.exec(line);
  if (!match) return { status: line };
  const current = bytes(`${match[3]}${match[4]}`);
  const total = bytes(`${match[5]}${match[6]}`);
  const layer = match[1];
  return { status: match[2] ?? line, layer, ...(current <= total && total > 0 ? { current, total } : {}) };
}

function pinnedImage(info: Record<string, unknown>): string {
  if (typeof info.Image === 'string' && /^sha256:[a-f0-9]{64}$/.test(info.Image)) return info.Image;
  const config = object(info.Config);
  const labels = config.Labels == null ? {} : object(config.Labels);
  const digest = labels['nerdctl/image'] ?? labels.ImageDigest;
  const match = typeof digest === 'string' ? /sha256:[a-f0-9]{64}/.exec(digest) : null;
  if (!match) throw new Error('The original image ID is unavailable');
  return match[0];
}

function portList(value: unknown): ContainerSummary['ports'] {
  if (value == null) return [];
  return Object.entries(object(value)).flatMap<ContainerSummary['ports'][number]>(([port, bindings]) => {
    const match = /^(\d+)\/([a-z]+)$/.exec(port);
    if (!match || !match[2]) throw new Error('Invalid nerdctl port mapping');
    const base = { privatePort: Number(match[1]), protocol: match[2] };
    if (bindings == null) return [base];
    return objects(bindings).map((binding) => ({
      ...base, ip: text(binding.HostIp), publicPort: Number(text(binding.HostPort))
    }));
  });
}

export function createContainerdService(run: Runner, runAuthenticated?: AuthenticatedRunner): ContainerRuntime {
  let supportsUpdate: Promise<boolean> | undefined;

  function resourceEditingSupported(): Promise<boolean> {
    supportsUpdate ??= run(['update', '--help']).then((help) => help.includes('--cpu-shares') && help.includes('--memory'), (error: unknown) => {
      if (/\bunknown command\s+["']?update\b/i.test(errorDetail(error))) return false;
      throw error;
    });
    return supportsUpdate;
  }

  function inspectResources(info: Record<string, unknown>): ContainerResources {
    const host = object(info.HostConfig);
    return containerResources({ CpuShares: 0, Memory: 0, MemorySwap: 0, ...host });
  }

  async function inspectContainers(ids: string[]): Promise<Record<string, unknown>[]> {
    return objects(parseJson(await run(['container', 'inspect', '--mode=dockercompat', '--', ...ids]), 'nerdctl inspection response'));
  }

  async function inspectContainer(value: unknown): Promise<Record<string, unknown>> {
    const [container] = await inspectContainers([containerdContainerId(value)]);
    if (!container) throw new Error('Containerd container was not found');
    return container;
  }

  async function listContainers(): Promise<ContainerSummary[]> {
    const ids = (await run(['ps', '--all', '--no-trunc', '--quiet'])).split(/\s+/).filter(Boolean).map(containerdContainerId);
    const results: ContainerSummary[] = [];
    for (let offset = 0; offset < ids.length; offset += 64) {
      for (const item of await inspectContainers(ids.slice(offset, offset + 64))) {
        const config = object(item.Config);
        const state = object(item.State);
        const labels = config.Labels == null ? {} : object(config.Labels);
        const id = containerdContainerId(item.Id);
        const image = typeof config.Image === 'string' && config.Image.length ? config.Image : null;
        const name = typeof item.Name === 'string' && item.Name.length ? item.Name.replace(/^\//, '') : id;
        const status = typeof state.Status === 'string' && state.Status ? state.Status : 'created';
        const network = item.NetworkSettings == null ? {} : object(item.NetworkSettings);
        const host = item.HostConfig == null ? {} : object(item.HostConfig);
        results.push({
          id, name, image, imageId: imageKey(item.Image), imageAliases: image ? [image] : [],
          state: status, status, namespace: containerdNamespace,
          project: typeof labels['com.docker.compose.project'] === 'string' ? labels['com.docker.compose.project'] : null,
          startedAt: typeof state.StartedAt === 'string' && !state.StartedAt.startsWith('0001-01-01') && state.StartedAt ? state.StartedAt : null,
          ports: portList(network.Ports ?? host.PortBindings)
        });
      }
    }
    return results;
  }

  async function images(): Promise<ImageSummary[]> {
    const entries = rows(await run(['images', '--no-trunc', '--format', json]));
    const unique = new Map<string, ImageSummary>();
    for (const row of entries) {
      const id = imageId(row.ID);
      const repository = text(row.Repository);
      const tag = text(row.Tag);
      // Containerd can print one row per platform for the same image tag and target digest.
      const reference = repository === '<none>' || tag === '<none>' ? null
        : taggedImageReference(`${repository}:${tag}`)?.reference;
      if (reference === undefined) throw new Error('Invalid nerdctl image reference');
      const key = `${id}\0${reference ?? ''}`;
      const size = bytes(row.Size);
      const previous = unique.get(key);
      if (previous) previous.size = Math.max(previous.size, size);
      else unique.set(key, { id, reference, created: timestamp(row.CreatedAt), size, inUse: false });
    }
    return [...unique.values()];
  }

  async function inspectImage(value: unknown): Promise<ContainerImage> {
    const id = imageId(value);
    const [image] = objects(parseJson(await run(['image', 'inspect', '--mode=dockercompat', '--', id]), 'nerdctl image inspection'));
    if (!image) throw new Error('Containerd image was not found');
    if (image.RepoTags != null && (!Array.isArray(image.RepoTags) || !image.RepoTags.every((tag) => typeof tag === 'string'))) {
      throw new Error('Invalid nerdctl repository tags');
    }
    return {
      id, tags: image.RepoTags ?? [], created: text(image.Created),
      os: text(image.Os), architecture: text(image.Architecture), size: bytes(image.Size)
    };
  }

  function publicImage(repository: unknown, tag: unknown): string {
    if (typeof repository !== 'string' || !validHubRepository(repository) ||
      typeof tag !== 'string' || !validImageTag(tag)) throw new ContainerCreationError('invalidCreateImage');
    return `docker.io/${repository.includes('/') ? repository : `library/${repository}`}:${tag}`;
  }

  async function transfer(args: string[], progress?: (detail: ImageTransferProgress) => void, credentials?: RegistryCredentials) {
    const onLine = progress && ((line: string) => progress(transferProgress(line)));
    if (credentials) {
      if (!runAuthenticated) throw new Error('Authenticated containerd transfers are unavailable');
      await runAuthenticated(args, credentials, onLine);
    } else await run(args, transferTimeout, onLine);
  }

  async function pull(reference: string, progress?: (detail: ImageTransferProgress) => void, credentials?: RegistryCredentials) {
    try {
      await transfer(['pull', '--', reference], progress, credentials);
    } catch (error) {
      if (!reference.startsWith('docker.io/')) throw error;
      try {
        await transfer(['pull', '--', reference.replace(/^docker\.io\//, 'registry-1.docker.io/')], progress, credentials);
      } catch {
        throw error;
      }
    }
  }

  async function assertCurrentTag(value: unknown) {
    const { id: rawId, reference } = object(value);
    const id = imageId(rawId);
    const entries = await images();
    if (!entries.some((entry) => entry.id === id && entry.reference === reference)) {
      throw new Error('Image or tag changed; refresh the image list');
    }
    if (reference === null && entries.some((entry) => entry.id === id && entry.reference !== null)) {
      throw new Error('Image is tagged; select a specific tag to remove');
    }
    return { id, reference: reference === null ? null : text(reference) };
  }

  return {
    listContainers,
    inspectImage,
    async metrics(): Promise<ContainerMetrics> {
      const [infoOutput, stats] = await Promise.all([
        run(['info', '--format', json]),
        run(['stats', '--no-stream', '--no-trunc', '--format', json])
      ]);
      const { NCPU, MemTotal } = object(parseJson(infoOutput, 'containerd info'));
      if (typeof NCPU !== 'number' || !Number.isSafeInteger(NCPU) || NCPU < 1 ||
          typeof MemTotal !== 'number' || !Number.isSafeInteger(MemTotal) || MemTotal < 1) throw new Error('Invalid containerd host metrics');
      return {
        cpus: NCPU, memoryTotal: MemTotal,
        containers: Object.fromEntries(rows(stats).map((row) => {
          const rawCpu = text(row.CPUPerc);
          const memory = text(row.MemUsage).split('/')[0]?.trim();
          const cpu = /^\d+(?:\.\d+)?%$/.test(rawCpu) ? Number(rawCpu.slice(0, -1)) : null;
          return [containerdContainerId(row.ID), { cpu, memory: memory && memory !== '--' ? bytes(memory) : null }];
        }))
      };
    },
    async containerProperties(id: unknown): Promise<ContainerProperties> {
      const [info, editable] = await Promise.all([inspectContainer(id), resourceEditingSupported()]);
      const details = containerPropertiesFromInspect(info, true);
      const digest = /(?:^|@)(sha256:[a-f0-9]{64})$/.exec(details.imageId)?.[1];
      return { ...details, imageId: digest ?? '', resources: editable ? inspectResources(info) : null };
    },
    async containerConfiguration(id: unknown) {
      const info = await inspectContainer(id);
      info.Image = pinnedImage(info);
      return configurationFromInspect(info);
    },
    async reconfigureContainer(value: unknown, input: unknown): Promise<void> {
      const id = containerdContainerId(value);
      const info = await inspectContainer(id);
      info.Image = pinnedImage(info);
      const current = configurationFromInspect(info);
      const next = checkedConfiguration(input, current);
      validatePortBindings(next.ports);
      rejectStaticAddresses(info.NetworkSettings);
      const config = object(info.Config);
      const host = object(info.HostConfig);
      const { options } = containerCreateArguments({ ...next, image: { source: 'local', id: current.imageId } });
      const args = ['create', '--pull=never', ...options.flat(), `--network=${next.networkMode}`, `--entrypoint=${next.entrypoint[0] ?? ''}`];
      if (next.workingDirectory) args.push(`--workdir=${next.workingDirectory}`);
      if (typeof host.CpuShares === 'number' && host.CpuShares > 0) args.push(`--cpu-shares=${host.CpuShares}`);
      if (typeof host.Memory === 'number' && host.Memory > 0) args.push(`--memory=${host.Memory}`);
      const policy = host.RestartPolicy == null ? {} : object(host.RestartPolicy);
      if (typeof policy.Name === 'string' && policy.Name && policy.Name !== 'no') {
        const retries = policy.Name === 'on-failure' && typeof policy.MaximumRetryCount === 'number' && policy.MaximumRetryCount > 0
          ? `:${policy.MaximumRetryCount}` : '';
        args.push(`--restart=${policy.Name}${retries}`);
      }
      if (typeof config.User === 'string' && config.User) args.push(`--user=${config.User}`);
      args.push('--', current.imageId, ...next.entrypoint.slice(1), ...next.command);
      await restartWithConfiguration(id, current, next, {
        stop: () => run(['stop', '--', id], 120_000).then(() => undefined),
        rename: (target, name) => run(['rename', '--', target, name]).then(() => undefined),
        create: async () => containerdContainerId((await run(args, 120_000)).trim()),
        start: (target) => run(['start', '--', target], 120_000).then(() => undefined),
        remove: (target) => run(['rm', '--force', '--', target], 120_000).then(() => undefined)
      });
    },
    async updateContainerResources(value: unknown, expected: unknown, input: unknown): Promise<ContainerResourceUpdateResult> {
      const id = containerdContainerId(value);
      const changes = validateContainerResourceChanges(input);
      const previous = validateExpectedResources(expected);
      if (!await resourceEditingSupported()) throw new Error('The installed nerdctl version does not support resource editing');
      const current = inspectResources(await inspectContainer(id));
      if ((changes.cpuShares !== undefined && current.cpuShares !== previous.cpuShares) ||
          (changes.memoryBytes !== undefined && (current.memoryBytes !== previous.memoryBytes || current.memorySwapBytes !== previous.memorySwapBytes))) {
        throw new Error('Container resources changed outside the application; reload before saving');
      }
      try {
        await run(['update',
          ...(changes.cpuShares !== undefined ? [`--cpu-shares=${changes.cpuShares}`] : []),
          ...(changes.memoryBytes !== undefined ? [`--memory=${changes.memoryBytes}`] : []), '--', id]);
        const resources = inspectResources(await inspectContainer(id));
        const keys: (keyof ContainerResourceChanges)[] = ['cpuShares', 'memoryBytes'];
        return { status: 'verified', resources, unapplied: keys.filter((key) => changes[key] !== undefined && changes[key] !== resources[key]), warnings: [] };
      } catch (error) {
        return { status: 'unverified', detail: errorDetail(error), warnings: [] };
      }
    },
    async image(value: unknown): Promise<ContainerImage> {
      const container = await inspectContainer(value);
      const key = imageKey(container.Image);
      const entry = (await images()).find(({ id, reference }) => id === key || reference === key);
      if (!entry) throw new Error('The container image is not available in the selected namespace');
      return inspectImage(entry.id);
    },
    async listImages(): Promise<ImageSummary[]> {
      const [entries, containers] = await Promise.all([images(), listContainers()]);
      const used = new Set(containers.map((item) => item.imageId));
      return entries.map((entry) => ({ ...entry, inUse: used.has(entry.id) || (entry.reference !== null && used.has(entry.reference)) }));
    },
    async imageHistory(value: unknown): Promise<ImageHistoryEntry[]> {
      return rows(await run(['history', '--human=false', '--no-trunc', '--format', json, '--', imageId(value)])).map((row) => ({
        created: timestamp(row.CreatedAt), createdBy: text(row.CreatedBy), size: bytes(row.Size)
      }));
    },
    async pullPublicHubImage(repository: unknown, tag: unknown, progress?: (detail: ImageTransferProgress) => void) {
      await pull(publicImage(repository, tag), progress);
    },
    async pullHubImage(repository: unknown, tag: unknown, credentials: RegistryCredentials, progress?: (detail: ImageTransferProgress) => void) {
      await pull(publicImage(repository, tag), progress, credentials);
    },
    async createContainer(value: unknown, progress?: (stage: ContainerCreateStage, detail?: ImageTransferProgress) => void) {
      const request = validateContainerCreate(value);
      validatePortBindings(request.ports);
      const { image, options } = containerCreateArguments(request);
      if (request.image.source === 'hub') {
        progress?.('pulling');
        await pull(publicImage(request.image.repository, request.image.tag), (detail) => progress?.('pulling', detail));
      }
      progress?.('creating');
      const id = containerdContainerId((await run(['create', '--pull=never', ...options.flat(), '--', image, ...request.command], 120_000)).trim());
      if (request.start) {
        progress?.('starting');
        try {
          await run(['start', '--', id], 120_000);
        } catch (error) {
          throw new ContainerStartError(id, errorDetail(error));
        }
      }
      return { id, started: request.start };
    },
    async runImage(value: unknown, name: unknown): Promise<void> {
      const id = imageId(value);
      if (typeof name !== 'string' || (name !== '' && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name))) throw new Error('Invalid container name');
      await run(['run', '--detach', '--pull=never', ...(name ? ['--name', name] : []), '--', id], 120_000);
    },
    async perform(action: unknown, value: unknown): Promise<void> {
      const id = containerdContainerId(value);
      if (action === 'remove') await run(['rm', '--force', '--', id], 120_000);
      else if (action === 'start' || action === 'stop' || action === 'restart' || action === 'pause' || action === 'unpause') {
        await run([action, '--', id], 120_000);
      } else throw new Error('Invalid container action');
    },
    async tagImage(value: unknown, reference: unknown): Promise<void> {
      const id = imageId(value);
      const destination = taggedImageReference(reference);
      if (!destination) throw new ColimaError('invalidImageReference');
      const entries = await images();
      const source = entries.find((entry) => entry.id === id && entry.reference !== null) ?? entries.find((entry) => entry.id === id);
      if (!source) throw new Error('Containerd image was not found');
      const existing = entries.find((entry) => entry.reference === destination.reference);
      if (existing && existing.id !== id) throw new ColimaError('imageTagConflict', { image: destination.reference });
      if (!existing) await run(['tag', '--', source.reference ?? id, destination.reference]);
    },
    async pushImage(value: unknown, credentials: RegistryCredentials | null, progress: (detail: ImageTransferProgress) => void): Promise<void> {
      const { reference } = await assertCurrentTag(value);
      const destination = taggedImageReference(reference);
      if (!destination) throw new ColimaError('invalidImageReference');
      await transfer(['push', '--', destination.reference], progress, destination.dockerHub ? credentials ?? undefined : undefined);
    },
    async removeImage(value: unknown): Promise<void> {
      const { id, reference } = await assertCurrentTag(value);
      await run(['rmi', '--', reference ?? id], 120_000);
    }
  };
}
