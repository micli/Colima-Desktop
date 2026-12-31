// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import type { IpcMainInvokeEvent } from 'electron';
import { requireAppSender } from '../src/main/ipc/sender';
import { respond } from '../src/main/ipc/result';
import { ColimaError } from '../src/main/services/colimaService';

test('IPC results keep expected failures localized and do not replace unexpected errors with a key', async () => {
  assert.deepEqual(await respond(async () => 'ready'), { value: 'ready' });
  assert.deepEqual(await respond(async () => {
    throw new ColimaError('errorBusy', { detail: 'held' });
  }), { error: { key: 'errorBusy', parameters: { detail: 'held' } } });
  const unexpected = await respond(async () => { throw new Error('token secret'); });
  assert.equal(unexpected.error?.key, 'errorUnexpected');
  assert.equal(unexpected.error?.parameters.detail, 'token secret');
});

test('sensitive IPC rejects a subframe or a renderer that navigated away', () => {
  const rendererUrl = 'file:///app/index.html';
  const frame = { url: rendererUrl };
  const event = { senderFrame: frame, sender: { id: 4, mainFrame: frame } } as unknown as IpcMainInvokeEvent;
  assert.equal(requireAppSender(event, rendererUrl, 'Invalid build IPC sender'), 4);

  const subframe = { url: rendererUrl };
  const nested = { senderFrame: subframe, sender: { id: 4, mainFrame: frame } } as unknown as IpcMainInvokeEvent;
  assert.throws(() => requireAppSender(nested, rendererUrl, 'Invalid Docker Hub IPC sender'), /Invalid Docker Hub IPC sender/);

  const navigated = { url: 'https://example.invalid/' };
  const moved = { senderFrame: navigated, sender: { id: 4, mainFrame: navigated } } as unknown as IpcMainInvokeEvent;
  assert.throws(() => requireAppSender(moved, rendererUrl, 'Invalid terminal IPC sender'), /Invalid terminal IPC sender/);
});
