// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot

/** A loading placeholder replaces the list only before the first payload arrives. */
export function showLoadingPlaceholder(hasData: boolean, loading: boolean): boolean {
  return loading && !hasData;
}

/**
 * A successful refresh replaces the list, including with an empty one.
 * A failed refresh keeps the last payload so the page does not reload into an error state.
 */
export function applyRefreshResult<T>(current: T | null, next: T | null, failed: boolean): T | null {
  return failed ? current : next;
}
