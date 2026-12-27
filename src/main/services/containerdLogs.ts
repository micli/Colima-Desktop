// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { nerdctlGuestArgs } from '../../colimaProfiles';
import { containerLogHistoryLimit } from '../../containerLogs';
import { ColimaError } from './colimaService';
import type { createColima } from './colimaService';
import type { ContainerLogSource } from './containerLogService';
import { containerdContainerId } from './containerdService';

type Guest = Pick<ReturnType<typeof createColima>, 'ssh' | 'sshCommand'>;

function normalizedTimestamp(line: string): string {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d{1,9})?(Z|[+-]\d\d:\d\d)(?= )/.exec(line);
  if (!match || match[3] === 'Z') return line;
  const time = new Date(`${match[1]}${match[3]}`).toISOString().slice(0, 19);
  return `${time}${match[2] ?? ''}Z${line.slice(match[0].length)}`;
}

function timeKey(timestamp: string): string {
  return `${timestamp.slice(0, 19)}.${timestamp.slice(19, -1).replace(/^\./, '').padEnd(9, '0')}`;
}

export function containerdLogSource(guest: Guest, profile: string, target: unknown): ContainerLogSource {
  const container = containerdContainerId(target);
  return async ({ follow, tail, until }, signal) => {
    const unit = `colima-desktop-logs-${randomUUID()}.service`;
    // Nerdctl truncates --until to whole seconds. Request through the cursor's second and filter locally.
    const nextSecond = until ? new Date(Date.parse(`${until.slice(0, 19)}Z`) + 1000).toISOString() : undefined;
    const args = nerdctlGuestArgs(['logs', '--timestamps', `--tail=${tail}`, ...(follow ? ['--follow'] : []),
      ...(nextSecond ? [`--until=${nextSecond}`] : []), '--', container]);
    const command = await guest.sshCommand(profile, ['sudo', 'systemd-run', `--unit=${unit}`, '--quiet', '--wait', '--pipe',
      '--collect', '--property=TimeoutStopSec=3s', ...(follow ? [] : ['--property=RuntimeMaxSec=30s']),
      '--', 'sh', '-c', 'exec nerdctl "$@" 2>&1', 'sh', ...args]);
    signal.throwIfAborted();
    const child = spawn(command.file, command.args, { env: command.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let exited = false;
    let diagnostic = '';
    let startError: Error | undefined;
    child.on('error', (error) => { startError = error; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { diagnostic = (diagnostic + chunk).slice(-8192); });
    const stopped = new Promise<number | null>((resolve) => child.once('close', (code) => {
      exited = true;
      resolve(code);
    }));
    let closing = false;
    function close() {
      if (closing || exited) return;
      closing = true;
      child.stdout.destroy();
      void (async () => {
        for (let attempt = 0; !exited; attempt++) {
          try {
            await guest.ssh(profile, ['sudo', 'systemctl', 'stop', unit]);
            return;
          } catch (error) {
            if (exited) return;
            if (attempt === 9 || !(error instanceof ColimaError) || !/not loaded|not found/i.test(String(error.parameters.detail))) {
              throw error;
            }
            await delay(250);
          }
        }
      })().catch((error: unknown) => {
        console.error('Unable to close containerd log stream:', error);
        child.stderr.destroy();
        child.kill();
      });
    }
    signal.addEventListener('abort', close, { once: true });

    return (async function* () {
      let pending = '';
      let rawTail = '';
      const boundary = until ? timeKey(until) : undefined;
      let currentType: 'earlier' | 'boundary' | 'skip' = 'skip';
      const boundaryLines: string[] = [];
      let boundarySize = 0;
      function select(raw: string) {
        rawTail = (rawTail + raw).slice(-8192);
        const line = normalizedTimestamp(raw);
        const timestamp = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z) /.exec(line)?.[1];
        if (timestamp) {
          const key = timeKey(timestamp);
          currentType = !boundary || key < boundary ? 'earlier' : key === boundary ? 'boundary' : 'skip';
        }
        if (currentType === 'earlier') return line;
        if (currentType === 'boundary') {
          boundarySize += line.length * 2;
          if (boundarySize > containerLogHistoryLimit) throw new Error('Log history boundary exceeds the 8 MiB limit');
          boundaryLines.push(line);
        }
        return undefined;
      }
      try {
        child.stdout.setEncoding('utf8');
        for await (const chunk of child.stdout) {
          pending += chunk;
          let newline: number;
          while ((newline = pending.indexOf('\n')) !== -1) {
            const line = pending.slice(0, newline + 1);
            pending = pending.slice(newline + 1);
            const selected = select(line);
            if (selected !== undefined) yield selected;
          }
          if (pending.length * 2 > containerLogHistoryLimit) throw new Error('A log entry exceeds the 8 MiB limit');
        }
        if (await stopped !== 0 || startError) throw startError ?? new Error((diagnostic || rawTail || pending).trim() || 'Containerd log command failed');
        if (pending) {
          const selected = select(pending);
          if (selected !== undefined) yield selected;
        }
        yield* boundaryLines;
      } finally {
        signal.removeEventListener('abort', close);
        close();
      }
    })();
  };
}
