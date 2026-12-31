// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { validateContainerConfiguration } from '../../containerConfiguration';
import type { ContainerConfiguration } from '../../types';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function object(value: unknown, message: string): Record<string, unknown> {
  if (!record(value)) throw new Error(message);
  return value;
}

export function configurationFromInspect(value: unknown): ContainerConfiguration {
  const info = object(value, 'Incomplete container configuration');
  const config = object(info.Config, 'Incomplete container configuration');
  const host = object(info.HostConfig, 'Incomplete container configuration');
  const state = object(info.State, 'Incomplete container configuration');
  const labels = config.Labels == null ? {} : object(config.Labels, 'Invalid container labels');
  if (Object.keys(labels).some((key) => key.startsWith('com.docker.compose.') || key.startsWith('io.kubernetes.') ||
      key.startsWith('com.docker.swarm.'))) {
    throw new Error('Edit managed containers in their Compose or Kubernetes configuration');
  }
  if (host.AutoRemove === true) throw new Error('Auto-remove containers cannot be stopped and started again safely');
  if (!Array.isArray(info.Mounts) || typeof info.Name !== 'string' || typeof info.Image !== 'string' ||
      !['running', 'exited', 'created'].includes(String(state.Status))) {
    throw new Error('Container state does not support applying startup configuration');
  }
  if (!/^sha256:[a-f0-9]{64}$/.test(info.Image)) throw new Error('The original image ID is unavailable');
  const bindings = host.PortBindings == null ? {} : object(host.PortBindings, 'Invalid container port bindings');
  const ports: ContainerConfiguration['ports'] = [];
  for (const [port, entries] of Object.entries(bindings)) {
    const match = /^(\d+)\/(tcp|udp)$/.exec(port);
    if (!entries) continue;
    if (!match || !Array.isArray(entries)) throw new Error(`Unsupported container port binding: ${port}`);
    for (const entry of entries) {
      const binding = object(entry, 'Invalid container port bindings');
      if (typeof binding.HostIp !== 'string' || typeof binding.HostPort !== 'string') throw new Error('Invalid container port bindings');
      const hostIp = binding.HostIp || '0.0.0.0';
      if (!isIP(hostIp)) throw new Error('Invalid container host IP');
      ports.push({
        hostIp, hostPort: binding.HostPort ? Number(binding.HostPort) : null,
        containerPort: Number(match[1]), protocol: match[2] === 'udp' ? 'udp' : 'tcp'
      });
    }
  }
  const mounts = info.Mounts.map((mount) => {
    const item = object(mount, 'Invalid container mount');
    if (item.Type !== 'bind' && item.Type !== 'volume') throw new Error(`Unsupported mount type: ${String(item.Type)}`);
    if (typeof item.Destination !== 'string' || typeof item.RW !== 'boolean') throw new Error('Invalid container mount');
    const source = item.Type === 'volume' ? item.Name : item.Source;
    if (typeof source !== 'string' || !source) throw new Error('Invalid container mount source');
    return { type: item.Type, source, target: item.Destination, readOnly: !item.RW };
  });
  const exposed = config.ExposedPorts == null ? {} : object(config.ExposedPorts, 'Invalid exposed ports');
  const environment = Array.isArray(config.Env) ? config.Env.map((entry) => {
    if (typeof entry !== 'string') throw new Error('Invalid container environment');
    return entry.includes('=') ? entry : `${entry}=`;
  }) : [];
  const entrypoint = Array.isArray(config.Entrypoint) ? config.Entrypoint : config.Entrypoint == null ? [] : [config.Entrypoint];
  const command = Array.isArray(config.Cmd) ? config.Cmd : [];
  if (!entrypoint.every((arg) => typeof arg === 'string') || !command.every((arg) => typeof arg === 'string')) {
    throw new Error('Invalid container command');
  }
  const revision = `sha256:${createHash('sha256').update(JSON.stringify([
    info.Name, info.Image, config, host, info.Mounts, state.Status, info.NetworkSettings
  ])).digest('hex')}`;
  return validateContainerConfiguration({
    name: info.Name.replace(/^\//, ''), image: typeof config.Image === 'string' ? config.Image : info.Image,
    imageId: info.Image, revision, start: state.Status === 'running', ports, mounts, environment, command, entrypoint,
    workingDirectory: typeof config.WorkingDir === 'string' ? config.WorkingDir : '',
    networkMode: typeof host.NetworkMode === 'string' && host.NetworkMode ? host.NetworkMode : 'bridge',
    publishAllPorts: host.PublishAllPorts === true,
    exposedPorts: [...new Set([...Object.keys(exposed), ...Object.keys(bindings)])]
  });
}

export function rejectStaticAddresses(networkSettings: unknown): void {
  if (networkSettings == null) return;
  const settings = object(networkSettings, 'Invalid network settings');
  if (settings.Networks == null) return;
  const networks = object(settings.Networks, 'Invalid networks');
  for (const endpoint of Object.values(networks)) {
    if (!record(endpoint) || endpoint.IPAMConfig == null) continue;
    const addresses = object(endpoint.IPAMConfig, 'Invalid IPAM configuration');
    if (Object.values(addresses).some((address) => address != null && address !== '' && (!Array.isArray(address) || address.length > 0))) {
      throw new Error('Containers with static network addresses cannot be restarted with a changed configuration');
    }
  }
}

export function checkedConfiguration(input: unknown, current: ContainerConfiguration): ContainerConfiguration {
  const submitted = object(input, 'Incomplete container configuration');
  if (submitted.revision !== current.revision) throw new Error('Container configuration changed outside the application; reload before saving');
  if (submitted.imageId !== current.imageId) throw new Error('Changing the container image is not supported');
  return validateContainerConfiguration({
    ...submitted, image: current.image, imageId: current.imageId, revision: current.revision, exposedPorts: current.exposedPorts
  });
}
