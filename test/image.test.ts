// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { filterImages, imageKey, imageName, imageTotals } from '../src/renderer/src/imageUtils';
import type { ImageSummary } from '../src/types';

const images: ImageSummary[] = [
  { id: 'sha256:one', reference: 'localhost:5000/team/app:latest', created: 1, size: 100, inUse: true },
  { id: 'sha256:one', reference: 'localhost:5000/team/app:v1', created: 1, size: 100, inUse: true },
  { id: 'sha256:two', reference: null, created: 2, size: 50, inUse: false }
];

test('filters image tags by query and container usage', () => {
  assert.deepEqual(filterImages(images, 'APP', 'used').map((image) => image.reference), [
    'localhost:5000/team/app:latest', 'localhost:5000/team/app:v1'
  ]);
  assert.deepEqual(filterImages(images, 'TWO', 'unused').map((image) => image.id), ['sha256:two']);
  assert.deepEqual(filterImages(images, 'app', 'unused'), []);
});

test('searches tags case-insensitively across large image lists', () => {
  const manyImages: ImageSummary[] = Array.from({ length: 200 }, (_, index) => ({
    id: `sha256:${index}`,
    reference: `localhost:5000/team/app-${index}:${index === 173 ? 'release-V7' : 'stable'}`,
    created: 1,
    size: 100,
    inUse: index % 2 === 1
  }));
  assert.deepEqual(filterImages(manyImages, '  RELEASE-v7  ', 'all'), [manyImages[173]]);
  assert.deepEqual(filterImages(manyImages, 'release-v7', 'used'), [manyImages[173]]);
  assert.deepEqual(filterImages(manyImages, 'release-v7', 'unused'), []);
  assert.equal(filterImages(manyImages, 'missing-tag', 'all').length, 0);
});

test('distinguishes registry ports from tags and counts each image ID once', () => {
  assert.deepEqual(imageName('localhost:5000/team/app:v1'), { name: 'localhost:5000/team/app', tag: 'v1' });
  assert.deepEqual(imageName('localhost:5000/team/app'), { name: 'localhost:5000/team/app', tag: null });
  assert.deepEqual(imageName(null), { name: null, tag: null });
  assert.notEqual(imageKey(images[0]!), imageKey(images[1]!));
  assert.deepEqual(imageTotals(images), { count: 2, total: 150, used: 100 });
});
