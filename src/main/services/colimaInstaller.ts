// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { isMap, parseDocument } from 'yaml';
import type { CreatableColimaRuntime } from '../../colimaProfiles';
import { errorDetail, parseJson } from '../../errors';
import type { ColimaInstallProgress, ColimaInstallResult } from '../../types';
import { commandEnvironment } from './colimaService';
import { createWindowsInstaller, runWindowsCommand } from './windowsInstaller';
import type { WindowsInstallerOptions } from './windowsInstaller';
import { configDirectory } from './settingsService';

const execFileAsync = promisify(execFile);
const maxMetadataSize = 1024 * 1024;
const maxBinarySize = 128 * 1024 * 1024;

type Progress = (progress: ColimaInstallProgress) => void;
type Runner = (command: string, args: string[], environment: NodeJS.ProcessEnv,
  timeout: number, progress?: (line: string) => void) => Promise<string>;

interface InstallerOptions {
  directory: string;
  platform?: NodeJS.Platform;
  architecture?: string;
  environment?: NodeJS.ProcessEnv;
  request?: (url: string, init?: RequestInit) => Promise<Response>;
  run?: Runner;
  download?: WindowsInstallerOptions['download'];
}

const runCommand: Runner = async (command, args, env, timeout, progress) => {
  const child = execFileAsync(command, args, { env, timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' });
  if (progress) {
    for (const stream of [child.child.stdout, child.child.stderr]) {
      let pending = '';
      stream?.setEncoding('utf8');
      stream?.on('data', (chunk: string) => {
        const lines = (pending + chunk).split(/[\r\n]/);
        pending = (lines.pop() ?? '').slice(-4096);
        for (const line of lines) {
          const clean = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim().slice(0, 500);
          if (clean) progress(clean);
        }
      });
    }
  }
  return (await child).stdout.trim();
};

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function platformNames(platform: NodeJS.Platform, architecture: string) {
  const system = platform === 'darwin' ? 'Darwin' : platform === 'linux' ? 'Linux' : null;
  const machine = architecture === 'x64' ? 'x86_64' : architecture === 'arm64' ? 'aarch64' : null;
  if (!system || !machine) throw new Error(`Unsupported platform or architecture: ${platform}/${architecture}`);
  return {
    colima: `colima-${system}-${platform === 'darwin' && architecture === 'arm64' ? 'arm64' : machine}`,
    buildx: `${system.toLowerCase()}-${architecture === 'x64' ? 'amd64' : 'arm64'}`
  };
}

async function readChunks(response: Response, limit: number, consume: (chunk: Uint8Array) => Promise<void>): Promise<number> {
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  if (!response.body) throw new Error('Download response has no body');
  const reader = response.body.getReader();
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return size;
      size += value.byteLength;
      if (size > limit) throw new Error('Download exceeds the expected size');
      await consume(value);
    }
  } catch (error) {
    try {
      await reader.cancel();
    } catch (cancelError) {
      console.error('Unable to cancel download:', cancelError);
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function downloadRelease(
  repository: string, assetName: (version: string) => string, destination: string,
  request: NonNullable<InstallerOptions['request']>, progress: (current: number, total: number) => void
): Promise<string> {
  const headers = { 'User-Agent': 'Colima-Desktop', Accept: 'application/vnd.github+json' };
  const response = await request(`https://api.github.com/repos/${repository}/releases/latest`, {
    headers, signal: AbortSignal.timeout(60_000)
  });
  const chunks: Uint8Array[] = [];
  await readChunks(response, maxMetadataSize, async (chunk) => { chunks.push(chunk); });
  const metadata: unknown = parseJson(Buffer.concat(chunks).toString('utf8'), `${repository} release metadata`);
  if (!metadata || typeof metadata !== 'object' || !('tag_name' in metadata) ||
      typeof metadata.tag_name !== 'string' || !/^v[0-9][A-Za-z0-9.+_-]{0,79}$/.test(metadata.tag_name) ||
      !('assets' in metadata) || !Array.isArray(metadata.assets)) {
    throw new Error(`Invalid ${repository} release metadata`);
  }
  const name = assetName(metadata.tag_name);
  const asset: unknown = metadata.assets.find((item: unknown) =>
    typeof item === 'object' && item !== null && 'name' in item && item.name === name
  );
  if (!asset || typeof asset !== 'object' || !('size' in asset) ||
      typeof asset.size !== 'number' || !Number.isSafeInteger(asset.size) || asset.size <= 0 ||
      asset.size > maxBinarySize || !('digest' in asset) || typeof asset.digest !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) {
    throw new Error(`Missing or invalid release asset: ${name}`);
  }
  const binary = await request(
    `https://github.com/${repository}/releases/download/${encodeURIComponent(metadata.tag_name)}/${name}`,
    { headers, signal: AbortSignal.timeout(300_000) }
  );
  const file = await fs.open(destination, 'wx', 0o700);
  const hash = createHash('sha256');
  const total = asset.size;
  let size: number;
  let downloaded = 0;
  try {
    progress(0, total);
    size = await readChunks(binary, total, async (chunk) => {
      hash.update(chunk);
      await file.writeFile(chunk);
      downloaded += chunk.byteLength;
      progress(downloaded, total);
    });
  } finally {
    await file.close();
  }
  if (size !== asset.size || hash.digest('hex') !== asset.digest.slice(7).toLowerCase()) {
    throw new Error(`${repository} download failed size or checksum verification`);
  }
  return metadata.tag_name;
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.lstat(file);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

function versionFromOutput(output: string, program: string): string {
  const version = output.match(/\bv[0-9][A-Za-z0-9.+_-]*/)?.[0];
  if (!version) throw new Error(`Invalid ${program} version output: ${output.slice(0, 300)}`);
  return version;
}

async function vmConfiguration(file: string): Promise<{ vmType?: string; arch?: string } | null> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length) throw document.errors[0];
  if (!isMap(document.contents)) throw new Error(`Invalid Colima configuration: ${file}`);
  const vmType = document.get('vmType');
  const arch = document.get('arch');
  if ((vmType != null && typeof vmType !== 'string') || (arch != null && typeof arch !== 'string')) {
    throw new Error(`Invalid Colima VM type or architecture: ${file}`);
  }
  return { vmType: vmType || undefined, arch: arch || undefined };
}

async function requiredQemu(
  platform: NodeJS.Platform, architecture: string, env: NodeJS.ProcessEnv, run: Runner, profile: string
): Promise<string | null> {
  let supportsVz = false;
  if (platform === 'darwin') {
    const version = await run('/usr/bin/sw_vers', ['-productVersion'], env, 10_000);
    if (!/^\d+(?:\.\d+)*$/.test(version)) throw new Error(`Invalid macOS version: ${version}`);
    supportsVz = Number(version.split('.')[0]) >= 13;
  }

  const directory = await configDirectory(env.HOME || os.homedir(), env, platform);
  const configuration = await vmConfiguration(path.join(directory, profile, 'colima.yaml')) ??
    await vmConfiguration(path.join(directory, '_templates', 'default.yaml'));
  const instance = profile === 'default' ? 'colima' : `colima-${profile}`;
  const state = await vmConfiguration(path.join(env.LIMA_HOME || path.join(directory, '_lima'), instance, 'colima.yaml'));
  const vmType = state?.vmType || configuration?.vmType || (supportsVz ? 'vz' : 'qemu');
  const host = architecture === 'x64' ? 'x86_64' : 'aarch64';
  const configuredArch = state?.arch || configuration?.arch;
  let guest = host;
  if (configuredArch) {
    if (['x86_64', 'amd', 'amd64', 'x86', 'x64'].includes(configuredArch)) guest = 'x86_64';
    else if (['aarch64', 'arm', 'arm64', 'm1'].includes(configuredArch)) guest = 'aarch64';
    else throw new Error(`Unsupported Colima architecture: ${configuredArch}`);
  }
  return platform === 'linux' || !supportsVz || vmType === 'qemu' || guest !== host
    ? `qemu-system-${guest}` : null;
}

export function createColimaInstaller({
  directory,
  platform = process.platform,
  architecture = process.arch,
  environment = process.env,
  request = fetch,
  run,
  download
}: InstallerOptions) {
  if (platform === 'win32') {
    return createWindowsInstaller({
      directory, architecture, environment, run: run ?? runWindowsCommand,
      download: download ?? ((repository, assetName, destination, progress) =>
        downloadRelease(repository, assetName, destination, request, progress))
    });
  }
  const execute = run ?? runCommand;
  const env = commandEnvironment(environment, platform);

  async function installDependencies(profile: string, runtime: CreatableColimaRuntime, progress: Progress): Promise<void> {
    progress({ stage: 'checking' });
    const qemu = await requiredQemu(platform, architecture, env, execute, profile);
    const dependencies = [
      { formula: 'lima', commands: ['lima', 'limactl'] },
      ...(qemu ? [{ formula: 'qemu', commands: ['qemu-img', qemu] }] : []),
      ...(runtime === 'docker' ? [{ formula: 'docker', commands: ['docker'] }] : [])
    ];
    const missing: string[] = [];
    for (const dependency of dependencies) {
      for (const command of dependency.commands) {
        try {
          await execute(command, ['--version'], env, 10_000);
        } catch (error) {
          if (!isMissing(error)) throw new Error(`Unable to run ${command}: ${errorDetail(error)}`);
          if (!missing.includes(dependency.formula)) missing.push(dependency.formula);
        }
      }
    }
    if (missing.length === 0) return;
    progress({ stage: 'dependencies', detail: missing.join(', ') });
    const brewEnv = { ...env, NONINTERACTIVE: '1', HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_INSTALL_CLEANUP: '1' };
    try {
      await execute('brew', ['install', ...missing], brewEnv, 45 * 60_000,
        (detail) => progress({ stage: 'dependencies', detail }));
    } catch (error) {
      if (isMissing(error)) {
        throw new Error(`Homebrew is required to install ${missing.join(', ')}. Install it from https://brew.sh/ or install these dependencies yourself, then retry.`);
      }
      throw new Error(`Homebrew could not install ${missing.join(', ')}: ${errorDetail(error)}`);
    }
    for (const dependency of dependencies.filter((item) => missing.includes(item.formula))) {
      for (const command of dependency.commands) {
        try {
          await execute(command, ['--version'], env, 10_000);
        } catch (error) {
          throw new Error(`Homebrew installed ${dependency.formula}, but ${command} is unavailable: ${errorDetail(error)}`);
        }
      }
    }
  }

  async function stageColima(asset: string, file: string, progress: Progress): Promise<string> {
    progress({ stage: 'colima' });
    const version = await downloadRelease('abiosoft/colima', () => asset, file, request,
      (current, total) => progress({ stage: 'colima', current, total }));
    const downloaded = versionFromOutput(await execute(file, ['version'], env, 15_000), 'Colima');
    if (downloaded !== version) throw new Error('Downloaded Colima version does not match the release');
    return version;
  }

  async function withStagingDirectory<T>(use: (directory: string) => Promise<T>): Promise<T> {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temporaryDirectory = await fs.mkdtemp(path.join(directory, '.colima-install-'));
    try {
      return await use(temporaryDirectory);
    } finally {
      await fs.rm(temporaryDirectory, { recursive: true, force: true });
    }
  }

  return {
    async prepareInstance(profile: string, runtime: CreatableColimaRuntime, installColima: boolean, progress: Progress): Promise<void> {
      const names = platformNames(platform, architecture);
      await installDependencies(profile, runtime, progress);
      if (installColima) {
        await withStagingDirectory(async (temporaryDirectory) => {
          const file = path.join(temporaryDirectory, 'colima');
          await stageColima(names.colima, file, progress);
          progress({ stage: 'verifying' });
          await fs.rename(file, path.join(directory, 'colima'));
        });
      }
    },

    async install(progress: Progress = () => {}): Promise<ColimaInstallResult> {
      const names = platformNames(platform, architecture);
      await installDependencies('default', 'docker', progress);

      const dockerConfig = env.DOCKER_CONFIG || path.join(env.HOME || os.homedir(), '.docker');
      const plugin = path.resolve(dockerConfig, 'cli-plugins', 'docker-buildx');
      const managedBuildx = path.resolve(directory, 'docker-buildx');
      const pluginExists = await exists(plugin);
      const managedPlugin = pluginExists && (await fs.lstat(plugin)).isSymbolicLink() &&
        path.resolve(path.dirname(plugin), await fs.readlink(plugin)) === managedBuildx;
      let existingBuildx: string | undefined;
      let existingBuildxError: unknown;
      try {
        existingBuildx = versionFromOutput(await execute('docker', ['buildx', 'version'], env, 15_000), 'Docker Buildx');
      } catch (error) {
        existingBuildxError = error;
      }
      if (pluginExists && !managedPlugin && !existingBuildx) {
        throw new Error(`Docker Buildx at ${plugin} is not usable and will not be overwritten: ${errorDetail(existingBuildxError)}`);
      }
      const reuseBuildx = !!existingBuildx && !managedPlugin;
      return withStagingDirectory(async (temporaryDirectory) => {
        const colimaFile = path.join(temporaryDirectory, 'colima');
        const version = await stageColima(names.colima, colimaFile, progress);

        let installedBuildx = existingBuildx;
        if (!reuseBuildx) {
          progress({ stage: 'buildx' });
          const buildxFile = path.join(temporaryDirectory, 'docker-buildx');
          installedBuildx = await downloadRelease('docker/buildx', (tag) => `buildx-${tag}.${names.buildx}`, buildxFile, request,
            (current, total) => progress({ stage: 'buildx', current, total }));
          const downloadedVersion = versionFromOutput(await execute(buildxFile, ['version'], env, 15_000), 'Docker Buildx');
          if (downloadedVersion !== installedBuildx) throw new Error('Downloaded Docker Buildx version does not match the release');
          await fs.rename(buildxFile, managedBuildx);
          if (!managedPlugin) {
            await fs.mkdir(path.dirname(plugin), { recursive: true, mode: 0o700 });
            await fs.symlink(managedBuildx, plugin);
          }
        }
        progress({ stage: 'verifying' });
        const actualBuildx = versionFromOutput(await execute('docker', ['buildx', 'version'], env, 15_000), 'Docker Buildx');
        if (!reuseBuildx && actualBuildx !== installedBuildx) {
          throw new Error(`Docker is using Buildx ${actualBuildx} instead of ${installedBuildx}. Check Docker CLI plugin search paths.`);
        }
        await fs.rename(colimaFile, path.join(directory, 'colima'));
        return { version, buildxVersion: actualBuildx, buildxExisting: reuseBuildx };
      });
    }
  };
}
