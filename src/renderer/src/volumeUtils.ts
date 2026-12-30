// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { VolumeSummary } from '../../types';

export type VolumeFilter = 'all' | 'used' | 'unused';
export type VolumeSort = 'name' | 'size';

function searchable(volume: VolumeSummary): string[] {
  return [
    volume.name,
    volume.driver ?? '',
    ...Object.entries(volume.labels).flatMap(([key, value]) => [key, value]),
    ...volume.containers.flatMap((container) => [container.containerName, container.destination, container.state])
  ];
}

export function filterVolumes(
  volumes: VolumeSummary[],
  query: string,
  filter: VolumeFilter,
  sort: VolumeSort,
  ascending: boolean,
  sizes: Record<string, number | null> | null
): VolumeSummary[] {
  const search = query.trim().toLocaleLowerCase();
  const direction = ascending ? 1 : -1;
  return volumes.filter((volume) =>
    (filter === 'all' || volume.inUse === (filter === 'used')) &&
    (!search || searchable(volume).some((value) => value.toLocaleLowerCase().includes(search)))
  ).sort((left, right) => {
    if (sort === 'size') {
      const leftSize = sizes && Object.hasOwn(sizes, left.name) ? sizes[left.name] : null;
      const rightSize = sizes && Object.hasOwn(sizes, right.name) ? sizes[right.name] : null;
      if (leftSize == null || rightSize == null) {
        if (leftSize == null && rightSize == null) return direction * left.name.localeCompare(right.name);
        return leftSize == null ? 1 : -1;
      }
      if (leftSize !== rightSize) return direction * (leftSize - rightSize);
    }
    return direction * left.name.localeCompare(right.name);
  });
}

export function volumeBytes(volumes: VolumeSummary[], sizes: Record<string, number | null> | null): { known: number; unknown: number } {
  return volumes.reduce((total, volume) => {
    const size = sizes && Object.hasOwn(sizes, volume.name) ? sizes[volume.name] : null;
    if (size == null) total.unknown += 1;
    else total.known += size;
    return total;
  }, { known: 0, unknown: 0 });
}
