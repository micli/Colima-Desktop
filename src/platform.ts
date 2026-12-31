// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Host primitives that differ between macOS, Linux, and Windows. Callers pass
// the target platform explicitly so a Windows host can still test Unix behavior.

export type DesktopPlatform = 'darwin' | 'linux' | 'win32';

export function desktopPlatform(platform: NodeJS.Platform = process.platform): DesktopPlatform {
  if (platform === 'darwin' || platform === 'linux' || platform === 'win32') return platform;
  throw new Error(`Unsupported platform: ${platform}`);
}

export function pathDelimiter(platform: DesktopPlatform): string {
  return platform === 'win32' ? ';' : ':';
}

/** Joins PATH entries with the target platform's delimiter, not the host's. */
export function joinPathEntries(platform: DesktopPlatform, entries: Array<string | false | null | undefined>): string {
  return entries.filter((entry): entry is string => !!entry).join(pathDelimiter(platform));
}

export function windowsExecutable(name: string): string {
  return name.toLowerCase().endsWith('.exe') ? name : `${name}.exe`;
}

export function validWslDistribution(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name);
}

/** Maps a drive path to the path WSL exposes under /mnt. Relative and UNC paths are rejected. */
export function toWslPath(file: string): string {
  const normalized = file.replace(/\//g, '\\');
  const match = /^([A-Za-z]):\\(.*)$/.exec(normalized);
  const drive = match?.[1];
  const rest = match?.[2];
  if (!drive || rest === undefined || normalized.includes('\0')) throw new Error(`Cannot map a Windows path into WSL: ${file}`);
  return `/mnt/${drive.toLowerCase()}/${rest.replace(/\\/g, '/')}`;
}

/**
 * wsl.exe writes UTF-16 to pipes unless this variable is set. Callers that
 * launch wsl.exe must pass the returned environment.
 */
export function windowsProcessEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return environment.WSL_UTF8 === '1' ? environment : { ...environment, WSL_UTF8: '1' };
}

/**
 * A bare command on Windows is a Linux guest command. An absolute path stays on
 * the Windows host so tests can execute a fixture without entering WSL.
 * COLIMA_WSL_DISTRO selects the distribution; otherwise WSL uses its default.
 */
export function hostCommand(
  platform: NodeJS.Platform,
  file: string,
  args: string[],
  environment: NodeJS.ProcessEnv = {}
): { file: string; args: string[] } {
  if (platform !== 'win32' || /^[A-Za-z]:[\\/]/.test(file) || file.startsWith('\\\\')) return { file, args };
  const distribution = environment.COLIMA_WSL_DISTRO;
  if (distribution && !validWslDistribution(distribution)) throw new Error(`Invalid WSL distribution: ${distribution}`);
  return {
    file: windowsExecutable('wsl'),
    args: [...(distribution ? ['--distribution', distribution] : []), '--', file, ...args]
  };
}

export function releaseSystem(platform: DesktopPlatform): 'Darwin' | 'Linux' {
  return platform === 'darwin' ? 'Darwin' : 'Linux';
}
