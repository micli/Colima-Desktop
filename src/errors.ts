// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
export function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
