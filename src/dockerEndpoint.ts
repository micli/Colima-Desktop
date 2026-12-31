// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Docker connection values. Unix callers pass a socket path. Windows passes a
// TCP bridge to the WSL guest socket. That bridge is 127.0.0.1 when WSL
// forwards it, otherwise the guest's private virtual address. Those strings
// never reach the Unix socket path, and public addresses are rejected.
import type { RequestOptions } from 'node:http';
import { hostCommand, windowsProcessEnvironment } from './platform';

export interface LoopbackDockerEndpoint {
  host: string;
  port: number;
}

export interface DockerBridgeConnection {
  socketPath: string;
  close(): Promise<void>;
}

export interface DockerBridge {
  connect(profile: string): Promise<DockerBridgeConnection | null>;
}

export function loopbackDockerEndpoint(port: number): string {
  return bridgeDockerEndpoint('127.0.0.1', port);
}

/** Private and loopback addresses only. A bridge must not become a remote Docker host. */
export function isDockerBridgeHost(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^(?:0|[1-9]\d{0,2})$/.test(part))) return false;
  const numbers = parts.map(Number);
  if (numbers.some((part) => part > 255)) return false;
  const a = numbers[0] ?? -1;
  const b = numbers[1] ?? -1;
  return host === '127.0.0.1' || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function bridgeDockerEndpoint(host: string, port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !isDockerBridgeHost(host)) {
    throw new Error('Invalid Docker bridge endpoint');
  }
  return `tcp://${host}:${port}`;
}

export function parseLoopbackDockerEndpoint(value: string): LoopbackDockerEndpoint | null {
  const match = /^tcp:\/\/(\d{1,3}(?:\.\d{1,3}){3}):([1-9]\d{0,4})$/.exec(value);
  const host = match?.[1];
  const port = Number(match?.[2]);
  if (!host || !isDockerBridgeHost(host) || port > 65535) return null;
  return { host, port };
}

export function dockerConnectionOptions(connection: string): { socketPath: string } | { host: string; port: number; protocol: 'http' } {
  const endpoint = parseLoopbackDockerEndpoint(connection);
  return endpoint ? { ...endpoint, protocol: 'http' } : { socketPath: connection };
}

export function dockerHostFlag(connection: string): string {
  return parseLoopbackDockerEndpoint(connection) ? connection : `unix://${connection}`;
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
