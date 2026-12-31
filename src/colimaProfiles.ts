// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
export const colimaRuntimes = ['docker', 'containerd'] as const;
export type ColimaRuntime = typeof colimaRuntimes[number];
export const creatableColimaRuntimes = colimaRuntimes;
export type CreatableColimaRuntime = typeof creatableColimaRuntimes[number];
export const containerdNamespace = 'default';

export function isCreatableColimaRuntime(value: unknown): value is CreatableColimaRuntime {
  return creatableColimaRuntimes.some((runtime) => runtime === value);
}

export function managementRuntime(value: unknown): CreatableColimaRuntime | null {
  return value === undefined ? 'docker' : baseColimaRuntime(value) ?? null;
}

export function nerdctlArgs(profile: string, args: readonly string[]): string[] {
  return ['nerdctl', `--profile=${profile}`, '--', ...nerdctlGuestArgs(args)];
}

export function nerdctlGuestArgs(args: readonly string[]): string[] {
  return ['--address=/run/containerd/containerd.sock', `--namespace=${containerdNamespace}`, ...args];
}

export function isColimaRuntime(value: unknown): value is ColimaRuntime {
  return colimaRuntimes.some((runtime) => runtime === value);
}

export function isIncusRuntime(value: unknown): boolean {
  const runtime = typeof value === 'string' && value.endsWith('+k3s') ? value.slice(0, -4) : value;
  return runtime === 'incus';
}

export function baseColimaRuntime(value: unknown): ColimaRuntime | undefined {
  const runtime = typeof value === 'string' && value.endsWith('+k3s') ? value.slice(0, -4) : value;
  return isColimaRuntime(runtime) ? runtime : undefined;
}

export function usableProfileName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 255 &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value) &&
    value !== 'colima' && !value.startsWith('colima-');
}

export function validProfileName(value: unknown): value is string {
  return usableProfileName(value) && value.length <= 52 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value);
}

export const defaultProfileCpu = 2;
export const defaultProfileMemory = 2;
export const defaultProfileDisk = 100;
export const maximumProfileDisk = 1_048_576;

export interface ColimaCreateResources {
  cpu: number;
  memory: number;
  disk: number;
}

export interface HostCapacity {
  hostCpus: number;
  hostMemory: number;
}

export function formatProfileMemory(value: number): string | null {
  if (!Number.isFinite(value) || value < 1) return null;
  const text = value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  if (!/^\d+(?:\.\d{1,3})?$/.test(text) || Math.abs(Number(text) - value) > 0.0005) return null;
  return text;
}

export function normalizeCreateResources(value: unknown, host: HostCapacity): ColimaCreateResources | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const resources = value as Record<string, unknown>;
  const keys = Object.keys(resources);
  if (keys.length !== 3 || keys.some((key) => key !== 'cpu' && key !== 'memory' && key !== 'disk')) return null;
  const { cpu, memory, disk } = resources;
  const formattedMemory = typeof memory === 'number' ? formatProfileMemory(memory) : null;
  if (typeof cpu !== 'number' || !Number.isInteger(cpu) || cpu < 1 || cpu > host.hostCpus ||
      formattedMemory === null || Number(formattedMemory) > host.hostMemory ||
      typeof disk !== 'number' || !Number.isSafeInteger(disk) || disk < 1 || disk > maximumProfileDisk) return null;
  return { cpu, memory: Number(formattedMemory), disk };
}

export function createResourceFlags(resources: ColimaCreateResources): string[] {
  const memory = formatProfileMemory(resources.memory);
  if (!Number.isInteger(resources.cpu) || resources.cpu < 1 || memory === null ||
      !Number.isSafeInteger(resources.disk) || resources.disk < 1 || resources.disk > maximumProfileDisk) {
    throw new Error('Invalid create resources');
  }
  return [`--cpus=${resources.cpu}`, `--memory=${memory}`, `--disk=${resources.disk}`];
}
