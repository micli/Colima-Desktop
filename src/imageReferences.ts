// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { validHubRepository, validImageTag } from './containerCreation';

export function taggedImageReference(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 512 || /[\s@]/.test(value)) return null;
  const separator = value.lastIndexOf(':');
  const hasTag = separator > value.lastIndexOf('/');
  const repository = hasTag ? value.slice(0, separator) : value;
  const tag = hasTag ? value.slice(separator + 1) : 'latest';
  const parts = repository.split('/');
  const first = parts[0] ?? '';
  const host = parts.length > 1 && (first.toLowerCase() === 'localhost' || /[.:A-Z]/.test(first)) ? parts.shift() : undefined;
  if (repository.length > 255 || !validImageTag(tag) || !parts.every((part) => part && validHubRepository(part))) return null;
  if (host && !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[a-f0-9:]+\])(?::[0-9]+)?$/i.test(host)) return null;
  const dockerHub = !host || /^(docker\.io|index\.docker\.io)$/i.test(host);
  const registry = dockerHub ? 'docker.io' : host?.toLowerCase();
  const path = dockerHub && parts.length === 1 ? `library/${parts[0]}` : parts.join('/');
  const qualifiedRepository = `${registry}/${path}`;
  return { repository, tag, dockerHub, qualifiedRepository, reference: `${qualifiedRepository}:${tag}` };
}
