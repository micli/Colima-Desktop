// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function createDesktopPreferences(directory: string) {
  const file = path.join(directory, 'desktop-preferences.json');

  function getStopOnQuit(): boolean {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return false;
      throw error;
    }
    const data: unknown = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        !('stopOnQuit' in data) || typeof data.stopOnQuit !== 'boolean') {
      throw new Error('Invalid desktop preferences');
    }
    return data.stopOnQuit;
  }

  function setStopOnQuit(value: unknown): boolean {
    if (typeof value !== 'boolean') throw new Error('Invalid stop-on-quit setting');
    fs.mkdirSync(directory, { recursive: true });
    const temporary = path.join(directory, `.desktop-preferences.${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, JSON.stringify({ stopOnQuit: value }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally {
      try {
        fs.unlinkSync(temporary);
      } catch (error) {
        if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) throw error;
      }
    }
    return value;
  }

  return { getStopOnQuit, setStopOnQuit };
}
