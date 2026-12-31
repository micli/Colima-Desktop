// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Docker volume adapter for one Colima socket. Clone is intentionally not part
// of VolumeRuntime: containerd's nerdctl volume commands cannot reproduce a
// Docker archive copy, so only this adapter exposes it.
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import Docker from 'dockerode';
import { dockerConnectionOptions } from '../../dockerEndpoint';
import { errorDetail } from '../../errors';
import type { DockerVolumeRuntime } from '../runtime/contracts';
import type { BindMountSummary, VolumeContainerRef, VolumeSizeReport, VolumeSnapshot } from '../../types';
import { isAnonymousVolume, stringLabels, volumeInActiveUse, volumeName } from '../../volumes';

const helperImage = 'busybox:latest';
const cloneLabel = 'io.colima-desktop.clone';

function mounts(containers: Docker.ContainerInfo[]): Map<string, { inUse: boolean; active: boolean }> {
  const result = new Map<string, { inUse: boolean; active: boolean }>();
  for (const container of containers) {
    if (!Array.isArray(container.Mounts)) throw new Error('Docker did not return container mounts');
    for (const mount of container.Mounts) {
      if (mount.Type !== 'volume' || !mount.Name) continue;
      const previous = result.get(mount.Name);
      result.set(mount.Name, {
        inUse: true,
        active: !!previous?.active || !['created', 'exited', 'dead'].includes(container.State)
      });
    }
  }
  return result;
}

function containerIdentity(container: Docker.ContainerInfo): { id: string; name: string; state: string } | null {
  if (typeof container.Id !== 'string' || !container.Id) return null;
  const name = Array.isArray(container.Names) && typeof container.Names[0] === 'string'
    ? container.Names[0].replace(/^\//, '') : '';
  return { id: container.Id, name: name || container.Id.slice(0, 12), state: typeof container.State === 'string' ? container.State : '' };
}

function volumeContainers(containers: Docker.ContainerInfo[]): Map<string, VolumeContainerRef[]> {
  const result = new Map<string, VolumeContainerRef[]>();
  for (const container of containers) {
    if (!Array.isArray(container.Mounts)) throw new Error('Docker did not return container mounts');
    const identity = containerIdentity(container);
    for (const mount of container.Mounts) {
      if (mount.Type !== 'volume' || !mount.Name || !identity) continue;
      const references = result.get(mount.Name) ?? [];
      references.push({
        containerId: identity.id, containerName: identity.name, state: identity.state,
        destination: typeof mount.Destination === 'string' ? mount.Destination : '',
        readOnly: mount.RW === false
      });
      result.set(mount.Name, references);
    }
  }
  return result;
}

function bindMounts(containers: Docker.ContainerInfo[]): BindMountSummary[] {
  const result: BindMountSummary[] = [];
  for (const container of containers) {
    for (const mount of container.Mounts) {
      if (mount.Type !== 'bind') continue;
      const identity = containerIdentity(container);
      if (!identity || typeof mount.Source !== 'string' || !mount.Source ||
          typeof mount.Destination !== 'string' || !mount.Destination ||
          typeof mount.RW !== 'boolean') {
        throw new Error('Docker did not return complete bind mount details');
      }
      result.push({
        containerId: identity.id, containerName: identity.name, containerState: identity.state,
        source: mount.Source, destination: mount.Destination, readOnly: !mount.RW
      });
    }
  }
  return result;
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function driverOptions(value: unknown): Record<string, string> | null {
  if (value == null) return null;
  return stringLabels(value);
}

function isNotFound(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'statusCode' in error && error.statusCode === 404;
}

function creationTime(volume: Docker.VolumeInspectInfo): string {
  if (!('CreatedAt' in volume) || typeof volume.CreatedAt !== 'string' || !volume.CreatedAt) {
    throw new Error('Docker did not provide the source volume creation time');
  }
  return volume.CreatedAt;
}

export function createVolumeService(socketPath = path.join(os.homedir(), '.colima', 'default', 'docker.sock')): DockerVolumeRuntime {
  const docker = new Docker({ ...dockerConnectionOptions(socketPath), timeout: 10_000 });
  const usageDocker = new Docker({ ...dockerConnectionOptions(socketPath), timeout: 120_000 });

  async function currentMounts() {
    return mounts(await docker.listContainers({ all: true }));
  }

  return {
    async list(): Promise<VolumeSnapshot> {
      const [result, containers] = await Promise.all([docker.listVolumes(), docker.listContainers({ all: true })]);
      const used = mounts(containers);
      const references = volumeContainers(containers);
      return {
        runtime: 'docker',
        volumes: (result.Volumes ?? []).map((volume) => {
          const labels = stringLabels(volume.Labels);
          const containersUsing = references.get(volume.Name) ?? [];
          return {
            name: volume.Name,
            driver: optionalText(volume.Driver),
            created: 'CreatedAt' in volume && typeof volume.CreatedAt === 'string' ? volume.CreatedAt : null,
            inUse: used.get(volume.Name)?.inUse ?? containersUsing.length > 0,
            active: used.get(volume.Name)?.active ?? volumeInActiveUse(containersUsing.map((item) => item.state)),
            anonymous: isAnonymousVolume(volume.Name, labels),
            labels,
            mountpoint: optionalText(volume.Mountpoint),
            scope: optionalText(volume.Scope),
            options: driverOptions(volume.Options),
            containers: containersUsing
          };
        }),
        bindMounts: bindMounts(containers),
        warnings: result.Warnings ?? []
      };
    },

    async create(name: unknown): Promise<void> {
      await docker.createVolume({ Name: volumeName(name) });
    },

    async sizes(): Promise<VolumeSizeReport> {
      const result: unknown = await new Promise((resolve, reject) => {
        usageDocker.modem.dial({
          path: '/system/df?',
          method: 'GET',
          options: { type: 'volume', verbose: true },
          statusCodes: { 200: true, 500: 'server error' }
        }, (error, data) => error ? reject(error) : resolve(data));
      });
      if (!result || typeof result !== 'object') {
        throw new Error('Invalid Docker volume usage information');
      }
      let volumes: unknown;
      if ('VolumeUsage' in result && result.VolumeUsage && typeof result.VolumeUsage === 'object') {
        volumes = 'Items' in result.VolumeUsage ? result.VolumeUsage.Items : [];
      } else if ('Volumes' in result) {
        volumes = result.Volumes;
      }
      if (volumes !== null && !Array.isArray(volumes)) throw new Error('Invalid Docker volume usage information');
      const sizes: Record<string, number | null> = Object.create(null);
      for (const volume of volumes ?? []) {
        if (!volume || typeof volume !== 'object' || !('Name' in volume) || typeof volume.Name !== 'string') {
          throw new Error('Invalid Docker volume usage entry');
        }
        const usage: unknown = 'UsageData' in volume ? volume.UsageData : null;
        const size = usage && typeof usage === 'object' && 'Size' in usage ? usage.Size : null;
        sizes[volume.Name] = typeof size === 'number' && Number.isFinite(size) && size >= 0 ? size : null;
      }
      return { available: true, sizes };
    },

    async remove(name: unknown): Promise<void> {
      await docker.getVolume(volumeName(name)).remove({ force: false });
    },

    async clone(sourceValue: unknown, destinationValue: unknown): Promise<void> {
      const source = volumeName(sourceValue);
      const destination = volumeName(destinationValue);
      if (source === destination) throw new Error('Source and destination volumes must differ');
      const sourceInfo = await docker.getVolume(source).inspect();
      const created = creationTime(sourceInfo);
      async function verifySource() {
        const current = await docker.getVolume(source).inspect();
        if (creationTime(current) !== created || current.Driver !== sourceInfo.Driver) {
          throw new Error('Source volume changed during cloning');
        }
      }
      if ((await currentMounts()).get(source)?.active) throw new Error('Stop all running containers using this volume before cloning');
      const existing = await docker.listVolumes();
      if (existing.Warnings?.length) throw new Error(`Unable to verify volume names: ${existing.Warnings.join('; ')}`);
      if ((existing.Volumes ?? []).some((volume) => volume.Name === destination)) throw new Error('Destination volume already exists');
      try {
        await docker.getImage(helperImage).inspect();
      } catch (error) {
        if (isNotFound(error)) throw new Error(`Clone requires the local ${helperImage} image; download it separately`);
        throw error;
      }

      const copier = new Docker({ ...dockerConnectionOptions(socketPath), timeout: 120_000 });
      const token = randomUUID();
      const helpers: Docker.Container[] = [];
      let destinationAttempted = false;
      let destinationCreated = false;
      let copied = false;
      let helperCreationUncertain = false;
      let failure: unknown;
      const cleanupErrors: string[] = [];
      try {
        destinationAttempted = true;
        const target = await docker.createVolume({ Name: destination, Driver: 'local', Labels: { [cloneLabel]: token } });
        const details = await target.inspect();
        if (details.Labels?.[cloneLabel] !== token) throw new Error('Destination volume already exists');
        destinationCreated = true;
        for (const [name, mode] of [[source, 'ro,nocopy'], [destination, 'nocopy']] as const) {
          helperCreationUncertain = true;
          const container = await docker.createContainer({
            Image: helperImage,
            Cmd: ['true'],
            Labels: { [cloneLabel]: token },
            HostConfig: { NetworkMode: 'none', Binds: [`${name}:/volume:${mode}`] }
          });
          helpers.push(container);
          helperCreationUncertain = false;
        }
        const sourceHelper = helpers[0];
        const destinationHelper = helpers[1];
        if (!sourceHelper || !destinationHelper) throw new Error('Unable to prepare volume copy');
        const reader = copier.getContainer(sourceHelper.id);
        const writer = copier.getContainer(destinationHelper.id);
        if ((await currentMounts()).get(source)?.active) throw new Error('A container started using the source volume');
        await verifySource();
        if ((await target.inspect()).Labels?.[cloneLabel] !== token) throw new Error('Destination volume changed during cloning');
        const archive = await reader.getArchive({ path: '/volume/.' });
        try {
          await writer.putArchive(archive, { path: '/volume', noOverwriteDirNonDir: true });
        } catch (error) {
          if (archive instanceof Readable) archive.destroy();
          throw error;
        }
        if ((await currentMounts()).get(source)?.active) throw new Error('A container started using the source volume during the copy');
        await verifySource();
        copied = true;
      } catch (error) {
        failure = error;
      } finally {
        for (const helper of helpers) {
          try {
            await helper.remove({ force: false });
          } catch (error) {
            cleanupErrors.push(`${helper.id}: ${errorDetail(error)}`);
          }
        }
      }
      if (failure || cleanupErrors.length) {
        const details = [
          failure ? errorDetail(failure) : 'The volume was copied',
          destinationCreated && !copied ? `The incomplete volume ${destination} remains; inspect it before use` :
            destinationAttempted && !destinationCreated ? `Volume ${destination} may exist; inspect it before retrying` : '',
          helperCreationUncertain ? `A temporary container with label ${cloneLabel}=${token} may remain` : '',
          cleanupErrors.length ? `Unable to remove temporary containers: ${cleanupErrors.join('; ')}` : ''
        ].filter(Boolean).join('. ');
        throw new Error(details);
      }
    }
  };
}
