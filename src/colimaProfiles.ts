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
