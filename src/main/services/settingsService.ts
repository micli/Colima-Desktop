// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Reads and writes one Colima profile's YAML without dropping keys this app
// does not edit. Saving does not restart the VM. A changed revision means
// another writer touched the file and the save must be rejected.
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isMap, parseDocument } from 'yaml';
import { defaultProfileCpu, defaultProfileDisk, defaultProfileMemory, isIncusRuntime, maximumProfileDisk, normalizeCreateResources } from '../../colimaProfiles';
import type { ColimaRuntime, HostCapacity } from '../../colimaProfiles';
import { parseJson } from '../../errors';
import { defaultRegistryMirrors, registryMirrorLimit, validRegistryMirror } from '../../registryMirrors';
import type { ColimaSettings, ColimaSettingsChanges, ProfileCreateDefaults } from '../../types';

function missing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

const configurationWrites = new Map<string, Promise<void>>();

function enqueueConfigurationWrite<T>(file: string, operation: () => Promise<T>): Promise<T> {
  const previous = configurationWrites.get(file) ?? Promise.resolve();
  const run = previous.then(operation, operation);
  const settled = run.then(() => undefined, () => undefined);
  configurationWrites.set(file, settled);
  void settled.finally(() => {
    if (configurationWrites.get(file) === settled) configurationWrites.delete(file);
  });
  return run;
}

function reloadRequired(error: unknown): boolean {
  return error instanceof Error && /reload (?:them )?before applying/.test(error.message);
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.stat(file);
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

export async function configDirectory(home: string, environment: NodeJS.ProcessEnv, platform: NodeJS.Platform): Promise<string> {
  if (environment.COLIMA_HOME && await exists(environment.COLIMA_HOME)) return environment.COLIMA_HOME;
  const legacy = path.join(home, '.colima');
  if (await exists(legacy)) return legacy;
  const xdg = environment.XDG_CONFIG_HOME || path.join(home, '.config');
  const xdgColima = path.join(xdg, 'colima');
  if (environment.XDG_CONFIG_HOME || await exists(xdgColima) || platform !== 'darwin') return xdgColima;
  return legacy;
}

export async function inheritsIncusRuntime(profile: string, home = os.homedir(), environment = process.env,
  platform = process.platform): Promise<boolean> {
  const root = await configDirectory(home, environment, platform);
  for (const file of [path.join(root, profile, 'colima.yaml'), path.join(root, '_templates', 'default.yaml')]) {
    let text: string;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch (error) {
      if (missing(error)) continue;
      throw error;
    }
    const config = parseDocument(text, { uniqueKeys: true });
    if (config.errors.length || !isMap(config.contents)) throw new Error('Cannot verify the Colima runtime configuration');
    const runtime = config.get('runtime');
    if (typeof runtime === 'string' && runtime) return isIncusRuntime(runtime);
  }
  return false;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${name} configuration`);
  return value as Record<string, unknown>;
}

function jsonObject(value: string, name: string): Record<string, unknown> {
  return record(parseJson(value, `${name} configuration`), name);
}

export async function newProfileUsesDefaultMirrors(options: {
  home?: string;
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  runtime?: ColimaRuntime;
} = {}): Promise<boolean> {
  if (options.runtime && options.runtime !== 'docker') return false;
  const directory = await configDirectory(options.home ?? os.homedir(), options.environment ?? process.env, options.platform ?? process.platform);
  let text: string;
  try {
    text = await fs.readFile(path.join(directory, '_templates', 'default.yaml'), 'utf8');
  } catch (error) {
    if (missing(error)) return true;
    throw error;
  }
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length) throw document.errors[0];
  if (!isMap(document.contents)) throw new Error('Colima template must be a YAML mapping');
  const data = record(document.toJS({ maxAliasCount: 100 }), 'Colima template');
  const runtime = options.runtime ?? data.runtime;
  if (runtime != null && runtime !== 'docker') return false;
  const docker = data.docker == null ? {} : record(data.docker, 'Docker');
  return !Object.hasOwn(docker, 'registry-mirrors');
}

function parseMounts(value: string): unknown[] | null {
  const parsed: unknown = parseJson(value, 'mounts configuration');
  if (parsed === null) return null;
  if (!Array.isArray(parsed)) throw new Error('Mounts must be a JSON array or null');
  for (const item of parsed) {
    const mount = record(item, 'mount');
    if (typeof mount.location !== 'string' || !mount.location ||
        !(path.isAbsolute(mount.location) || mount.location === '~' || mount.location.startsWith('~/')) ||
        /\s|\0/.test(mount.location) ||
        (mount.mountPoint !== undefined && (typeof mount.mountPoint !== 'string' ||
          !path.isAbsolute(mount.mountPoint) || /\s|\0/.test(mount.mountPoint))) ||
        typeof mount.writable !== 'boolean') {
      throw new Error('Each mount needs a valid path and a writable boolean');
    }
  }
  return parsed;
}

function parseConfig(text: string, revision: number, platform: NodeJS.Platform, architecture: string): ColimaSettings {
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length) throw document.errors[0];
  if (!isMap(document.contents)) throw new Error('Colima configuration must be a YAML mapping');
  const data = record(document.toJS({ maxAliasCount: 100 }), 'Colima');
  if (typeof data.runtime !== 'string' || !data.runtime) throw new Error('Colima configuration has no runtime');
  if (!Number.isInteger(data.cpu) || typeof data.cpu !== 'number' || data.cpu < 1 ||
      typeof data.memory !== 'number' || !Number.isFinite(data.memory) || data.memory <= 0 ||
      !Number.isInteger(data.disk) || typeof data.disk !== 'number' || data.disk < 1) {
    throw new Error('Invalid CPU, memory, or disk configuration');
  }
  const kubernetes = data.kubernetes == null ? {} : record(data.kubernetes, 'Kubernetes');
  const network = data.network == null ? {} : record(data.network, 'network');
  const docker = data.docker == null ? {} : record(data.docker, 'Docker');
  const mirrors: unknown = docker['registry-mirrors'];
  if (kubernetes.enabled !== undefined && typeof kubernetes.enabled !== 'boolean') throw new Error('Invalid Kubernetes setting');
  if (network.dns != null && (!Array.isArray(network.dns) ||
      !network.dns.every((entry: unknown) => typeof entry === 'string' && isIP(entry)))) throw new Error('Invalid DNS configuration');
  if (data.mounts != null && !Array.isArray(data.mounts)) throw new Error('Invalid mounts configuration');
  return {
    revision,
    runtime: data.runtime,
    modelRunner: platform === 'darwin' && architecture === 'arm64' && data.runtime === 'docker' &&
      data.vmType === 'krunkit' && (data.modelRunner === 'docker' || data.modelRunner === 'ramalama')
      ? data.modelRunner : null,
    cpu: data.cpu,
    memory: data.memory,
    disk: data.disk,
    kubernetes: kubernetes.enabled === true,
    docker: JSON.stringify(docker, null, 2),
    registryMirrors: mirrors == null ? [] : Array.isArray(mirrors) && mirrors.every((item: unknown) => typeof item === 'string')
      ? mirrors : null,
    mounts: JSON.stringify(data.mounts ?? null, null, 2),
    dns: network.dns == null ? [] : network.dns,
    ...hostCapacity()
  };
}

export function hostCapacity(): HostCapacity {
  return {
    hostCpus: Math.max(1, os.availableParallelism()),
    hostMemory: Math.max(1, Math.floor(os.totalmem() / 1024 ** 3))
  };
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export async function profileCreateDefaults(options: {
  home?: string;
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
} = {}): Promise<ProfileCreateDefaults> {
  const host = hostCapacity();
  const fallback: ProfileCreateDefaults = {
    cpu: Math.min(defaultProfileCpu, host.hostCpus),
    memory: Math.min(defaultProfileMemory, host.hostMemory),
    disk: defaultProfileDisk,
    ...host
  };
  const directory = await configDirectory(options.home ?? os.homedir(), options.environment ?? process.env, options.platform ?? process.platform);
  let text: string;
  try {
    text = await fs.readFile(path.join(directory, '_templates', 'default.yaml'), 'utf8');
  } catch (error) {
    if (missing(error)) return fallback;
    throw error;
  }
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length) throw document.errors[0];
  if (!isMap(document.contents)) throw new Error('Colima template must be a YAML mapping');
  const data = record(document.toJS({ maxAliasCount: 100 }), 'Colima template');
  const cpu = finiteNumber(data.cpu);
  const memory = finiteNumber(data.memory);
  const disk = finiteNumber(data.disk);
  const resources = normalizeCreateResources({
    cpu: cpu !== undefined && Number.isInteger(cpu) && cpu >= 1 ? Math.min(cpu, host.hostCpus) : fallback.cpu,
    memory: memory !== undefined && memory >= 1 ? Math.min(memory, host.hostMemory) : fallback.memory,
    disk: disk !== undefined && Number.isSafeInteger(disk) && disk >= 1 && disk <= maximumProfileDisk ? disk : fallback.disk
  }, host);
  return resources ? { ...resources, ...host } : fallback;
}

function validateChanges(value: unknown, current: ColimaSettings, minimumDisk: number): ColimaSettingsChanges {
  const changes = record(value, 'settings');
  const allowed = new Set(['cpu', 'memory', 'disk', 'kubernetes', 'docker', 'registryMirrors', 'mounts', 'dns', 'modelRunner']);
  if (!Object.keys(changes).length || Object.keys(changes).some((key) => !allowed.has(key))) throw new Error('Invalid settings changes');
  if ('cpu' in changes && (typeof changes.cpu !== 'number' || !Number.isInteger(changes.cpu) ||
      changes.cpu < 1 || changes.cpu > Math.max(current.hostCpus, current.cpu))) throw new Error('Invalid CPU count');
  if ('memory' in changes && (typeof changes.memory !== 'number' || !Number.isFinite(changes.memory) ||
      changes.memory < 1 || changes.memory > Math.max(current.hostMemory, current.memory))) throw new Error('Invalid memory size');
  if ('disk' in changes && (typeof changes.disk !== 'number' || !Number.isSafeInteger(changes.disk) ||
      changes.disk < Math.max(current.disk, minimumDisk))) throw new Error('Colima disks cannot be reduced');
  if ('kubernetes' in changes && typeof changes.kubernetes !== 'boolean') throw new Error('Invalid Kubernetes setting');
  if (changes.kubernetes === true && current.runtime !== 'docker' && current.runtime !== 'containerd') {
    throw new Error('Kubernetes requires the Docker or containerd runtime');
  }
  if ('docker' in changes) {
    if (current.runtime !== 'docker') throw new Error('The default instance does not use the Docker runtime');
    if (typeof changes.docker !== 'string' || changes.docker.length > 1024 * 1024) throw new Error('Invalid Docker configuration');
    jsonObject(changes.docker, 'Docker');
  }
  if ('registryMirrors' in changes) {
    if (current.runtime !== 'docker') throw new Error('The selected instance does not use the Docker runtime');
    if (!Array.isArray(changes.registryMirrors) || changes.registryMirrors.length > registryMirrorLimit ||
        !changes.registryMirrors.every(validRegistryMirror)) throw new Error('Invalid registry mirror URL');
  }
  if ('mounts' in changes) {
    if (typeof changes.mounts !== 'string' || changes.mounts.length > 1024 * 1024) throw new Error('Invalid mounts configuration');
    parseMounts(changes.mounts);
  }
  if ('dns' in changes && (!Array.isArray(changes.dns) || changes.dns.length > 20 ||
      !changes.dns.every((item: unknown) => typeof item === 'string' && isIP(item)))) throw new Error('Invalid DNS servers');
  if ('modelRunner' in changes && (current.modelRunner === null ||
      (changes.modelRunner !== 'docker' && changes.modelRunner !== 'ramalama'))) {
    throw new Error('Model runner selection is unavailable');
  }
  return changes as ColimaSettingsChanges;
}

export function createSettingsService(options: {
  home?: string;
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  architecture?: string;
  profile?: string;
} = {}) {
  const home = options.home ?? os.homedir();
  const environment = options.environment ?? process.env;
  const platform = options.platform ?? process.platform;
  const architecture = options.architecture ?? os.arch();
  let version = 0;
  let loaded: { location: string; file: string; text: string; settings: ColimaSettings } | null = null;

  async function load(): Promise<ColimaSettings | null> {
    const directory = await configDirectory(home, environment, platform);
    const config = path.join(directory, options.profile ?? 'default', 'colima.yaml');
    let file: string;
    try {
      file = await fs.realpath(config);
    } catch (error) {
      if (missing(error)) {
        loaded = null;
        return null;
      }
      throw error;
    }
    const text = await fs.readFile(file, 'utf8');
    const settings = parseConfig(text, ++version, platform, architecture);
    loaded = { location: config, file, text, settings };
    return settings;
  }

  async function save(revision: unknown, input: unknown, minimumDisk = 0): Promise<ColimaSettings> {
    if (!loaded || revision !== loaded.settings.revision) throw new Error('Settings changed; reload them before applying');
    const previous = loaded;
    const changes = validateChanges(input, previous.settings, minimumDisk);
    // Mirror setup and the settings page can save the same file. Queue the check and rename together.
    return enqueueConfigurationWrite(previous.file, async () => {
      if (!loaded || loaded.file !== previous.file || revision !== loaded.settings.revision) {
        throw new Error('Settings changed; reload them before applying');
      }
      if (await fs.realpath(previous.location) !== previous.file || await fs.readFile(previous.file, 'utf8') !== previous.text) {
        throw new Error('Colima configuration changed externally; reload before applying');
      }
      const document = parseDocument(previous.text, { uniqueKeys: true });
      for (const key of ['cpu', 'memory', 'disk'] as const) {
        if (changes[key] !== undefined) document.set(key, changes[key]);
      }
      if (changes.kubernetes !== undefined) {
        if (document.get('kubernetes') == null) document.set('kubernetes', {});
        document.setIn(['kubernetes', 'enabled'], changes.kubernetes);
      }
      if (changes.docker !== undefined) {
        const docker = jsonObject(changes.docker, 'Docker');
        if (changes.registryMirrors !== undefined) docker['registry-mirrors'] = changes.registryMirrors;
        document.set('docker', docker);
      } else if (changes.registryMirrors !== undefined) {
        if (!isMap(document.get('docker', true))) {
          document.set('docker', document.createNode(jsonObject(previous.settings.docker, 'Docker')));
        }
        document.setIn(['docker', 'registry-mirrors'], changes.registryMirrors);
      }
      if (changes.mounts !== undefined) document.set('mounts', parseMounts(changes.mounts));
      if (changes.modelRunner !== undefined) document.set('modelRunner', changes.modelRunner);
      if (changes.dns !== undefined) {
        if (document.get('network') == null) document.set('network', {});
        document.setIn(['network', 'dns'], changes.dns);
      }
      const text = document.toString();
      const settings = parseConfig(text, ++version, platform, architecture);
      const mode = (await fs.stat(previous.file)).mode & 0o777;
      const temporary = path.join(path.dirname(previous.file), `.${path.basename(previous.file)}.${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temporary, text, { flag: 'wx', mode });
        if (await fs.realpath(previous.location) !== previous.file || await fs.readFile(previous.file, 'utf8') !== previous.text) {
          throw new Error('Colima configuration changed externally; reload before applying');
        }
        await fs.rename(temporary, previous.file);
      } finally {
        try {
          await fs.unlink(temporary);
        } catch (error) {
          if (!missing(error)) throw error;
        }
      }
      loaded = { location: previous.location, file: previous.file, text, settings };
      return settings;
    });
  }

  async function initializeDefaultMirrors(): Promise<'missing' | 'unchanged' | 'configured'> {
    for (let attempt = 0; ; attempt++) {
      const current = await load();
      if (!current) return 'missing';
      if (current.runtime !== 'docker' || Object.hasOwn(jsonObject(current.docker, 'Docker'), 'registry-mirrors')) return 'unchanged';
      try {
        await save(current.revision, { registryMirrors: [...defaultRegistryMirrors] });
        return 'configured';
      } catch (error) {
        if (attempt === 1 || !reloadRequired(error)) throw error;
      }
    }
  }

  return { load, save, initializeDefaultMirrors };
}
