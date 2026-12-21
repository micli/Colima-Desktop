// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
export function usableProfileName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 255 &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value) &&
    value !== 'colima' && !value.startsWith('colima-');
}

export function validProfileName(value: unknown): value is string {
  return usableProfileName(value) && value.length <= 52 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value);
}
