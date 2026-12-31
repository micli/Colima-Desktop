// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { terminalSessionLimit } from '../src/types';
import { createTerminalService } from '../src/main/services/terminalService';

test('terminal requests are rejected before a PTY is opened', () => {
  const sockets: string[] = [];
  const terminals = createTerminalService(() => { sockets.push('read'); return '/tmp/missing.sock'; });
  assert.throws(() => terminals.start(1, 0, { kind: 'local' }, { cols: 80, rows: 24 }, () => undefined), /session ID/);
  assert.throws(() => terminals.start(1, 1, { kind: 'local' }, { cols: 0, rows: 24 }, () => undefined), /dimensions/);
  assert.equal(sockets.length, 0);
  assert.throws(() => terminals.start(1, 1, { kind: 'container', containerId: '../escape' }, { cols: 80, rows: 24 }, () => undefined), /container ID/);
  assert.throws(() => terminals.start(1, 1, { kind: 'remote' }, { cols: 80, rows: 24 }, () => undefined), /terminal target/);
  assert.throws(() => terminals.write(1, 1, 'x'.repeat(64 * 1024 + 1)), /terminal input/);
  assert.doesNotThrow(() => terminals.write(1, 1, 'ls\n'));
  assert.doesNotThrow(() => terminals.resize(1, 1, { cols: 80, rows: 24 }));
  assert.doesNotThrow(() => terminals.resume(1, 1));
  assert.doesNotThrow(() => terminals.close(1, 1));
  assert.equal(sockets.length, 2);
  assert.equal(terminalSessionLimit, 12);
});

test('an open local terminal keeps its shell and closes with the window', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-terminal-'));
  const shell = path.join(directory, 'shell.sh');
  fs.writeFileSync(shell, '#!/bin/sh\nprintf ready\\n\nexec /bin/sh\n');
  fs.chmodSync(shell, 0o755);
  const previous = process.env.SHELL;
  process.env.SHELL = shell;
  t.after(() => {
    if (previous === undefined) delete process.env.SHELL;
    else process.env.SHELL = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const events: string[] = [];
  const terminals = createTerminalService(() => '/tmp/unused.sock');
  terminals.start(7, 1, { kind: 'local' }, { cols: 80, rows: 24 }, (event) => {
    if (event.type === 'output') events.push(event.data);
  });
  const output = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('terminal produced no output')), 5_000);
    const poll = () => {
      const text = events.join('');
      if (text.includes('ready')) {
        clearTimeout(timer);
        resolve(text);
      } else setTimeout(poll, 20);
    };
    poll();
  });
  assert.match(output, /ready/);
  terminals.write(7, 1, 'printf closed\\n\n');
  terminals.closeOwner(7);
  assert.doesNotThrow(() => terminals.close(7, 1));
});
