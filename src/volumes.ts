// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot

export const composeProjectLabel = 'com.docker.compose.project';
export const composeVolumeLabel = 'com.docker.compose.volume';
export const anonymousVolumeLabel = 'nerdctl/anonymous-volumes';

const inactiveVolumeStates = new Set(['created', 'exited', 'dead']);

export function volumeName(value: unknown): string {
  if (typeof value !== 'string' || value.length > 255 || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(value)) {
    throw new Error('Invalid volume name');
  }
  return value;
}

export function stringLabels(value: unknown): Record<string, string> {
  if (value == null) return {};
  if (typeof value === 'string') {
    const labels: Record<string, string> = {};
    for (const part of value.split(',').filter(Boolean)) {
      const separator = part.indexOf('=');
      if (separator <= 0) throw new Error('Invalid volume labels');
      labels[part.slice(0, separator)] = part.slice(separator + 1);
    }
    return labels;
  }
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid volume labels');
  const labels: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') throw new Error('Invalid volume labels');
    labels[key] = item;
  }
  return labels;
}

export function isAnonymousVolume(name: string, labels: Record<string, string>): boolean {
  return /^[a-f0-9]{64}$/.test(name) || Object.hasOwn(labels, anonymousVolumeLabel);
}

export function volumeInActiveUse(states: readonly string[]): boolean {
  return states.some((state) => !inactiveVolumeStates.has(state));
}
