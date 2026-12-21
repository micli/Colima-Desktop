// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { ContainerLogCursor, ContainerLogPage } from './types';

export const containerLogPageSize = 1000;
export const containerLogBoundaryLimit = 100_000;
export const containerLogHistoryLimit = 8 * 1024 * 1024;

interface LogRecord {
  timestamp: string;
  text: string;
}

function timestampOf(line: string): string | null {
  const timestamp = line.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z) /)?.[1];
  return timestamp && Number.isFinite(Date.parse(timestamp)) ? timestamp : null;
}

function records(text: string): LogRecord[] {
  const result: LogRecord[] = [];
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const timestamp = timestampOf(line);
    if (timestamp) result.push({ timestamp, text: line });
    else {
      const previous = result.at(-1);
      if (!previous) throw new Error('Log output does not contain a usable timestamp');
      previous.text += line;
    }
  }
  return result;
}

function boundaryCount(items: LogRecord[], timestamp: string): number {
  let count = 0;
  while (count < items.length && items[count]?.timestamp === timestamp) count++;
  return count;
}

export function firstContainerLogCursor(text: string): ContainerLogCursor | null {
  if (!text) return null;
  const items = records(text);
  const first = items[0];
  return first ? { timestamp: first.timestamp, boundaryCount: boundaryCount(items, first.timestamp) } : null;
}

export function previousContainerLogPage(text: string, cursor: ContainerLogCursor): ContainerLogPage {
  const items = records(text);
  let overlap = 0;
  while (overlap < cursor.boundaryCount && items[items.length - 1 - overlap]?.timestamp === cursor.timestamp) overlap++;
  if (overlap !== cursor.boundaryCount) throw new Error('Log history changed or its boundary is unavailable; reconnect and try again');
  const eligible = items.slice(0, items.length - overlap);
  const page = eligible.slice(-containerLogPageSize);
  const first = page[0];
  if (!first) return { text: '', cursor: null, hasMore: false };
  const count = boundaryCount(page, first.timestamp);
  return {
    text: page.map((item) => item.text).join(''),
    cursor: { timestamp: first.timestamp, boundaryCount: count + (first.timestamp === cursor.timestamp ? cursor.boundaryCount : 0) },
    hasMore: eligible.length > containerLogPageSize
  };
}

export class ContainerLogHistory {
  private items: LogRecord[] = [];
  private start = 0;
  private size = 0;
  private pending = '';
  private dropped = false;

  constructor(private readonly cursor: ContainerLogCursor) {}

  private addLine(line: string) {
    const timestamp = timestampOf(line);
    if (timestamp) this.items.push({ timestamp, text: line });
    else {
      const previous = this.items.at(-1);
      if (!previous) throw new Error('Log output does not contain a usable timestamp');
      previous.text += line;
    }
    this.size += line.length * 2;
    while (this.items.length - this.start > containerLogPageSize + this.cursor.boundaryCount + 1 || this.size > containerLogHistoryLimit) {
      if (this.items.length - this.start <= 1) throw new Error('A log entry exceeds the 8 MiB history limit');
      const removed = this.items[this.start];
      delete this.items[this.start++];
      if (removed) this.size -= removed.text.length * 2;
      this.dropped = true;
    }
    if (this.start > 4096 && this.start * 2 > this.items.length) {
      this.items = this.items.slice(this.start);
      this.start = 0;
    }
  }

  append(chunk: string) {
    this.pending += chunk;
    let newline = this.pending.indexOf('\n');
    while (newline >= 0) {
      this.addLine(this.pending.slice(0, newline + 1));
      this.pending = this.pending.slice(newline + 1);
      newline = this.pending.indexOf('\n');
    }
    if (this.pending.length * 2 > containerLogHistoryLimit) throw new Error('A log entry exceeds the 8 MiB history limit');
  }

  finish(): ContainerLogPage {
    if (this.pending) this.addLine(this.pending);
    const retained = this.items.slice(this.start);
    if (this.dropped && retained.length <= this.cursor.boundaryCount) throw new Error('Log history boundary exceeds the 8 MiB limit');
    const page = previousContainerLogPage(retained.map((item) => item.text).join(''), this.cursor);
    return { ...page, hasMore: page.hasMore || this.dropped };
  }
}
