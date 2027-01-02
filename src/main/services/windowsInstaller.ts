// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Windows has no native Colima release. Installation runs inside a WSL guest:
// apt supplies QEMU and the Docker CLI, and official Linux archives supply Lima and Colima.
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CreatableColimaRuntime } from '../../colimaProfiles';
import { errorDetail } from '../../errors';
import { toWslPath, validWslDistribution, windowsExecutable, windowsProcessEnvironment } from '../../platform';
import type { ColimaInstallProgress, ColimaInstallResult } from '../../types';

const execFileAsync = promisify(execFile);

type Progress = (progress: ColimaInstallProgress) => void;
export type CommandRunner = (command: string, args: string[], environment: NodeJS.ProcessEnv,
  timeout: number, progress?: (line: string) => void) => Promise<string>;
type ReleaseDownload = (repository: string, assetName: (version: string) => string, destination: string,
  progress: (current: number, total: number) => void) => Promise<string>;

export interface WindowsInstallerOptions {
  directory: string;
  architecture?: string;
  environment?: NodeJS.ProcessEnv;
  run?: CommandRunner;
  download?: ReleaseDownload;
}

interface GuestPackages {
  qemu: boolean;
  firmware: boolean;
  docker: boolean;
  buildx: boolean;
  lima: boolean;
}

function linuxMachine(architecture: string): 'x86_64' | 'aarch64' {
  if (architecture === 'x64') return 'x86_64';
  if (architecture === 'arm64') return 'aarch64';
  throw new Error(`Unsupported platform or architecture: win32/${architecture}`);
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function versionFromOutput(output: string, program: string): string {
  const version = output.match(/\bv[0-9][A-Za-z0-9.+_-]*/)?.[0];
  if (!version) throw new Error(`Invalid ${program} version output: ${output.slice(0, 300)}`);
  return version;
}

function buildxVersionFromOutput(output: string): string {
  const version = output.match(/^(?:github\.com\/docker\/buildx|docker buildx)\s+v?([0-9][A-Za-z0-9.+_-]*)/im)?.[1];
  if (!version) throw new Error(`Invalid Docker Buildx version output: ${output.slice(0, 300)}`);
  return `v${version}`;
}

function requestedDistribution(requested: string | undefined): string | undefined {
  if (!requested) return undefined;
  if (!validWslDistribution(requested)) throw new Error(`Invalid WSL distribution: ${requested}`);
  return requested;
}

function defaultDistribution(list: string): string {
  const marked = list.split(/\r?\n/).map((line) => line.trim()).find((line) => line.startsWith('*'));
  const name = marked?.slice(1).trim().split(/\s+/)[0];
  if (name && validWslDistribution(name)) return name;
  const labeled = list.match(/Default Distribution:\s*([A-Za-z0-9][A-Za-z0-9._-]{0,63})/)?.[1];
  if (labeled) return labeled;
  throw new Error('WSL has no default distribution. Install Ubuntu, or set COLIMA_WSL_DISTRO, then retry.');
}

export const runWindowsCommand: CommandRunner = async (command, args, env, timeout, progress) => {
  const child = execFileAsync(command, args, {
    env: windowsProcessEnvironment(env), timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer', windowsHide: true
  });
  const decode = (value: Buffer) => value.length >= 2 && value[0] === 0xff && value[1] === 0xfe
    ? value.subarray(2).toString('utf16le')
    : value.includes(0) ? value.toString('utf16le').replace(/\u0000/g, '') : value.toString('utf8');
  if (progress) {
    for (const stream of [child.child.stdout, child.child.stderr]) {
      let pending = '';
      stream?.on('data', (chunk: Buffer) => {
        const lines = (pending + decode(chunk)).split(/[\r\n]/);
        pending = (lines.pop() ?? '').slice(-4096);
        for (const line of lines) {
          const clean = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim().slice(0, 500);
          if (clean) progress(clean);
        }
      });
    }
  }
  return decode((await child).stdout).trim();
};

export function createWindowsInstaller({
  directory,
  architecture = process.arch,
  environment = process.env,
  run = runWindowsCommand,
  download
}: WindowsInstallerOptions) {
  if (!download) throw new Error('The Windows installer requires a release download primitive');
  const fetchRelease = download;
  const machine = linuxMachine(architecture);
  const qemuCommand = `qemu-system-${machine}`;
  const qemuPackage = machine === 'aarch64' ? 'qemu-system-arm' : 'qemu-system-x86';
  const firmware = machine === 'aarch64' ? '/usr/share/AAVMF/AAVMF_CODE.fd' : '/usr/share/OVMF/OVMF_CODE_4M.fd';
  const wsl = windowsExecutable('wsl');
  const wslEnvironment = windowsProcessEnvironment(environment);
  let distribution = '';

  async function guest(command: string, args: string[], timeout: number, user?: string, progress?: (line: string) => void): Promise<string> {
    return run(wsl, ['--distribution', distribution, ...(user ? ['--user', user] : []), '--', command, ...args],
      wslEnvironment, timeout, progress);
  }

  async function unavailable(command: string, args: string[]): Promise<boolean> {
    try {
      await guest(command, args, 15_000);
      return false;
    } catch (error) {
      if (isMissing(error)) throw new Error('WSL is required to install Colima on Windows. Install WSL, then retry.');
      return true;
    }
  }

  async function ensureDistribution(progress: Progress): Promise<void> {
    progress({ stage: 'checking' });
    const requested = requestedDistribution(environment.COLIMA_WSL_DISTRO);
    let list = '';
    try {
      list = await run(wsl, ['--list', '--verbose'], wslEnvironment, 20_000);
    } catch (error) {
      if (isMissing(error)) throw new Error('WSL is required to install Colima on Windows. Install WSL, then retry.');
      if (!requested) throw new Error(`Unable to inspect WSL: ${errorDetail(error)}`);
    }
    distribution = requested ?? defaultDistribution(list);
    try {
      await guest('true', [], 20_000);
    } catch (error) {
      if (isMissing(error)) throw new Error('WSL is required to install Colima on Windows. Install WSL, then retry.');
      progress({ stage: 'dependencies', detail: distribution });
      try {
        await run(wsl, ['--install', distribution, '--no-launch'], wslEnvironment, 30 * 60_000,
          (detail) => progress({ stage: 'dependencies', detail }));
        await guest('true', [], 60_000);
      } catch (installError) {
        throw new Error(`WSL distribution ${distribution} is not ready: ${errorDetail(installError)}`);
      }
    }
  }

  async function requirements(runtime: CreatableColimaRuntime): Promise<GuestPackages> {
    return {
      qemu: await unavailable(qemuCommand, ['--version']) || await unavailable('qemu-img', ['--version']),
      firmware: await unavailable('test', ['-e', firmware]),
      docker: runtime === 'docker' && await unavailable('docker', ['--version']),
      buildx: runtime === 'docker' && await unavailable('docker', ['buildx', 'version']),
      lima: await unavailable('lima', ['--version']) || await unavailable('limactl', ['--version'])
    };
  }

  async function installPackages(required: GuestPackages, progress: Progress): Promise<void> {
    const packages = [
      ...(required.qemu ? [qemuPackage, 'qemu-utils'] : []),
      ...(required.firmware ? ['ovmf'] : []),
      ...(required.docker ? ['docker.io'] : []),
      ...(required.docker || required.buildx ? ['docker-buildx'] : [])
    ];
    if (packages.length === 0 && !required.lima) return;
    progress({ stage: 'dependencies', detail: [...packages, ...(required.lima ? ['lima'] : [])].join(', ') });
    if (packages.length > 0) {
      const script = [
        'set -eu',
        'export DEBIAN_FRONTEND=noninteractive',
        'apt-get update',
        `apt-get install -y --no-install-recommends ${packages.join(' ')}`,
        required.docker ? 'systemctl disable --now docker.socket docker.service containerd.service || true' : 'true'
      ].join('\n');
      await guest('sh', ['-lc', script], 45 * 60_000, 'root', (detail) => progress({ stage: 'dependencies', detail }));
    }
    if (required.lima) {
      await fs.mkdir(directory, { recursive: true });
      const archive = path.join(directory, `.lima-${machine}.tar.gz`);
      await fetchRelease('lima-vm/lima', (tag) => `lima-${tag.replace(/^v/, '')}-Linux-${machine}.tar.gz`, archive,
        (current, total) => progress({ stage: 'dependencies', current, total }));
      await guest('tar', ['-xzf', toWslPath(archive), '-C', '/usr/local'], 10 * 60_000, 'root');
      await fs.rm(archive, { force: true });
    }
  }

  async function installColima(progress: Progress): Promise<string> {
    progress({ stage: 'colima' });
    await fs.mkdir(directory, { recursive: true });
    const staged = path.join(directory, `.colima-${machine}`);
    const version = await fetchRelease('abiosoft/colima', () => `colima-Linux-${machine}`, staged,
      (current, total) => progress({ stage: 'colima', current, total }));
    try {
      await guest('install', ['-m', '755', toWslPath(staged), '/usr/local/bin/colima'], 60_000, 'root');
      const installed = versionFromOutput(await guest('colima', ['version'], 20_000), 'Colima');
      if (installed !== version) throw new Error('Downloaded Colima version does not match the release');
      return installed;
    } finally {
      await fs.rm(staged, { force: true });
    }
  }

  return {
    async prepareInstance(_profile: string, runtime: CreatableColimaRuntime, installColimaBinary: boolean, progress: Progress): Promise<void> {
      await ensureDistribution(progress);
      await installPackages(await requirements(runtime), progress);
      if (installColimaBinary) {
        await installColima(progress);
        progress({ stage: 'verifying' });
      }
    },

    async install(progress: Progress = () => {}): Promise<ColimaInstallResult> {
      await ensureDistribution(progress);
      const required = await requirements('docker');
      await installPackages(required, progress);
      const version = await installColima(progress);
      if (required.buildx || required.docker) progress({ stage: 'buildx' });
      progress({ stage: 'verifying' });
      const buildxVersion = buildxVersionFromOutput(await guest('docker', ['buildx', 'version'], 20_000));
      return { version, buildxVersion, buildxExisting: !required.buildx && !required.docker };
    }
  };
}
