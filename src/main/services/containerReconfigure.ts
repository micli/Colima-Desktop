// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { randomUUID } from 'node:crypto';
import { errorDetail } from '../../errors';
import type { ContainerConfiguration } from '../../types';

export async function restartWithConfiguration(id: string, current: ContainerConfiguration, next: ContainerConfiguration, operations: {
  stop(): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  create(): Promise<string>;
  start(id: string): Promise<void>;
  remove(id: string): Promise<void>;
}): Promise<void> {
  const temporaryName = `cd-reconfigure-${randomUUID().slice(0, 8)}`;
  let stopped = false;
  let renamed = false;
  let created: string | undefined;
  let started = false;
  try {
    if (current.start) {
      stopped = true;
      await operations.stop();
    }
    renamed = true;
    await operations.rename(id, temporaryName);
    created = await operations.create();
    if (next.start) {
      await operations.start(created);
      started = true;
    }
    await operations.remove(id);
  } catch (error) {
    const recovery: string[] = [];
    if (created && !started) {
      try { await operations.remove(created); } catch (reason) { recovery.push(errorDetail(reason)); }
    }
    if (renamed && !started) {
      try { await operations.rename(id, current.name); } catch (reason) { recovery.push(errorDetail(reason)); }
    }
    if (stopped && !started) {
      try { await operations.start(id); } catch (reason) { recovery.push(errorDetail(reason)); }
    }
    throw new Error(`${errorDetail(error)}${recovery.length ? `. Recovery errors: ${recovery.join('; ')}` : ''}`);
  }
}
