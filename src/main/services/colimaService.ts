// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Colima CLI adapter. Profile names are validated and passed as one argument.
// This module does not know which profile the UI has selected; DesktopSession
// decides that and asks this client to list, start, stop, or delete.
import { execFile } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { promisify } from 'node:util';
import { errorDetail, parseJson } from '../../errors';
import { createResourceFlags, isCreatableColimaRuntime, nerdctlArgs, nerdctlGuestArgs, normalizeCreateResources, usableProfileName, validProfileName } from '../../colimaProfiles';
import type { ColimaCreateResources, CreatableColimaRuntime } from '../../colimaProfiles';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import { desktopPlatform, joinPathEntries, hostCommand, windowsProcessEnvironment } from '../../platform';
import { hostCapacity } from './settingsService';
import type { ColimaAction, ColimaInstance, ColimaSnapshot, ComponentSnapshot, ComponentStatus } from '../../types';

const execFileAsync = promisify(execFile);
const registryConfigScript = [
  'umask 077',
  'config=$(mktemp -d /dev/shm/colima-desktop-registry.XXXXXXXX) || exit 1',
  'trap \'rm -f "$config/config.json"; rmdir "$config"\' EXIT',
  'cat > "$config/config.json" || exit 1',
  'DOCKER_CONFIG="$config" timeout --kill-after=5s 14m nerdctl "$@"'
].join('\n');

export function bindCommandInput(stdin: Writable, input: string, stop: () => void): Promise<Error | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const fail = (error?: Error | null) => {
      if (settled) return;
      settled = true;
      if (error) stop();
      resolve(error ?? undefined);
    };
    stdin.once('error', fail);
    stdin.end(input, fail);
  });
}

export class ColimaError extends Error {
  readonly key: TranslationKey;
  readonly parameters: TranslationParameters;

  constructor(key: TranslationKey, parameters: TranslationParameters = {}) {
    super(key);
    this.key = key;
    this.parameters = parameters;
  }
}

type ValidatedColimaOperation = { profile: string } & (
  { action: 'create'; runtime: CreatableColimaRuntime; resources?: ColimaCreateResources } |
  { action: Exclude<ColimaAction, 'create'>; runtime?: never; resources?: never }
);

export function validateColimaOperation(action: unknown, profile: unknown, runtime?: unknown, resources?: unknown): ValidatedColimaOperation {
  if (action !== 'start' && action !== 'stop' && action !== 'create' && action !== 'delete') throw new ColimaError('errorInvalidAction');
  if (typeof profile !== 'string' || !profile.trim() || profile.length > 255 || profile.includes('\0')) {
    throw new ColimaError('errorInvalidProfile');
  }
  if ((action === 'create' && !validProfileName(profile)) || (action === 'delete' && !usableProfileName(profile))) {
    throw new ColimaError('errorInvalidProfile');
  }
  if (action === 'create') {
    if (!isCreatableColimaRuntime(runtime)) throw new ColimaError('errorInvalidRuntime');
    if (resources === undefined) return { action, profile, runtime };
    const normalized = normalizeCreateResources(resources, hostCapacity());
    if (!normalized) throw new ColimaError('errorInvalidResources');
    return { action, profile, runtime, resources: normalized };
  }
  if (runtime !== undefined) throw new ColimaError('errorInvalidRuntime');
  if (resources !== undefined) throw new ColimaError('errorInvalidResources');
  return { action, profile };
}

export function commandEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const env = { ...environment };
  delete env.COLIMA_PROFILE;
  const target = desktopPlatform(platform);
  if (target === 'darwin') {
    env.PATH = joinPathEntries(target, [env.PATH, '/opt/homebrew/bin', '/usr/local/bin']);
  } else if (target === 'linux') {
    env.PATH = joinPathEntries(target, [env.PATH, '/home/linuxbrew/.linuxbrew/bin',
      env.HOME && path.posix.join(env.HOME, '.linuxbrew/bin')]);
  } else {
    return windowsProcessEnvironment(env);
  }
  return env;
}

export function parseInstances(output: string): ColimaInstance[] {
  return output.split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    let instance: unknown;
    try {
      instance = JSON.parse(line);
    } catch (error) {
      throw new ColimaError('errorInvalidJson', { line: index + 1, detail: errorDetail(error) });
    }
    if (!instance || typeof instance !== 'object' || Array.isArray(instance) ||
        !('name' in instance) || typeof instance.name !== 'string' || !instance.name.trim()) {
      throw new ColimaError('errorInvalidInstance', { line: index + 1 });
    }
    return { ...instance, name: instance.name };
  });
}

interface ColimaOptions {
  executable?: string;
  managedExecutable?: string;
  dockerExecutable?: string;
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

/** A WSL login shell reports a missing guest program this way; wsl.exe itself still exists. */
export function guestCommandMissing(detail: string, command: string): boolean {
  const name = command.split(/[\\/]/).pop() ?? command;
  if (!/^[A-Za-z0-9._+-]+$/.test(name)) return false;
  return detail.includes(`${name}: command not found`);
}

export function createColima({ executable = 'colima', managedExecutable, dockerExecutable = 'docker',
  environment = process.env, platform = process.platform }: ColimaOptions = {}) {
  const env = commandEnvironment(environment, platform);
  const guestEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(?:CONTAINERD_|NERDCTL_|BUILDKIT_HOST$)/.test(key)));

  async function resolveExecutable(): Promise<string> {
    if (!managedExecutable) return executable;
    try {
      await fs.access(managedExecutable, constants.X_OK);
      return managedExecutable;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
        return executable;
      }
      throw error;
    }
  }

  async function run(args: string[], timeout: number, progress?: (line: string) => void, commandEnv = env, input?: string): Promise<string> {
    let inputResult: Promise<Error | undefined> | undefined;
    let killedForInput = false;
    let program = executable;
    try {
      program = await resolveExecutable();
      const invocation = hostCommand(platform, program, args, commandEnv);
      const command = execFileAsync(invocation.file, invocation.args, {
        env: commandEnv,
        encoding: 'utf8',
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true
      });
      if (input !== undefined) {
        const stdin = command.child.stdin;
        if (!stdin) {
          command.child.kill();
          void command.catch(() => undefined);
          throw new ColimaError('errorCommand', { detail: 'Colima command does not accept input' });
        }
        let settled = false;
        void command.then(() => { settled = true; }, () => { settled = true; });
        inputResult = bindCommandInput(stdin, input, () => {
          if (settled) return;
          killedForInput = true;
          command.child.kill();
        });
      }
      if (progress) {
        for (const stream of [command.child.stdout, command.child.stderr]) {
          let pending = '';
          stream?.setEncoding('utf8');
          stream?.on('data', (chunk: string) => {
            pending += chunk;
            const lines = pending.split(/[\r\n]/);
            pending = (lines.pop() ?? '').slice(-4096);
            for (const line of lines) {
              const clean = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim().slice(0, 500);
              if (clean) progress(clean);
            }
          });
        }
      }
      const { stdout } = await command;
      const inputError = await inputResult;
      if (inputError) throw inputError;
      return stdout;
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      const inputError = killedForInput ? await inputResult : undefined;
      if (inputError && typeof error === 'object' && error !== null && 'killed' in error && error.killed === true) {
        throw new ColimaError('errorCommand', { detail: inputError.message });
      }
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
        throw new ColimaError('errorMissing');
      }
      if (typeof error === 'object' && error !== null && 'killed' in error && error.killed === true) {
        throw new ColimaError('errorTimeout');
      }
      const detail = typeof error === 'object' && error !== null && 'stderr' in error &&
        typeof error.stderr === 'string' && error.stderr.trim()
        ? error.stderr.trim()
        : errorDetail(error);
      if (guestCommandMissing(detail, program)) throw new ColimaError('errorMissing');
      throw new ColimaError('errorCommand', { detail });
    }
  }

  async function component(): Promise<ComponentStatus> {
    try {
      const output = await run(['version'], 15_000);
      const version = output.match(/^colima version\s+(\S+)/im)?.[1];
      if (!version) throw new Error('Invalid Colima version output');
      return { status: 'installed', version };
    } catch (error) {
      if (error instanceof ColimaError) {
        if (error.key === 'errorMissing') return { status: 'missing' };
        return { status: 'error', error: { key: error.key, parameters: error.parameters } };
      }
      return { status: 'error', error: { key: 'errorUnexpected', parameters: { detail: errorDetail(error) } } };
    }
  }

  async function components(): Promise<ComponentSnapshot> {
    async function buildxVersion(): Promise<ComponentStatus> {
      try {
        const buildx = hostCommand(platform, dockerExecutable, ['buildx', 'version'], env);
        const { stdout } = await execFileAsync(buildx.file, buildx.args, {
          env, encoding: 'utf8', timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true
        });
        const version = stdout.match(/^(?:github\.com\/docker\/buildx|docker buildx)\s+(\S+)/im)?.[1];
        if (!version) throw new Error('Invalid Docker Buildx version output');
        return { status: 'installed', version };
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
          return { status: 'missing' };
        }
        const detail = typeof error === 'object' && error !== null && 'stderr' in error &&
          typeof error.stderr === 'string' && error.stderr.trim() ? error.stderr.trim() : errorDetail(error);
        if (/(?:['"]buildx['"] is not a docker command|unknown command:\s*(?:docker\s+)?buildx)\b/i.test(detail) ||
            guestCommandMissing(detail, dockerExecutable)) {
          return { status: 'missing' };
        }
        return { status: 'error', error: { key: 'errorBuildxCheck', parameters: { detail } } };
      }
    }

    const [colima, buildx] = await Promise.all([component(), buildxVersion()]);
    return { colima, buildx };
  }

  return {
    component,
    components,
    async containerdVersion(profile: string): Promise<string> {
      const output = await run(nerdctlArgs(profile, ['version', '--format', '{{json .Server}}']), 15_000, undefined, guestEnv);
      const server: unknown = parseJson(output, 'containerd version response');
      if (server && typeof server === 'object' && 'Components' in server && Array.isArray(server.Components)) {
        const components: unknown[] = server.Components;
        for (const component of components) {
          if (component && typeof component === 'object' && 'Name' in component && component.Name === 'containerd' &&
              'Version' in component && typeof component.Version === 'string' && component.Version.trim()) {
            return component.Version.trim();
          }
        }
      }
      throw new Error('Nerdctl did not report the containerd server version');
    },
    async nerdctl(profile: string, args: string[], timeout = 30_000, progress?: (line: string) => void) {
      try {
        return await run(nerdctlArgs(profile, args), timeout, progress, guestEnv);
      } catch (error) {
        if (error instanceof ColimaError && typeof error.parameters.detail === 'string') {
          throw new Error(error.parameters.detail, { cause: error });
        }
        throw error;
      }
    },
    async nerdctlCommand(profile: string, args: string[]) {
      const invocation = hostCommand(platform, await resolveExecutable(), nerdctlArgs(profile, args), guestEnv);
      return { file: invocation.file, args: invocation.args, env: guestEnv };
    },
    async nerdctlAuthenticated(profile: string, args: string[], credentials: { username: string; password: string },
      progress?: (line: string) => void) {
      const auth = Buffer.from(`${credentials.username}:${credentials.password}`, 'utf8').toString('base64');
      const input = JSON.stringify({ auths: { 'https://index.docker.io/v1/': { auth } } });
      const redact = (line: string) => line.replaceAll(credentials.password, '[redacted]').replaceAll(auth, '[redacted]');
      try {
        await run(['ssh', `--profile=${profile}`, '--', 'sudo', 'sh', '-c', registryConfigScript, 'sh', ...nerdctlGuestArgs(args)],
          15 * 60_000, progress && ((line) => progress(redact(line))), guestEnv, input);
        return '';
      } catch (error) {
        const detail = error instanceof ColimaError && typeof error.parameters.detail === 'string' ? error.parameters.detail : errorDetail(error);
        throw new Error(redact(detail));
      }
    },
    ssh: (profile: string, args: string[]) => run(['ssh', `--profile=${profile}`, '--', ...args], 15_000, undefined, guestEnv),
    async sshCommand(profile: string, args: string[]) {
      const invocation = hostCommand(platform, await resolveExecutable(), ['ssh', `--profile=${profile}`, '--', ...args], guestEnv);
      return { file: invocation.file, args: invocation.args, env: guestEnv };
    },
    async snapshot(): Promise<ColimaSnapshot> {
      const [output, version] = await Promise.all([
        run(['list', '--json'], 30_000),
        run(['version'], 30_000)
      ]);
      return { instances: parseInstances(output), version: (version.split(/\r?\n/)[0] ?? '').trim() };
    },

    async stopAll(progress?: (profile: string, detail: string) => void): Promise<void> {
      const instances = parseInstances(await run(['list', '--json'], 30_000));
      const failures: string[] = [];
      for (const instance of instances) {
        if (instance.status === 'Stopped' || instance.status === 'Broken') continue;
        if (instance.status !== 'Running') {
          failures.push(`${instance.name}: unknown status ${String(instance.status)}`);
          continue;
        }
        try {
          progress?.(instance.name, '');
          await run(['stop', `--profile=${instance.name}`], 30 * 60_000,
            (detail) => progress?.(instance.name, detail));
        } catch (error) {
          const detail = error instanceof ColimaError && typeof error.parameters.detail === 'string'
            ? error.parameters.detail : errorDetail(error);
          failures.push(`${instance.name}: ${detail}`);
        }
      }
      if (failures.length) throw new Error(failures.join('\n'));
    },

    async supportsRegistryMirrors(): Promise<boolean> {
      return /(?:^|\s)--registry-mirror(?:[=\s,]|$)/m.test(await run(['start', '--help'], 15_000));
    },

    async perform(action: unknown, profile: unknown, { progress, mirrors = [], runtime, resources }: {
      progress?: (line: string) => void;
      mirrors?: readonly string[];
      runtime?: unknown;
      resources?: unknown;
    } = {}): Promise<void> {
      const validated = validateColimaOperation(action, profile, runtime, resources);
      const command = validated.action === 'create' ? 'start' : validated.action;
      const flags = validated.action === 'delete' ? ['--data', '--force']
        : validated.action === 'start' || validated.runtime === 'docker' ? mirrors.map((mirror) => `--registry-mirror=${mirror}`) : [];
      if (validated.action === 'create') {
        flags.unshift(`--runtime=${validated.runtime}`, ...(validated.resources ? createResourceFlags(validated.resources) : []));
      }
      await run([command, `--profile=${validated.profile}`, ...flags], 30 * 60_000, progress);
    }
  };
}
