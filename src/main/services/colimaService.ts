// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { execFile } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { errorDetail } from '../../errors';
import { usableProfileName, validProfileName } from '../../colimaProfiles';
import type { TranslationKey, TranslationParameters } from '../../i18n';
import type { ColimaAction, ColimaInstance, ColimaSnapshot, ComponentSnapshot, ComponentStatus } from '../../types';

const execFileAsync = promisify(execFile);

export class ColimaError extends Error {
  readonly key: TranslationKey;
  readonly parameters: TranslationParameters;

  constructor(key: TranslationKey, parameters: TranslationParameters = {}) {
    super(key);
    this.key = key;
    this.parameters = parameters;
  }
}

export function validateColimaOperation(action: unknown, profile: unknown): { action: ColimaAction; profile: string } {
  if (action !== 'start' && action !== 'stop' && action !== 'create' && action !== 'delete') throw new ColimaError('errorInvalidAction');
  if (typeof profile !== 'string' || !profile.trim() || profile.length > 255 || profile.includes('\0')) {
    throw new ColimaError('errorInvalidProfile');
  }
  if ((action === 'create' && !validProfileName(profile)) || (action === 'delete' && !usableProfileName(profile))) {
    throw new ColimaError('errorInvalidProfile');
  }
  return { action, profile };
}

export function commandEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const env = { ...environment };
  delete env.COLIMA_PROFILE;
  if (platform === 'darwin') {
    env.PATH = [env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(path.delimiter);
  } else if (platform === 'linux') {
    env.PATH = [env.PATH, '/home/linuxbrew/.linuxbrew/bin',
      env.HOME && path.join(env.HOME, '.linuxbrew/bin')].filter(Boolean).join(path.delimiter);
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

export function createColima({ executable = 'colima', managedExecutable, dockerExecutable = 'docker',
  environment = process.env, platform = process.platform }: ColimaOptions = {}) {
  const env = commandEnvironment(environment, platform);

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

  async function run(args: string[], timeout: number, progress?: (line: string) => void): Promise<string> {
    try {
      const command = execFileAsync(await resolveExecutable(), args, {
        env,
        encoding: 'utf8',
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true
      });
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
      return stdout;
    } catch (error) {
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
      throw new ColimaError('errorCommand', { detail });
    }
  }

  async function components(): Promise<ComponentSnapshot> {
    async function colimaVersion(): Promise<ComponentStatus> {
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

    async function buildxVersion(): Promise<ComponentStatus> {
      try {
        const { stdout } = await execFileAsync(dockerExecutable, ['buildx', 'version'], {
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
        if (/(?:['"]buildx['"] is not a docker command|unknown command:\s*(?:docker\s+)?buildx)\b/i.test(detail)) {
          return { status: 'missing' };
        }
        return { status: 'error', error: { key: 'errorBuildxCheck', parameters: { detail } } };
      }
    }

    const [colima, buildx] = await Promise.all([colimaVersion(), buildxVersion()]);
    return { colima, buildx };
  }

  return {
    components,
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

    async perform(action: unknown, profile: unknown, progress?: (line: string) => void, mirrors: readonly string[] = []): Promise<void> {
      const validated = validateColimaOperation(action, profile);
      const command = validated.action === 'create' ? 'start' : validated.action;
      const flags = validated.action === 'delete' ? ['--data', '--force']
        : validated.action === 'start' || validated.action === 'create' ? mirrors.map((mirror) => `--registry-mirror=${mirror}`) : [];
      await run([command, `--profile=${validated.profile}`, ...flags], 30 * 60_000, progress);
    }
  };
}
