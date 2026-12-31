// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import http from 'node:http';
import type { IncomingMessage } from 'node:http';
import { StringDecoder } from 'node:string_decoder';
import Docker from 'dockerode';
import { ContainerLogHistory, containerLogBoundaryLimit, containerLogPageSize } from '../../containerLogs';
import type { ContainerLogCursor, ContainerLogEvent, ContainerLogPage } from '../../types';
import { dockerConnectionOptions, dockerRequestOptions } from '../../dockerEndpoint';
import { containerId, defaultDockerSocket } from './dockerService';
import { errorDetail } from '../../errors';

const sessionLimit = 4;

export type ContainerLogSource = (options: { follow: boolean; tail: number | 'all'; until?: string },
  signal: AbortSignal) => Promise<AsyncIterable<string>>;

interface Session {
  open: ContainerLogSource;
  controller: AbortController;
  historyLoading: boolean;
  resume?: () => void;
}

function sessionId(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error('Invalid log session ID');
  return value;
}

function cursorValue(value: unknown): ContainerLogCursor {
  if (!value || typeof value !== 'object' || !('timestamp' in value) || typeof value.timestamp !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value.timestamp) ||
      !Number.isFinite(Date.parse(value.timestamp)) || !('boundaryCount' in value) ||
      typeof value.boundaryCount !== 'number' || !Number.isSafeInteger(value.boundaryCount) ||
      value.boundaryCount < 1) {
    throw new Error('Invalid log history cursor');
  }
  if (value.boundaryCount > containerLogBoundaryLimit) throw new Error('Log history boundary exceeds the 100,000-entry limit');
  return { timestamp: value.timestamp, boundaryCount: value.boundaryCount };
}

function unixTimestamp(timestamp: string): string {
  const [whole, fraction = ''] = timestamp.slice(0, -1).split('.');
  if (!whole) throw new Error('Invalid log timestamp');
  return `${Math.floor(Date.parse(`${whole}Z`) / 1000)}.${fraction.padEnd(9, '0')}`;
}

export async function* decodeContainerLogs(source: AsyncIterable<Uint8Array>, tty: boolean): AsyncGenerator<string> {
  const stdout = new StringDecoder('utf8');
  const stderr = new StringDecoder('utf8');
  const system = new StringDecoder('utf8');
  const header = Buffer.alloc(8);
  let headerLength = 0;
  let remaining = 0;
  let stream = 1;
  let systemError = '';
  for await (const input of source) {
    const chunk = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
    if (tty) {
      const text = stdout.write(chunk);
      if (text) yield text;
      continue;
    }
    let offset = 0;
    while (offset < chunk.length) {
      if (remaining === 0) {
        const length = Math.min(8 - headerLength, chunk.length - offset);
        chunk.copy(header, headerLength, offset, offset + length);
        headerLength += length;
        offset += length;
        if (headerLength < 8) continue;
        stream = header[0] ?? 255;
        if (stream > 3 || header[1] !== 0 || header[2] !== 0 || header[3] !== 0) throw new Error('Invalid Docker log frame');
        remaining = header.readUInt32BE(4);
        headerLength = 0;
        if (stream === 3 && remaining > 8192) throw new Error('Docker log error response is too large');
        if (stream === 3 && remaining === 0) throw new Error('Docker log stream reported an error');
        if (remaining === 0) continue;
      }
      const length = Math.min(remaining, chunk.length - offset);
      const bytes = chunk.subarray(offset, offset + length);
      offset += length;
      remaining -= length;
      if (stream === 3) {
        systemError += system.write(bytes);
        if (remaining === 0) throw new Error((systemError + system.end()).trim() || 'Docker log stream reported an error');
        continue;
      }
      const text = (stream === 2 ? stderr : stdout).write(bytes);
      if (text) yield text;
    }
  }
  if (!tty && (headerLength !== 0 || remaining !== 0)) throw new Error('Incomplete Docker log frame');
  const output = stdout.end();
  const errors = stderr.end();
  if (output) yield output;
  if (errors) yield errors;
}

function openLogs(socketPath: string, id: string, options: { follow: boolean; tail: number | 'all'; until?: string }, signal: AbortSignal): Promise<IncomingMessage> {
  const params = new URLSearchParams({
    stdout: '1', stderr: '1', timestamps: '1', follow: options.follow ? '1' : '0', tail: String(options.tail)
  });
  if (options.until) params.set('until', options.until);
  return new Promise((resolve, reject) => {
    const request = http.get(dockerRequestOptions(socketPath, `/containers/${id}/logs?${params}`, signal), (response) => {
      request.setTimeout(0);
      if (response.statusCode === 200) {
        if (!options.follow) response.setTimeout(30_000, () => response.destroy(new Error('Docker log history timed out')));
        resolve(response);
        return;
      }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        body += chunk;
        if (body.length > 8192) response.destroy(new Error('Docker error response is too large'));
      });
      response.on('error', reject);
      response.on('end', () => {
        let detail = body.trim();
        try {
          const parsed: unknown = JSON.parse(body);
          if (parsed && typeof parsed === 'object' && 'message' in parsed && typeof parsed.message === 'string') detail = parsed.message;
        } catch {
          // Docker may return a non-JSON error body.
        }
        reject(new Error(`Docker logs HTTP ${response.statusCode}${detail ? `: ${detail}` : ''}`));
      });
    });
    request.setTimeout(10_000, () => request.destroy(new Error('Docker logs connection timed out')));
    request.on('error', reject);
  });
}

export function createContainerLogService(socket: string | (() => string) = defaultDockerSocket) {
  const owners = new Map<number, Map<number, Session>>();

  function get(owner: number, id: unknown): Session {
    const session = owners.get(owner)?.get(sessionId(id));
    if (!session) throw new Error('Log session is unavailable');
    return session;
  }

  function close(owner: number, id: number, session: Session) {
    const sessions = owners.get(owner);
    if (sessions?.get(id) !== session) return;
    sessions.delete(id);
    if (!sessions.size) owners.delete(owner);
    session.controller.abort();
    session.resume?.();
  }

  return {
    async start(owner: number, value: unknown, target: unknown, emit: (event: ContainerLogEvent) => void,
      source?: ContainerLogSource): Promise<void> {
      const id = sessionId(value);
      const sessions = owners.get(owner) ?? new Map<number, Session>();
      if (sessions.has(id)) throw new Error('Log session already exists');
      if (sessions.size >= sessionLimit) throw new Error('Too many log sessions');
      const socketPath = typeof socket === 'function' ? socket() : socket;
      const controller = new AbortController();
      let tty: boolean | undefined;
      const open: ContainerLogSource = source ?? (async (options, signal) => {
        const container = containerId(target);
        if (tty === undefined) {
          const details = await new Docker({ ...dockerConnectionOptions(socketPath), timeout: 10_000 }).getContainer(container).inspect({ abortSignal: signal });
          if (typeof details.Config?.Tty !== 'boolean') throw new Error('Container TTY setting is unavailable');
          tty = details.Config.Tty;
        }
        return decodeContainerLogs(await openLogs(socketPath, container, {
          ...options, until: options.until ? unixTimestamp(options.until) : undefined
        }, signal), tty);
      });
      const session: Session = { open, controller, historyLoading: false };
      sessions.set(id, session);
      owners.set(owner, sessions);
      try {
        const stream = await session.open({ follow: true, tail: containerLogPageSize }, session.controller.signal);
        function report(event: ContainerLogEvent): boolean {
          try {
            emit(event);
            return true;
          } catch (error) {
            console.error('Unable to deliver container log event:', error);
            close(owner, id, session);
            return false;
          }
        }
        void (async () => {
          try {
            for await (const data of stream) {
              if (session.controller.signal.aborted) return;
              await new Promise<void>((resolve) => {
                session.resume = resolve;
                if (!report({ id, type: 'data', data })) resolve();
              });
              if (session.controller.signal.aborted) return;
            }
            if (!session.controller.signal.aborted) report({ id, type: 'end' });
          } catch (error) {
            if (!session.controller.signal.aborted) report({ id, type: 'error', detail: errorDetail(error) });
          }
        })();
      } catch (error) {
        close(owner, id, session);
        throw error;
      }
    },

    resume(owner: number, id: unknown): void {
      const session = get(owner, id);
      const resume = session.resume;
      session.resume = undefined;
      resume?.();
    },

    async previous(owner: number, id: unknown, value: unknown): Promise<ContainerLogPage> {
      const session = get(owner, id);
      const cursor = cursorValue(value);
      if (session.historyLoading) throw new Error('A log history request is already in progress');
      session.historyLoading = true;
      try {
        // File-based Docker drivers can apply tail before until; retain the page locally instead.
        const stream = await session.open({
          follow: false, tail: 'all', until: cursor.timestamp
        }, session.controller.signal);
        const history = new ContainerLogHistory(cursor);
        for await (const chunk of stream) {
          history.append(chunk);
        }
        return history.finish();
      } finally {
        session.historyLoading = false;
      }
    },

    close(owner: number, value: unknown): void {
      const id = sessionId(value);
      const session = owners.get(owner)?.get(id);
      if (session) close(owner, id, session);
    },

    closeOwner(owner: number): void {
      for (const [id, session] of owners.get(owner) ?? []) close(owner, id, session);
    }
  };
}
