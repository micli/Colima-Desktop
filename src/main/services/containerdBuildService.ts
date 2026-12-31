// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { validBuildArguments } from '../../buildArguments';
import { nerdctlGuestArgs } from '../../colimaProfiles';
import { errorDetail } from '../../errors';
import { taggedImageReference } from '../../imageReferences';
import type { BuildHistorySnapshot, BuildRecord } from '../../types';
import { BuildTargetError, dockerfileSource, streamBuild } from './buildService';
import { ColimaError } from './colimaService';
import type { createColima } from './colimaService';

const builder = 'containerd';
const buildkit = 'unix:///run/buildkit/buildkitd.sock';
const historyLimit = 200;

class UnreadableBuildHistoryError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'UnreadableBuildHistoryError';
  }
}
type Guest = Pick<ReturnType<typeof createColima>, 'ssh' | 'sshCommand'>;

function buildRecord(value: unknown): value is BuildRecord {
  return !!value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' &&
    'name' in value && typeof value.name === 'string' && 'status' in value && typeof value.status === 'string' &&
    'createdAt' in value && typeof value.createdAt === 'string' && 'duration' in value && typeof value.duration === 'string' &&
    'builder' in value && value.builder === builder && 'author' in value && typeof value.author === 'string' &&
    'imageReferences' in value && Array.isArray(value.imageReferences) && value.imageReferences.every((image) => typeof image === 'string');
}

async function fileDigest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export function createContainerdBuildService(directory: string, guest: Guest, stream = streamBuild) {
  const historyFile = (profile: string) => path.join(directory, `${profile}.json`);

  async function read(profile: string): Promise<BuildRecord[]> {
    let text: string;
    try {
      text = await fs.readFile(historyFile(profile), 'utf8');
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return [];
      throw error;
    }
    try {
      const records: unknown = JSON.parse(text);
      if (!Array.isArray(records) || !records.every(buildRecord)) throw new Error('Invalid containerd build history');
      return records;
    } catch (error) {
      const destination = `${historyFile(profile)}.corrupt-${randomUUID()}`;
      try {
        await fs.rename(historyFile(profile), destination);
      } catch (renameError) {
        if (typeof renameError === 'object' && renameError !== null && 'code' in renameError && renameError.code === 'ENOENT') return [];
        throw error;
      }
      throw new UnreadableBuildHistoryError(
        `Containerd build history was unreadable and moved to ${path.basename(destination)}`,
        { cause: error }
      );
    }
  }

  async function write(profile: string, records: BuildRecord[]) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = path.join(directory, `${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporary, JSON.stringify(records.slice(0, historyLimit)), { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, historyFile(profile));
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }

  return {
    async list(profile: string): Promise<BuildHistorySnapshot> {
      try {
        return { builds: await read(profile), builders: [], selectedBuilder: builder, preferredBuilder: null };
      } catch (error) {
        return {
          builds: [], builders: [], selectedBuilder: builder, preferredBuilder: null,
          historyError: { key: 'errorBuildHistory', parameters: { detail: errorDetail(error) } }
        };
      }
    },
    async clear(profile: string): Promise<void> {
      await fs.rm(historyFile(profile), { force: true });
    },
    async remove(profile: string, expected: unknown, ids: unknown): Promise<void> {
      if (expected !== builder) throw new BuildTargetError();
      if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100 || ids.some((id) => typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id))) {
        throw new Error('Invalid build selection');
      }
      const records = await read(profile);
      if (ids.some((id) => !records.some((record) => record.id === id))) throw new BuildTargetError();
      await write(profile, records.filter((record) => !ids.includes(record.id)));
    },
    async check(profile: string): Promise<void> {
      await guest.ssh(profile, ['buildctl', '--addr', buildkit, 'debug', 'workers']);
    },
    async run(profile: string, file: string, value: unknown, signal: AbortSignal, output: (text: string) => void): Promise<void> {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid build options');
      const options: Record<string, unknown> = Object.fromEntries(Object.entries(value));
      const { architecture, image, tag, buildArgs } = options;
      if (options.builder !== builder) throw new BuildTargetError();
      if (architecture !== 'amd64' && architecture !== 'arm64') throw new Error('Invalid target architecture');
      const reference = typeof image === 'string' && typeof tag === 'string' ? taggedImageReference(`${image}:${tag}`) : null;
      if (!reference) throw new ColimaError('invalidImageReference');
      if (!validBuildArguments(buildArgs)) throw new ColimaError('invalidBuildArguments');
      const source = await dockerfileSource(file);
      let guestDigest: string | undefined;
      try {
        guestDigest = (await guest.ssh(profile, ['sha256sum', '--', source.dockerfile])).trim().match(/^[\\]?([0-9a-f]{64})\s/)?.[1];
      } catch (error) {
        if (!(error instanceof ColimaError) || error.key !== 'errorCommand' ||
            !/\b(?:No such file or directory|Permission denied)\b/.test(String(error.parameters.detail))) throw error;
        throw new ColimaError('errorContainerdBuildContext');
      }
      if (guestDigest !== await fileDigest(source.dockerfile)) throw new ColimaError('errorContainerdBuildContext');
      const unit = `colima-desktop-build-${randomUUID()}.service`;
      const command = await guest.sshCommand(profile, ['sudo', 'systemd-run', `--unit=${unit}`, '--quiet', '--wait', '--pipe',
        '--collect', '--property=TimeoutStopSec=3s', '--', 'nerdctl', ...nerdctlGuestArgs([
        'build', `--buildkit-host=${buildkit}`, '--progress=plain', `--platform=linux/${architecture}`,
        '--file', source.dockerfile, '--tag', reference.reference,
        ...buildArgs.flatMap(({ name, value }) => ['--build-arg', `${name}=${value}`]), '--', source.context
      ])]);
      const start = Date.now();
      let records: BuildRecord[] = [];
      try {
        records = await read(profile);
      } catch (error) {
        if (!(error instanceof UnreadableBuildHistoryError)) throw error;
        console.error('Continuing containerd build without the previous history:', error);
      }
      signal.throwIfAborted();
      const record = (status: 'completed' | 'failed') => write(profile, [{
        id: randomUUID(), name: source.context, imageReferences: status === 'completed' ? [reference.reference] : [],
        status, createdAt: new Date(start).toISOString(), duration: `${((Date.now() - start) / 1000).toFixed(1)}s`,
        builder, author: 'Colima Desktop'
      }, ...records]);
      let finished = false;
      let cancellation: Promise<ColimaError | boolean> | undefined;
      async function stopBuild(): Promise<ColimaError | boolean> {
        // Stop the guest unit, not just the host Colima process, so BuildKit cannot finish exporting.
        for (let attempt = 0; ; attempt++) {
          try {
            await guest.ssh(profile, ['sudo', 'systemctl', 'stop', unit]);
            return true;
          } catch (error) {
            const detail = error instanceof ColimaError && typeof error.parameters.detail === 'string'
              ? error.parameters.detail : errorDetail(error);
            if (!/not loaded|not found/i.test(detail)) return new ColimaError('errorBuildAction', { detail });
            if (finished) return false;
            if (attempt === 9) return new ColimaError('errorBuildAction', { detail });
            await delay(250);
          }
        }
      }
      const cancel = () => { cancellation = stopBuild(); };
      signal.addEventListener('abort', cancel, { once: true });
      const outcome = await stream(command.args, source.context, new AbortController().signal, output, command)
        .then(() => ({ completed: true } as const), (error: unknown) => ({ completed: false, error } as const));
      finished = true;
      signal.removeEventListener('abort', cancel);
      const stopped = await cancellation;
      if (stopped instanceof ColimaError) throw stopped;
      if (stopped === true) signal.throwIfAborted();
      if (!outcome.completed) {
        signal.throwIfAborted();
        try {
          await record('failed');
        } catch (historyError) {
          console.error('Unable to save failed containerd build record:', historyError);
        }
        throw outcome.error;
      }
      await record('completed');
    }
  };
}
