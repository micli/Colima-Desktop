// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
export const registryMirrorLimit = 20;
export const defaultRegistryMirrors = [
  'https://docker.xuanyuan.me',
  'https://docker.1ms.run',
  'https://docker.m.daocloud.io'
] as const;

export function validRegistryMirror(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048 || value.trim() !== value || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !!url.hostname &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}
