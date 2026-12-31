// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// containerd volume adapter. Lists, creates, and removes volumes in the default
// namespace. Sizes are reported only when this nerdctl accepts `--size`; clone
// is unsupported and is not part of this adapter.
import type { ContainerdVolumeRuntime } from '../runtime/contracts';
import { containerdNamespace } from '../../colimaProfiles';
import { errorDetail } from '../../errors';
import type { BindMountSummary, VolumeContainerRef, VolumeSizeReport, VolumeSnapshot, VolumeSummary } from '../../types';
import { isAnonymousVolume, stringLabels, volumeInActiveUse, volumeName } from '../../volumes';
import { containerdContainerId } from './containerdService';

type Runner = (args: string[], timeout?: number) => Promise<string>;

const inspectTimeout = 120_000;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid nerdctl volume');
  return value as Record<string, unknown>;
}

function jsonValues(output: string): unknown[] {
  const trimmed = output.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    try {
      return trimmed.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line) as unknown);
    } catch (error) {
      throw new Error('Invalid nerdctl volume JSON', { cause: error });
    }
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function detectVolumeSize(run: Runner): Promise<boolean> {
  return run(['volume', 'inspect', '--help']).then((help) => help.includes('--size'), (error: unknown) => {
    if (/\bunknown command\b/i.test(errorDetail(error))) return false;
    throw error;
  });
}

async function inspect(run: Runner, names: string[], size: boolean): Promise<Map<string, Record<string, unknown>>> {
  const result = new Map<string, Record<string, unknown>>();
  for (let offset = 0; offset < names.length; offset += 64) {
    const batch = names.slice(offset, offset + 64);
    const output = await run(['volume', 'inspect', ...(size ? ['--size'] : []), '--format', '{{json .}}', '--', ...batch], inspectTimeout);
    for (const value of jsonValues(output)) {
      const volume = record(value);
      const name = text(volume.Name);
      if (!name) throw new Error('Invalid nerdctl volume name');
      result.set(name, volume);
    }
  }
  for (const name of names) {
    if (!result.has(name)) throw new Error(`nerdctl did not return volume ${name}`);
  }
  return result;
}

function summary(name: string, volume: Record<string, unknown>, references: VolumeContainerRef[]): VolumeSummary {
  const labels = stringLabels(volume.Labels);
  return {
    name,
    driver: null,
    created: null,
    inUse: references.length > 0,
    active: volumeInActiveUse(references.map((item) => item.state)),
    anonymous: isAnonymousVolume(name, labels),
    labels,
    mountpoint: text(volume.Mountpoint),
    scope: null,
    options: null,
    containers: references
  };
}

function byteSize(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  return value == null ? 0 : null;
}

export function createContainerdVolumeService(run: Runner): ContainerdVolumeRuntime {
  let sizeSupport: Promise<boolean> | undefined;
  async function names(): Promise<string[]> {
    return (await run(['volume', 'ls', '--quiet'])).split(/\r?\n/).map((name) => name.trim()).filter(Boolean).map(volumeName);
  }

  async function containerUsage(): Promise<{ volumes: Map<string, VolumeContainerRef[]>; bindMounts: BindMountSummary[] }> {
    const ids = (await run(['ps', '--all', '--no-trunc', '--quiet'])).split(/\s+/).filter(Boolean).map(containerdContainerId);
    const volumes = new Map<string, VolumeContainerRef[]>();
    const bindMounts: BindMountSummary[] = [];
    for (let offset = 0; offset < ids.length; offset += 64) {
      const batch = ids.slice(offset, offset + 64);
      const inspected = jsonValues(await run(['container', 'inspect', '--mode=dockercompat', '--', ...batch], inspectTimeout));
      if (inspected.length !== batch.length) throw new Error('nerdctl did not return every container');
      for (const [index, value] of inspected.entries()) {
        const container = record(value);
        const id = containerdContainerId(typeof container.Id === 'string' && container.Id ? container.Id : batch[index]);
        const rawName = typeof container.Name === 'string' ? container.Name.replace(/^\//, '') : '';
        const state = record(container.State);
        const status = text(state.Status);
        if (!status) throw new Error('nerdctl did not return the container state');
        const mounts = container.Mounts;
        if (!Array.isArray(mounts)) throw new Error('nerdctl did not return container mounts');
        for (const mountValue of mounts) {
          const mount = record(mountValue);
          if (mount.Type === 'volume') {
            const volume = text(mount.Name);
            const destination = text(mount.Destination);
            if (!volume || !destination || typeof mount.RW !== 'boolean') throw new Error('nerdctl did not return complete volume mount details');
            const references = volumes.get(volume) ?? [];
            references.push({ containerId: id, containerName: rawName || id, state: status, destination, readOnly: !mount.RW });
            volumes.set(volume, references);
          } else if (mount.Type === 'bind') {
            const source = text(mount.Source);
            const destination = text(mount.Destination);
            if (!source || !destination || typeof mount.RW !== 'boolean') throw new Error('nerdctl did not return complete bind mount details');
            bindMounts.push({
              containerId: id, containerName: rawName || id, containerState: status,
              source, destination, readOnly: !mount.RW
            });
          }
        }
      }
    }
    return { volumes, bindMounts };
  }

  return {
    namespace: containerdNamespace,
    async list(): Promise<VolumeSnapshot> {
      const [volumeNames, usage] = await Promise.all([names(), containerUsage()]);
      const details = volumeNames.length ? await inspect(run, volumeNames, false) : new Map<string, Record<string, unknown>>();
      return {
        runtime: 'containerd',
        volumes: volumeNames.map((name) => summary(name, details.get(name) ?? {}, usage.volumes.get(name) ?? [])),
        bindMounts: usage.bindMounts,
        warnings: []
      };
    },
    async sizes(): Promise<VolumeSizeReport> {
      sizeSupport ??= detectVolumeSize(run);
      if (!await sizeSupport) return { available: false, sizes: {} };
      const volumeNames = await names();
      const details = volumeNames.length ? await inspect(run, volumeNames, true) : new Map<string, Record<string, unknown>>();
      const sizes: Record<string, number | null> = Object.create(null);
      for (const name of volumeNames) {
        const size = byteSize(details.get(name)?.Size);
        if (size == null) throw new Error(`nerdctl returned an invalid size for volume ${name}`);
        sizes[name] = size;
      }
      return { available: true, sizes };
    },
    async create(name: unknown): Promise<void> {
      await run(['volume', 'create', '--', volumeName(name)]);
    },
    async remove(name: unknown): Promise<void> {
      await run(['volume', 'rm', '--', volumeName(name)]);
    }
  };
}
