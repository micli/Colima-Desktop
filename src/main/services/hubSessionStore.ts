// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Persists the Hub personal access token outside process memory. The ciphertext
// comes from the operating system credential store. If that store is unavailable,
// nothing is written. The short-lived device and access tokens are not saved.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validHubRepository } from '../../containerCreation';

export interface SavedHubSession {
  username: string;
  secret: string;
}

export interface HubSessionCipher {
  available(): boolean;
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}

const maxFileSize = 65_536;

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validSecret(value: string): boolean {
  return value.length > 0 && value.length <= 4096 && !/[\r\n]/.test(value);
}

function parseSession(value: string): SavedHubSession | null {
  let data: unknown;
  try {
    data = JSON.parse(value);
  } catch {
    return null;
  }
  if (!isRecord(data) || typeof data.username !== 'string' || typeof data.secret !== 'string' ||
      !validHubRepository(data.username) || data.username.includes('/') || !validSecret(data.secret)) return null;
  return { username: data.username, secret: data.secret };
}

function detail(error: unknown, secret = ''): string {
  const text = error instanceof Error && error.message ? error.message : 'unknown error';
  return secret.length >= 8 ? text.replaceAll(secret, '[redacted]') : text;
}

export function rejectedHubCredentials(error: unknown): boolean {
  return error instanceof Error && (error.message === 'Invalid Docker ID or personal access token' ||
    /^Docker Hub authentication failed: HTTP (401|403)$/.test(error.message));
}

export function createHubSessionStore(options: { file: string; cipher: HubSessionCipher }) {
  const { file, cipher } = options;

  function clear(): void {
    try {
      fs.rmSync(file, { force: true });
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }
  }

  function write(encrypted: Buffer): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, encrypted, { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally {
      try {
        fs.rmSync(temporary, { force: true });
      } catch (error) {
        if (!isEnoent(error)) throw error;
      }
    }
  }

  return {
    save(username: string, secret: string): void {
      if (!validHubRepository(username) || username.includes('/') || !validSecret(secret)) throw new Error('Invalid Docker Hub session');
      if (!cipher.available()) return;
      const encrypted = cipher.encrypt(JSON.stringify({ username, secret }));
      if (encrypted.byteLength === 0 || encrypted.byteLength > maxFileSize) throw new Error('Docker Hub session could not be saved');
      write(encrypted);
    },

    load(): SavedHubSession | null {
      if (!cipher.available()) return null;
      let encrypted: Buffer;
      try {
        encrypted = fs.readFileSync(file);
      } catch (error) {
        if (isEnoent(error)) return null;
        throw error;
      }
      if (encrypted.byteLength === 0 || encrypted.byteLength > maxFileSize) {
        clear();
        return null;
      }
      try {
        const session = parseSession(cipher.decrypt(encrypted));
        if (!session) clear();
        return session;
      } catch (error) {
        console.error('Unable to read Docker Hub session:', detail(error));
        clear();
        return null;
      }
    },

    clear
  };
}

export async function restoreHubSession(
  sessions: { load(): SavedHubSession | null; clear(): void },
  login: (username: string, secret: string) => Promise<string>
): Promise<void> {
  let saved: SavedHubSession | null;
  try {
    saved = sessions.load();
  } catch (error) {
    console.error('Unable to read Docker Hub session:', detail(error));
    try {
      sessions.clear();
    } catch (clearError) {
      console.error('Unable to forget Docker Hub session:', detail(clearError));
    }
    return;
  }
  if (!saved) return;
  try {
    await login(saved.username, saved.secret);
  } catch (error) {
    if (rejectedHubCredentials(error)) {
      try {
        sessions.clear();
      } catch (clearError) {
        console.error('Unable to forget Docker Hub session:', detail(clearError, saved.secret));
      }
    } else console.error('Unable to restore Docker Hub session:', detail(error, saved.secret));
  }
}
