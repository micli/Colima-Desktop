// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot

export interface LoopbackDockerEndpoint {
  host: string;
  port: number;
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

export function dockerHostFlag(connection: string): string {
  return parseLoopbackDockerEndpoint(connection) ? connection : `unix://${connection}`;
}
