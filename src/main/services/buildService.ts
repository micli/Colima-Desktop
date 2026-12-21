// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { BuildBuilder, BuildHistorySnapshot, BuildRecord } from '../../types';
import { commandEnvironment } from './colimaService';

const executeFile = promisify(execFile);

type CommandRunner = (args: string[]) => Promise<string>;

function buildId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value)) {
    throw new Error('Invalid build ID');
  }
  return value;
}

function builderName(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value)) {
    throw new Error('Invalid builder name');
  }
  return value;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid build history response');
  }
  return value as Record<string, unknown>;
}

function buildersFromOutput(output: string): BuildBuilder[] {
  const builders: BuildBuilder[] = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('\\_') || trimmed.startsWith('NAME/')) continue;
    const fields = trimmed.split(/\s+/);
    const rawName = fields[0];
    if (!rawName) continue;
    const selected = rawName.endsWith('*') || fields[1] === '*';
    const name = builderName(rawName.replace(/\*$/, ''));
    const driverIndex = fields[1] === '*' ? 2 : 1;
    const driver = fields[driverIndex];
    if (typeof driver !== 'string' || !driver) throw new Error('Invalid builder list response');
    builders.push({ name, driver, selected });
  }
  if (!builders.length || builders.filter((builder) => builder.selected).length !== 1) {
    throw new Error('Unable to determine the selected Docker builder');
  }
  return builders;
}

function buildsFromOutput(output: string, builder: string): BuildRecord[] {
  const text = output.trim();
  if (!text) return [];

  let records: unknown[];
  try {
    const parsed: unknown = JSON.parse(text);
    records = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    try {
      records = text.split(/\r?\n/).filter((line) => line.trim()).map((line): unknown => JSON.parse(line));
    } catch {
      throw new Error('Invalid build history JSON');
    }
  }
  return records.map((item) => {
    const record = object(item);
    if ('ref' in record) {
      if (typeof record.ref !== 'string' || typeof record.name !== 'string' ||
          typeof record.status !== 'string' || typeof record.created_at !== 'string' ||
          ('completed_at' in record && typeof record.completed_at !== 'string')) {
        throw new Error('Invalid build history record');
      }
      const parts = record.ref.split('/');
      if (parts.length !== 3) throw new Error('Invalid build ID');
      const id = buildId(parts[2]);
      const created = Date.parse(record.created_at);
      const completed = typeof record.completed_at === 'string' ? Date.parse(record.completed_at) : null;
      if (!Number.isFinite(created) || (completed !== null && (!Number.isFinite(completed) || completed < created))) {
        throw new Error('Invalid build history record');
      }
      const seconds = completed === null ? null : (completed - created) / 1000;
      const duration = seconds === null ? '—' : seconds < 1 ? `${Math.round(seconds * 1000)}ms` :
        seconds < 60 ? `${seconds.toFixed(1)}s` : `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60).toString().padStart(2, '0')}s`;
      return {
        id,
        name: record.name || '—',
        status: record.status,
        createdAt: record.created_at,
        duration,
        builder,
        author: 'N/A'
      };
    }
    if (typeof record.Name !== 'string' || typeof record.Status !== 'string' ||
        typeof record.CreatedAt !== 'string' || typeof record.Duration !== 'string') {
      throw new Error('Invalid build history record');
    }
    return {
      id: buildId(record.ID),
      name: record.Name,
      status: record.Status,
      createdAt: record.CreatedAt,
      duration: record.Duration,
      builder,
      author: 'N/A'
    };
  });
}

export function createBuildService(
  runner: CommandRunner = async (args) => {
    const { stdout } = await executeFile('docker', args, {
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 4 * 1024 * 1024,
      env: commandEnvironment()
    });
    return stdout;
  }
) {
  return {
    async listBuilders(): Promise<BuildBuilder[]> {
      return buildersFromOutput(await runner(['buildx', 'ls']));
    },

    async list(): Promise<BuildHistorySnapshot> {
      const [builderOutput, historyOutput] = await Promise.all([
        runner(['buildx', 'ls']),
        runner(['buildx', 'history', 'ls', '--format', 'json'])
      ]);
      const builders = buildersFromOutput(builderOutput);
      const selectedBuilder = builders.find((builder) => builder.selected);
      if (!selectedBuilder) throw new Error('Unable to determine the selected Docker builder');
      return {
        builds: buildsFromOutput(historyOutput, selectedBuilder.name),
        builders,
        selectedBuilder: selectedBuilder.name
      };
    },

    async remove(ids: unknown): Promise<void> {
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100) throw new Error('Invalid build selection');
      const validated = ids.map(buildId);
      await runner(['buildx', 'history', 'rm', ...validated]);
    },

    async import(filePath: unknown): Promise<void> {
      if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || path.extname(filePath).toLowerCase() !== '.dockerbuild') {
        throw new Error('Invalid build archive path');
      }
      await runner(['buildx', 'history', 'import', '--file', filePath]);
    },

    async use(name: unknown): Promise<void> {
      await runner(['buildx', 'use', builderName(name)]);
    }
  };
}
