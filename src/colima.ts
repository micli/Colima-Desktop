import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { errorDetail } from './errors';
import type { TranslationKey, TranslationParameters } from './i18n';
import type { ColimaInstance, ColimaSnapshot } from './types';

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

export function commandEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const env = { ...environment };
  delete env.COLIMA_PROFILE;
  if (platform === 'darwin') {
    env.PATH = [env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(path.delimiter);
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
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export function createColima({ executable = 'colima', environment = process.env, platform = process.platform }: ColimaOptions = {}) {
  const env = commandEnvironment(environment, platform);

  async function run(args: string[], timeout: number): Promise<string> {
    try {
      const { stdout } = await execFileAsync(executable, args, {
        env,
        encoding: 'utf8',
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true
      });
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

  return {
    async snapshot(): Promise<ColimaSnapshot> {
      const [output, version] = await Promise.all([
        run(['list', '--json'], 30_000),
        run(['version'], 30_000)
      ]);
      return { instances: parseInstances(output), version: (version.split(/\r?\n/)[0] ?? '').trim() };
    },

    async perform(action: unknown, profile: unknown): Promise<void> {
      if (action !== 'start' && action !== 'stop') {
        throw new ColimaError('errorInvalidAction');
      }
      if (typeof profile !== 'string' || !profile.trim() || profile.length > 255 || profile.includes('\0')) {
        throw new ColimaError('errorInvalidProfile');
      }
      await run([action, `--profile=${profile}`], 30 * 60_000);
    }
  };
}
