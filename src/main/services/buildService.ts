// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Buildx adapter for one Docker socket. Builders are selected explicitly; this
// module does not change the Buildx CLI default. containerd builds do not come
// through here.
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ImageInfo } from 'dockerode';
import { validBuildArguments } from '../../buildArguments';
import { dockerProcess, parseLoopbackDockerEndpoint } from '../../dockerEndpoint';
import { errorDetail, parseJson } from '../../errors';
import { buildLogLimit } from '../../types';
import type { BuildBuilder, BuildBuilderSelection, BuildHistorySnapshot, BuildMode, BuildRecord, BuildSource } from '../../types';
import { validImageTag } from '../../containerCreation';
import { ColimaError, commandEnvironment } from './colimaService';
import { validRegistryMirror } from '../../registryMirrors';

const executeFile = promisify(execFile);
const jsonFormat = '{{json .}}';

type CommandRunner = (args: string[], signal?: AbortSignal) => Promise<string>;
type BuildCommand = { file: string; env: NodeJS.ProcessEnv };
type BuildRunner = (args: string[], cwd: string, signal: AbortSignal, output: (text: string) => void,
  command?: BuildCommand) => Promise<void>;
type BuildImage = Pick<ImageInfo, 'Id' | 'RepoTags' | 'RepoDigests'>;
const attachmentFormat = '{{range .Attachments}}{{println .Type .Digest}}{{end}}';
const imageIndexTypes = new Set(['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json']);
const imageManifestTypes = new Set(['application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json']);

export class BuildTargetError extends Error {}

export async function dockerfileSource(file: string): Promise<BuildSource> {
  if (!path.isAbsolute(file) || !(await stat(file)).isFile()) throw new Error('Select a regular Dockerfile');
  return { dockerfile: file, context: path.dirname(file) };
}

export function streamBuild(args: string[], cwd: string, signal: AbortSignal, output: (text: string) => void,
  command?: BuildCommand): Promise<void> {
  return new Promise((resolve, reject) => {
    const env = command?.env ?? commandEnvironment();
    const launched = command ? { file: command.file, args, env } : dockerProcess(args, process.platform, env);
    const child = spawn(launched.file, launched.args, {
      cwd, env: launched.env, signal, stdio: ['ignore', 'pipe', 'pipe']
    });
    let pending = '';
    let tail = '';
    let processError: Error | undefined;
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    function settle(error?: Error) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (pending) {
        const text = pending;
        pending = '';
        try {
          output(text);
        } catch (outputError) {
          error ??= outputError instanceof Error ? outputError : new Error(errorDetail(outputError));
        }
      }
      if (error) reject(error);
      else resolve();
    }
    function fail(error: unknown) {
      if (settled) return;
      processError ??= error instanceof Error ? error : new Error(errorDetail(error));
      try {
        child.kill();
      } catch (killError) {
        console.error('Unable to stop build process:', killError);
      }
      settle(processError);
    }
    function flush() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (!pending || settled) return;
      const text = pending;
      pending = '';
      try {
        output(text);
      } catch (error) {
        fail(error);
      }
    }
    function append(text: string) {
      if (settled) return;
      pending = (pending + text).slice(-buildLogLimit);
      tail = (tail + text).slice(-2000);
      timer ??= setTimeout(flush, 60);
    }
    child.stdout.setEncoding('utf8').on('data', append);
    child.stderr.setEncoding('utf8').on('data', append);
    child.stdout.on('error', fail);
    child.stderr.on('error', fail);
    child.on('error', fail);
    child.once('close', (code, killedBy) => {
      if (processError) settle(processError);
      else if (code === 0) settle();
      else settle(new Error(tail.trim() || `Build command exited with ${killedBy ?? code}`));
    });
  });
}

function failedHubMetadata(log: string): boolean {
  for (const match of log.matchAll(/^#(\d+) (?:\[internal\] load metadata for |resolve image config for (?:docker-image:\/\/)?)docker\.io\/\S+/gm)) {
    if (log.includes(`#${match[1]} ERROR:`)) return true;
  }
  return false;
}

function buildId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value)) {
    throw new Error('Invalid build ID');
  }
  return value;
}

function builderName(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value)) {
    throw new Error('Invalid builder name');
  }
  return value;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid build history response');
  }
  return value as Record<string, unknown>;
}

function jsonLines(output: string): Record<string, unknown>[] {
  return output.split(/\r?\n/).filter((line) => line.trim()).map((line) => object(parseJson(line, 'build history JSON')));
}

function socketArgs(socket: string): string[] {
  if (parseLoopbackDockerEndpoint(socket)) return ['--host', socket];
  if (!path.isAbsolute(socket)) throw new Error('Invalid Colima Docker socket path');
  return ['--host', `unix://${socket}`];
}

function builderArgs(socket: string, builder: BuildBuilder): string[] {
  // Buildx requires the matching CLI context for a named Docker-context builder.
  return builder.driver === 'docker' && builder.name !== 'default'
    ? ['--context', builder.name]
    : socketArgs(socket);
}

async function existingPath(file: string): Promise<string | null> {
  try {
    return await realpath(file);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

async function localBuilders(run: CommandRunner, socket: string, preferredBuilder: string | null, signal?: AbortSignal): Promise<BuildBuilderSelection> {
  const root = socketArgs(socket);
  const canonical = await existingPath(socket);
  if (!canonical) return { builders: [], selectedBuilder: null, preferredBuilder };
  const [contextOutput, builderOutput] = await Promise.all([
    run([...root, 'context', 'ls', '--format', jsonFormat], signal),
    run([...root, 'buildx', 'ls', '--format', jsonFormat], signal)
  ]);
  const endpoints = new Map<string, string>();
  for (const row of jsonLines(contextOutput)) {
    if (typeof row.Name === 'string' && typeof row.DockerEndpoint === 'string' && !row.Error) endpoints.set(row.Name, row.DockerEndpoint);
  }
  endpoints.set('default', `unix://${socket}`);
  const matches = new Map<string, Promise<boolean>>();
  function matchesSocket(endpoint: string): Promise<boolean> {
    const host = endpoints.get(endpoint) ?? endpoint;
    if (!host.startsWith('unix://') || !path.isAbsolute(host.slice(7))) return Promise.resolve(false);
    const result = matches.get(host) ?? existingPath(host.slice(7)).then((candidate) => candidate === canonical);
    matches.set(host, result);
    return result;
  }
  const rows = jsonLines(builderOutput);
  const compatible = await Promise.all(rows.map(async (row): Promise<BuildBuilder | null> => {
    const { Driver: driver } = row;
    if (driver !== 'docker' && driver !== 'docker-container') return null;
    const name = builderName(row.Name);
    if (driver === 'docker') {
      if (!await matchesSocket(name)) return null;
    } else {
      if (!Array.isArray(row.Nodes) || !row.Nodes.length) return null;
      const nodes: unknown[] = row.Nodes;
      const local = await Promise.all(nodes.map((node) => {
        const { Endpoint } = object(node);
        return typeof Endpoint === 'string' ? matchesSocket(Endpoint) : false;
      }));
      if (!local.every(Boolean)) return null;
    }
    return { name, driver, selected: false };
  }));
  const candidates = new Map<string, BuildBuilder | null>();
  for (const [index, row] of rows.entries()) {
    if (typeof row.Name !== 'string') continue;
    const builder = compatible[index] ?? null;
    const previous = candidates.get(row.Name);
    candidates.set(row.Name, previous === undefined || previous?.driver === builder?.driver ? builder : null);
  }
  const builders = [...candidates.values()].filter((builder) => builder !== null)
    .sort((left, right) => left.name.localeCompare(right.name));
  const automatic = builders.find(({ driver, name }) => driver === 'docker' && name !== 'default') ??
    builders.find(({ driver }) => driver === 'docker');
  const selected = builders.find(({ name }) => name === preferredBuilder) ?? automatic;
  if (selected) selected.selected = true;
  return { builders, selectedBuilder: selected?.name ?? null, preferredBuilder };
}

function buildsFromOutput(output: string, builder: string): BuildRecord[] {
  const text = output.trim();
  if (!text) return [];

  let records: unknown[];
  try {
    const parsed: unknown = JSON.parse(text);
    records = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    try {
      records = text.split(/\r?\n/).filter((line) => line.trim()).map((line): unknown => JSON.parse(line));
    } catch {
      throw new Error('Invalid build history JSON');
    }
  }
  return records.map((item) => {
    const record = object(item);
    if ('ref' in record) {
      if (typeof record.ref !== 'string' || typeof record.name !== 'string' ||
          typeof record.status !== 'string' || typeof record.created_at !== 'string' ||
          ('completed_at' in record && typeof record.completed_at !== 'string')) {
        throw new Error('Invalid build history record');
      }
      const parts = record.ref.split('/');
      if (parts.length !== 3) throw new Error('Invalid build ID');
      const id = buildId(parts[2]);
      const created = Date.parse(record.created_at);
      const completed = typeof record.completed_at === 'string' ? Date.parse(record.completed_at) : null;
      if (!Number.isFinite(created) || (completed !== null && (!Number.isFinite(completed) || completed < created))) {
        throw new Error('Invalid build history record');
      }
      const seconds = completed === null ? null : (completed - created) / 1000;
      const duration = seconds === null ? '—' : seconds < 1 ? `${Math.round(seconds * 1000)}ms` :
        seconds < 60 ? `${seconds.toFixed(1)}s` : `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60).toString().padStart(2, '0')}s`;
      return {
        id,
        name: record.name || '—',
        imageReferences: [],
        status: record.status,
        createdAt: record.created_at,
        duration,
        builder,
        author: 'N/A'
      };
    }
    if (typeof record.Name !== 'string' || typeof record.Status !== 'string' ||
        typeof record.CreatedAt !== 'string' || typeof record.Duration !== 'string') {
      throw new Error('Invalid build history record');
    }
    return {
      id: buildId(record.ID),
      name: record.Name,
      imageReferences: [],
      status: record.Status,
      createdAt: record.CreatedAt,
      duration: record.Duration,
      builder,
      author: 'N/A'
    };
  });
}

function localImageReferences(images: BuildImage[]): Map<string, Set<string>> {
  const references = new Map<string, Set<string>>();
  for (const image of images) {
    const tags = (image.RepoTags ?? []).filter((tag) => tag && tag !== '<none>:<none>');
    if (!tags.length) continue;
    const digests = [image.Id, ...(image.RepoDigests ?? []).map((reference) => reference.split('@')[1])];
    for (const digest of digests) {
      if (!digest) continue;
      const existing = references.get(digest) ?? new Set<string>();
      for (const tag of tags) existing.add(tag);
      references.set(digest, existing);
    }
  }
  return references;
}

function outputDigests(output: string): string[] {
  const indexes: string[] = [];
  const manifests: string[] = [];
  for (const line of output.trim().split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [type, digest] = line.trim().split(/\s+/);
    if (!type || !digest || !/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid build attachment descriptor');
    if (imageIndexTypes.has(type)) indexes.push(digest);
    else if (imageManifestTypes.has(type)) manifests.push(digest);
  }
  return indexes.length ? indexes : manifests;
}

async function addBuildImages(records: BuildRecord[], builder: string, runner: CommandRunner,
  loadImages: () => Promise<BuildImage[]>): Promise<string | undefined> {
  const completed = records.filter((record) => record.status.toLowerCase() === 'completed');
  if (!completed.length) return;
  let references: Map<string, Set<string>>;
  try {
    references = localImageReferences(await loadImages());
  } catch (error) {
    return errorDetail(error);
  }
  if (!references.size) return;

  let warning: string | undefined;
  for (let offset = 0; offset < completed.length; offset += 4) {
    const results = await Promise.allSettled(completed.slice(offset, offset + 4).map(async (record) => {
      const output = await runner(['buildx', 'history', 'inspect', '--builder', builder, '--format', attachmentFormat, record.id]);
      record.imageReferences = [...new Set(outputDigests(output).flatMap((digest) => [...(references.get(digest) ?? [])]))].sort();
    }));
    for (const result of results) {
      if (result.status === 'rejected') warning ??= errorDetail(result.reason);
    }
  }
  return warning;
}

export function createBuildService(
  runner: CommandRunner = async (args, signal) => {
    const env = commandEnvironment();
    const invocation = dockerProcess(args, process.platform, env);
    const { stdout } = await executeFile(invocation.file, invocation.args, {
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 4 * 1024 * 1024,
      env: invocation.env,
      signal
    });
    return stdout;
  },
  runBuild: BuildRunner = streamBuild
) {
  function listBuilders(socket: string, preferred: string | null, signal?: AbortSignal) {
    return localBuilders(runner, socket, preferred, signal);
  }
  async function matchedBuilder(socket: string, preferred: string | null, expected: unknown, signal?: AbortSignal): Promise<BuildBuilder> {
    const name = builderName(expected);
    const selection = await listBuilders(socket, preferred, signal);
    const builder = selection.builders.find((item) => item.selected && item.name === name);
    if (!builder) throw new BuildTargetError();
    return builder;
  }
  return {
    listBuilders,

    async list(socket: string, preferred: string | null, loadImages: () => Promise<BuildImage[]>): Promise<BuildHistorySnapshot> {
      const selection = await listBuilders(socket, preferred);
      const builder = selection.builders.find((item) => item.selected);
      if (!builder) return { ...selection, builds: [] };
      const root = builderArgs(socket, builder);
      let builds: BuildRecord[];
      try {
        const historyOutput = await runner([...root, 'buildx', 'history', 'ls', '--format', 'json', '--builder', builder.name]);
        builds = buildsFromOutput(historyOutput, builder.name);
      } catch (error) {
        return {
          builds: [],
          ...selection,
          historyError: { key: 'errorBuildHistory', parameters: { detail: errorDetail(error) } }
        };
      }
      const imageDetailsError = await addBuildImages(builds, builder.name, (args) => runner([...root, ...args]), loadImages);
      return {
        builds,
        ...selection,
        ...(imageDetailsError ? { imageDetailsError } : {})
      };
    },

    async remove(socket: string, preferred: string | null, expected: unknown, ids: unknown): Promise<void> {
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100) throw new Error('Invalid build selection');
      const validated = ids.map(buildId);
      const builder = await matchedBuilder(socket, preferred, expected);
      await runner([...builderArgs(socket, builder), 'buildx', 'history', 'rm', '--builder', builder.name, ...validated]);
    },

    async runDockerfile(mode: BuildMode, file: string, value: unknown, socket: string, preferred: string | null, signal: AbortSignal,
      output: (text: string) => void): Promise<void> {
      const options = object(value);
      const { architecture, builder, image, tag, buildArgs } = options;
      if (architecture !== 'amd64' && architecture !== 'arm64') throw new Error('Invalid target architecture');
      if (mode === 'build' && (typeof image !== 'string' || image.length > 255 || !/^[a-z0-9][a-z0-9._/:-]*$/.test(image) ||
          typeof tag !== 'string' || !validImageTag(tag))) throw new Error('Invalid image name or tag');
      if (!validBuildArguments(buildArgs)) throw new ColimaError('invalidBuildArguments');
      const source = await dockerfileSource(file);
      const selected = await matchedBuilder(socket, preferred, builder, signal);
      signal.throwIfAborted();
      const args = [
        ...builderArgs(socket, selected), 'buildx', 'build', '--builder', selected.name, '--progress', 'plain', '--platform', `linux/${architecture}`, '--file', source.dockerfile,
        ...buildArgs.flatMap(({ name, value }) => ['--build-arg', `${name}=${value}`]),
        ...(mode === 'check' ? ['--check'] : ['--load', '--tag', `${image}:${tag}`]), '.'
      ];
      let log = '';
      const emit = (text: string) => {
        log = (log + text).slice(-buildLogLimit);
        output(text);
      };
      const env = commandEnvironment();
      let failure: unknown;
      try {
        await runBuild(args, source.context, signal, emit);
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (!failedHubMetadata(log) || env.EXPERIMENTAL_BUILDKIT_SOURCE_POLICY) throw error;
        failure = error;
      }
      const mirrors: unknown = parseJson(await runner([...socketArgs(socket), 'info', '--format', '{{json .RegistryConfig.Mirrors}}'], signal), 'Docker registry mirrors');
      if (mirrors !== null && (!Array.isArray(mirrors) || !mirrors.every(validRegistryMirror))) {
        throw new Error('Invalid Docker registry mirrors');
      }
      const registries = [...new Set((mirrors ?? []).map((mirror: string) => {
        const url = new URL(mirror);
        return `${url.host}${url.pathname.replace(/\/+$/, '')}`;
      }))].filter((registry) => !log.includes(`://${registry}/`) && registry !== 'docker.io');
      if (!registries.includes('registry-1.docker.io')) registries.push('registry-1.docker.io');
      const directory = await mkdtemp(path.join(os.tmpdir(), 'colima-build-policy-'));
      try {
        const policy = path.join(directory, 'policy.json');
        for (const registry of registries) {
          signal.throwIfAborted();
          await writeFile(policy, JSON.stringify({
            rules: [{
              action: 'CONVERT',
              selector: { identifier: 'docker-image://docker.io/*' },
              updates: { identifier: `docker-image://${registry}/\${1}` }
            }]
          }), { mode: 0o600 });
          output(`[Colima Desktop] Retrying Docker Hub image sources via ${registry}.\n`);
          log = '';
          try {
            await runBuild(args, source.context, signal, emit, {
              file: 'docker', env: { ...env, EXPERIMENTAL_BUILDKIT_SOURCE_POLICY: policy }
            });
            return;
          } catch (error) {
            signal.throwIfAborted();
            if (!failedHubMetadata(log)) throw error;
            failure = error;
          }
        }
        throw failure;
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },

    async validatePreference(socket: string, name: unknown): Promise<string | null> {
      if (name === null) return null;
      const preferred = builderName(name);
      if (!(await listBuilders(socket, preferred)).builders.some((builder) => builder.name === preferred)) throw new BuildTargetError();
      return preferred;
    }
  };
}
