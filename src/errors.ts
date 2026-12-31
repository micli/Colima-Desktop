// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
export function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`Invalid ${label}`, { cause: error });
  }
}
