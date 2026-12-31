// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseJson } from '../../errors';

interface DesktopPreferences {
  stopOnQuit: boolean;
  buildBuilders?: Record<string, string>;
}

export function createDesktopPreferences(directory: string) {
  const file = path.join(directory, 'desktop-preferences.json');

  function read(): DesktopPreferences {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return { stopOnQuit: false };
      throw error;
    }
    const data: unknown = parseJson(text, 'desktop preferences');
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        !('stopOnQuit' in data) || typeof data.stopOnQuit !== 'boolean') {
      throw new Error('Invalid desktop preferences');
    }
    if (!('buildBuilders' in data)) return { stopOnQuit: data.stopOnQuit };
    if (!data.buildBuilders || typeof data.buildBuilders !== 'object' || Array.isArray(data.buildBuilders)) {
      throw new Error('Invalid desktop build preferences');
    }
    const buildBuilders = Object.fromEntries(Object.entries(data.buildBuilders).map(([profile, builder]) => {
      if (typeof builder !== 'string' || !builder) throw new Error('Invalid desktop build preferences');
      return [profile, builder];
    }));
    return { stopOnQuit: data.stopOnQuit, buildBuilders };
  }

  function write(value: DesktopPreferences): void {
    fs.mkdirSync(directory, { recursive: true });
    const temporary = path.join(directory, `.desktop-preferences.${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally {
      try {
        fs.unlinkSync(temporary);
      } catch (error) {
        if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) throw error;
      }
    }
  }

  return {
    getStopOnQuit: () => read().stopOnQuit,
    setStopOnQuit(value: unknown): boolean {
      if (typeof value !== 'boolean') throw new Error('Invalid stop-on-quit setting');
      write({ ...read(), stopOnQuit: value });
      return value;
    },
    getBuildBuilder(profile: string): string | null {
      const { buildBuilders } = read();
      return buildBuilders && Object.hasOwn(buildBuilders, profile) ? buildBuilders[profile] ?? null : null;
    },
    setBuildBuilder(profile: string, name: string | null): void {
      const preferences = read();
      const buildBuilders = { ...preferences.buildBuilders, ...(name === null ? {} : { [profile]: name }) };
      if (name === null) delete buildBuilders[profile];
      write({ ...preferences, buildBuilders });
    }
  };
}
