// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ContainerLogHistory, firstContainerLogCursor, previousContainerLogPage } from '../src/containerLogs';
import { createContainerLogService, decodeContainerLogs } from '../src/main/services/containerLogService';
import type { ContainerLogEvent } from '../src/types';

const container = 'abcdef1234567890';
const baseSeconds = 1767225600n;

function line(index: number, nanos = index): string {
  return `2026-01-01T00:00:00.${String(nanos).padStart(9, '0')}Z log-${index}\n`;
}

function frame(text: string | Buffer, stream = 1): Buffer {
  const body = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

async function* chunks(buffer: Buffer): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < buffer.length; offset += 3) yield buffer.subarray(offset, offset + 3);
}

async function collect(source: AsyncIterable<string>): Promise<string> {
  let text = '';
  for await (const chunk of source) text += chunk;
  return text;
}

async function waitFor(check: () => boolean, description: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await delay(10);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

test('decodes fragmented Docker frames and UTF-8 for stdout, stderr, and TTY', async () => {
  const character = Buffer.from('猫');
  const multiplexed = Buffer.concat([
    frame(Buffer.concat([Buffer.from('out '), character.subarray(0, 1)])),
    frame(character.subarray(1)),
    frame(' error\n', 2)
  ]);
  assert.equal(await collect(decodeContainerLogs(chunks(multiplexed), false)), 'out 猫 error\n');
  assert.equal(await collect(decodeContainerLogs(chunks(Buffer.from('raw 猫\n')), true)), 'raw 猫\n');
  await assert.rejects(collect(decodeContainerLogs(chunks(multiplexed.subarray(0, -1)), false)), /Incomplete Docker log frame/);
  await assert.rejects(collect(decodeContainerLogs(chunks(Buffer.from([9, 0, 0, 0, 0, 0, 0, 0])), false)), /Invalid Docker log frame/);
  await assert.rejects(collect(decodeContainerLogs(chunks(frame('Error grabbing logs: 错误\n', 3)), false)), /错误/);
});

test('pages equal timestamps without repeating lines and reports unavailable boundaries', () => {
  const all = Array.from({ length: 3300 }, (_, index) => line(index, index < 2800 ? 1 : 2));
  const live = all.slice(-1000).join('');
  const cursor = firstContainerLogCursor(live);
  assert.deepEqual(cursor, { timestamp: '2026-01-01T00:00:00.000000001Z', boundaryCount: 500 });
  assert.ok(cursor);
  const history = new ContainerLogHistory(cursor);
  const text = all.filter((_, index) => index < 2800).join('');
  for (let offset = 0; offset < text.length; offset += 47) history.append(text.slice(offset, offset + 47));
  const first = history.finish();
  assert.equal(first.text, all.slice(1300, 2300).join(''));
  assert.equal(first.cursor?.boundaryCount, 1500);
  assert.equal(first.hasMore, true);
  assert.ok(first.cursor);
  const secondHistory = new ContainerLogHistory(first.cursor);
  secondHistory.append(text);
  const second = secondHistory.finish();
  assert.equal(second.text, all.slice(300, 1300).join(''));
  assert.equal(second.cursor?.boundaryCount, 2500);
  assert.ok(second.cursor);
  const last = previousContainerLogPage(text, second.cursor);
  assert.equal(last.text, all.slice(0, 300).join(''));
  assert.equal(last.hasMore, false);
  assert.throws(() => previousContainerLogPage(all.slice(0, 2).join(''), cursor), /history changed/i);
  assert.throws(() => firstContainerLogCursor('without a timestamp\n'), /usable timestamp/);
  assert.throws(() => new ContainerLogHistory(cursor).append(`2026-01-01T00:00:00.000000001Z ${'x'.repeat(4 * 1024 * 1024)}`), /8 MiB/);
  const largeBoundary = new ContainerLogHistory({ timestamp: cursor.timestamp, boundaryCount: 2 });
  const largeLine = `2026-01-01T00:00:00.000000001Z ${'x'.repeat(1_500_000)}\n`;
  largeBoundary.append(largeLine);
  largeBoundary.append(largeLine);
  largeBoundary.append(largeLine);
  assert.throws(() => largeBoundary.finish(), /boundary exceeds the 8 MiB limit/);
});

test('reads earlier logs even when Docker applies tail before until', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-logs-'));
  const socketPath = path.join(directory, 'docker.sock');
  const all = Array.from({ length: 5000 }, (_, index) => line(index));
  const requests: URL[] = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    requests.push(url);
    if (url.pathname.endsWith('/json')) {
      response.end(JSON.stringify({ Config: { Tty: false } }));
      return;
    }
    if (!url.pathname.endsWith('/logs')) {
      response.writeHead(404).end();
      return;
    }
    const tail = url.searchParams.get('tail');
    const selected = tail === 'all' ? all : all.slice(-Number(tail));
    const until = url.searchParams.get('until');
    const maximum = until ? BigInt(until.replace('.', '').padEnd(19, '0')) : null;
    const filtered = maximum === null ? selected : selected.filter((text) => {
      const nanos = BigInt(text.slice(20, 29));
      return baseSeconds * 1_000_000_000n + nanos <= maximum;
    });
    response.writeHead(200);
    response.end(frame(filtered.join('')));
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  const service = createContainerLogService(socketPath);
  t.after(async () => {
    service.closeOwner(1);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
    fs.rmdirSync(directory);
  });
  let live = '';
  let ended = false;
  await service.start(1, 1, container, (event) => {
    if (event.type === 'data') {
      live += event.data;
      service.resume(1, 1);
    } else if (event.type === 'end') ended = true;
  });
  await waitFor(() => ended, 'initial log output');
  assert.equal(live, all.slice(-1000).join(''));
  const cursor = firstContainerLogCursor(live);
  assert.ok(cursor);
  const page = await service.previous(1, 1, cursor);
  assert.equal(page.text, all.slice(3000, 4000).join(''));
  assert.equal(page.hasMore, true);
  const request = requests.find((url) => url.searchParams.get('until'));
  assert.equal(request?.searchParams.get('tail'), 'all');
  assert.equal(request?.searchParams.get('until'), '1767225600.000004000');
  assert.ok(page.cursor);
  const next = await service.previous(1, 1, page.cursor);
  assert.equal(next.text, all.slice(2000, 3000).join(''));
});

test('applies backpressure, closes live streams, and exposes Docker errors', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-log-stream-'));
  const socketPath = path.join(directory, 'docker.sock');
  let stream: http.ServerResponse | undefined;
  let disconnected = false;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname.endsWith('/json')) {
      response.end(JSON.stringify({ Config: { Tty: false } }));
    } else if (url.pathname.includes('bbbbbbbbbbbb')) {
      response.writeHead(500).end(JSON.stringify({ message: 'configured logging driver does not support reading' }));
    } else {
      stream = response;
      response.writeHead(200);
      response.flushHeaders();
      response.on('close', () => { disconnected = true; });
    }
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  const service = createContainerLogService(socketPath);
  t.after(async () => {
    service.closeOwner(1);
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
    fs.rmdirSync(directory);
  });
  const events: ContainerLogEvent[] = [];
  const starting = service.start(4, 4, container, () => {});
  service.closeOwner(4);
  await assert.rejects(starting, /abort/i);
  await service.start(1, 1, container, (event) => events.push(event));
  assert.ok(stream);
  stream.write(frame(line(1)));
  await waitFor(() => events.length === 1, 'first stream chunk');
  stream.write(frame(line(2)));
  await delay(50);
  assert.equal(events.length, 1);
  service.resume(1, 1);
  await waitFor(() => events.length === 2, 'second stream chunk');
  service.closeOwner(1);
  await waitFor(() => disconnected, 'stream cleanup');
  assert.throws(() => service.resume(1, 1), /unavailable/);
  await assert.rejects(service.start(1, 2, 'bbbbbbbbbbbb', () => {}), /does not support reading/);
  await assert.rejects(service.start(1, 3, '../bad', () => {}), /Invalid container ID/);
});
