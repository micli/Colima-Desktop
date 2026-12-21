// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { HubTag } from './types';

function timestamp(value: string | null): [number, number] {
  if (!value) return [-Infinity, 0];
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) return [-Infinity, 0];
  const fraction = value.match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/i)?.[1] ?? '';
  return [Math.floor(milliseconds / 1000), Number(fraction.padEnd(9, '0').slice(0, 9))];
}

function compareTags(a: HubTag, b: HubTag): number {
  if (a.name === 'latest' && b.name !== 'latest') return -1;
  if (b.name === 'latest' && a.name !== 'latest') return 1;
  const [secondsA, nanosA] = timestamp(a.lastUpdated);
  const [secondsB, nanosB] = timestamp(b.lastUpdated);
  if (secondsA !== secondsB) return secondsA > secondsB ? -1 : 1;
  if (nanosA !== nanosB) return nanosB - nanosA;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

export function mergeHubTags(previous: HubTag[], incoming: HubTag[]): HubTag[] {
  const tags = new Map(previous.map((tag) => [tag.name, tag]));
  for (const tag of incoming) {
    const existing = tags.get(tag.name);
    if (!existing || compareTags(tag, existing) < 0) tags.set(tag.name, tag);
  }
  return [...tags.values()].sort(compareTags);
}
