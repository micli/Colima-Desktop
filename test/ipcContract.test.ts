// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { ipcChannels } from '../src/ipcChannels';

function readTree(directory: string): string {
  return readdirSync(directory).map((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? readTree(path) : readFileSync(path, 'utf8');
  }).join('\n');
}

test('preload and the main process reference every shared IPC channel by name', () => {
  const preload = readFileSync('src/preload/index.ts', 'utf8');
  const main = readTree('src/main');
  const values = new Set<string>();
  for (const [key, value] of Object.entries(ipcChannels)) {
    assert.equal(values.has(value), false, `duplicate channel ${value}`);
    values.add(value);
    assert.match(preload, new RegExp(`\\bipcChannels\\.${key}\\b`), `${key} missing from preload`);
    assert.match(main, new RegExp(`\\bipcChannels\\.${key}\\b`), `${key} missing from main`);
  }
});
