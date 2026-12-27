// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { BuildArgument } from './types';

export const buildArgumentLimit = 20;
export const buildArgumentNameLimit = 128;
export const buildArgumentValueLimit = 2048;

export function validBuildArguments(input: unknown): input is BuildArgument[] {
  if (!Array.isArray(input) || input.length > buildArgumentLimit) return false;
  const names = new Set<string>();
  const entries: unknown[] = input;
  for (const argument of entries) {
    if (!argument || typeof argument !== 'object' || !('name' in argument) || !('value' in argument) || typeof argument.name !== 'string' ||
        argument.name.length > buildArgumentNameLimit || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(argument.name) ||
        names.has(argument.name) || typeof argument.value !== 'string' ||
        argument.value.length > buildArgumentValueLimit || /[\0\r\n]/.test(argument.value)) return false;
    names.add(argument.name);
  }
  return true;
}
