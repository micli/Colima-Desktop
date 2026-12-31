// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { ContainerCreationError, validateContainerCreate } from './containerCreation';
import type { ContainerConfiguration } from './types';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validateContainerConfiguration(input: unknown): ContainerConfiguration {
  if (!record(input)) throw new ContainerCreationError('containerConfigurationInvalid');
  const request = validateContainerCreate({ ...input, image: { source: 'local', id: input.imageId } });
  if (!request.name || typeof input.image !== 'string' || typeof input.imageId !== 'string' ||
      typeof input.revision !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(input.revision) ||
      typeof input.networkMode !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,255}$/.test(input.networkMode) ||
      typeof input.publishAllPorts !== 'boolean' || !Array.isArray(input.exposedPorts) ||
      !input.exposedPorts.every((port) => typeof port === 'string' && /^(?:[1-9]\d{0,4})\/(?:tcp|udp)$/.test(port) &&
        Number(port.split('/')[0]) <= 65535) ||
      !Array.isArray(input.entrypoint) || input.entrypoint.length > 128 ||
      !input.entrypoint.every((arg) => typeof arg === 'string' && arg.length <= 8192 && !arg.includes('\0')) ||
      typeof input.workingDirectory !== 'string' || input.workingDirectory.length > 4096 ||
      input.workingDirectory.includes('\0') || (input.workingDirectory !== '' && !input.workingDirectory.startsWith('/')) ||
      ((input.networkMode === 'host' || input.networkMode === 'none') && (request.ports.length > 0 || input.publishAllPorts))) {
    throw new ContainerCreationError('containerConfigurationInvalid');
  }
  return {
    ...request, image: input.image, imageId: input.imageId, revision: input.revision,
    networkMode: input.networkMode, publishAllPorts: input.publishAllPorts,
    exposedPorts: [...input.exposedPorts], entrypoint: [...input.entrypoint], workingDirectory: input.workingDirectory
  };
}
