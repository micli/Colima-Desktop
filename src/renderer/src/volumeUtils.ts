// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { VolumeSummary } from '../../types';

export type VolumeFilter = 'all' | 'used' | 'unused';

export function filterVolumes(volumes: VolumeSummary[], query: string, filter: VolumeFilter, ascending: boolean): VolumeSummary[] {
  const search = query.trim().toLocaleLowerCase();
  return volumes.filter((volume) =>
    (filter === 'all' || volume.inUse === (filter === 'used')) &&
    [volume.name, volume.driver].some((value) => value.toLocaleLowerCase().includes(search))
  ).sort((left, right) => (ascending ? 1 : -1) * left.name.localeCompare(right.name));
}
