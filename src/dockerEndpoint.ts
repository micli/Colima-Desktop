// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Docker connection values. Unix callers pass a socket path. Windows passes a
// TCP bridge to the WSL guest socket. That bridge is 127.0.0.1 when WSL
// forwards it, otherwise the guest's private virtual address. Those strings
// never reach the Unix socket path, and public addresses are rejected.
import type { RequestOptions } from 'node:http';
import { hostCommand, windowsProcessEnvironment } from './platform';
import { dockerHostFlag, parseLoopbackDockerEndpoint, type LoopbackDockerEndpoint } from './dockerEndpointShared';
export {
  bridgeDockerEndpoint,
  dockerHostFlag,
  isDockerBridgeHost,
  loopbackDockerEndpoint,
  parseLoopbackDockerEndpoint
} from './dockerEndpointShared';
export type { LoopbackDockerEndpoint } from './dockerEndpointShared';

export interface DockerBridgeConnection {
  socketPath: string;
  close(): Promise<void>;
}

export interface DockerBridge {
  connect(profile: string): Promise<DockerBridgeConnection | null>;
}

export function dockerConnectionOptions(connection: string): { socketPath: string } | { host: string; port: number; protocol: 'http' } {
  const endpoint = parseLoopbackDockerEndpoint(connection);
  return endpoint ? { ...endpoint, protocol: 'http' } : { socketPath: connection };
}

export function dockerRequestOptions(connection: string, path: string, signal?: AbortSignal): RequestOptions {
  const endpoint = parseLoopbackDockerEndpoint(connection);
  return endpoint ? { ...endpoint, path, signal } : { socketPath: connection, path, signal };
}

/** Unix keeps a local docker process. A Windows bridge is reached from the WSL guest. */
export function dockerCliCommand(
  connection: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env
): { file: string; args: string[] } {
  const command = ['--host', dockerHostFlag(connection), ...args];
  if (!parseLoopbackDockerEndpoint(connection)) return { file: 'docker', args: command };
  return hostCommand(platform, 'docker', command, environment);
}

export function dockerProcess(
  args: string[],
  platform: NodeJS.Platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env
): { file: string; args: string[]; env: NodeJS.ProcessEnv } {
  const host = args[0] === '--host' ? args[1] : undefined;
  if (!host || !parseLoopbackDockerEndpoint(host)) return { file: 'docker', args, env: environment };
  return { ...hostCommand(platform, 'docker', args, environment), env: windowsProcessEnvironment(environment) };
}
