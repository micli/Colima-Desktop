// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import type { ImageSummary } from '../../types';

export type ImageFilter = 'all' | 'used' | 'unused';

export function imageKey(image: ImageSummary): string {
  return JSON.stringify([image.id, image.reference]);
}

export function imageName(reference: string | null): { name: string | null; tag: string | null } {
  if (reference === null) return { name: null, tag: null };
  const separator = reference.lastIndexOf(':');
  return separator > reference.lastIndexOf('/')
    ? { name: reference.slice(0, separator), tag: reference.slice(separator + 1) }
    : { name: reference, tag: null };
}

export function filterImages(images: ImageSummary[], query: string, filter: ImageFilter): ImageSummary[] {
  const search = query.trim().toLocaleLowerCase();
  return images.filter((image) =>
    (filter === 'all' || image.inUse === (filter === 'used')) &&
    [image.id, image.reference].some((value) => value?.toLocaleLowerCase().includes(search))
  );
}

export function imageTotals(images: ImageSummary[]): { count: number; total: number; used: number } {
  const unique = new Map(images.map((image) => [image.id, image]));
  return {
    count: unique.size,
    total: [...unique.values()].reduce((sum, image) => sum + image.size, 0),
    used: [...unique.values()].reduce((sum, image) => sum + (image.inUse ? image.size : 0), 0)
  };
}
