// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { eligibleContainers, filterContainers, groupContainers } from '../src/renderer/src/containerUtils';
import type { ContainerSummary } from '../src/types';

const containers: ContainerSummary[] = [
  { id: '111111111111', name: 'web', image: 'nginx', imageId: 'sha256:abc123', imageAliases: ['nginx:stable'], state: 'running', status: 'Up', namespace: 'team-a', project: 'site', startedAt: null, ports: [] },
  { id: '222222222222', name: 'db', image: 'postgres', imageId: '', imageAliases: [], state: 'exited', status: 'Exited', namespace: 'team-a', project: 'site', startedAt: null, ports: [] },
  { id: '333333333333', name: 'other', image: 'nginx', imageId: '', imageAliases: [], state: 'paused', status: 'Paused', namespace: 'team-b', project: 'site', startedAt: null, ports: [] },
  { id: '444444444444', name: 'local', image: null, imageId: '', imageAliases: [], state: 'running', status: 'Up', namespace: null, project: null, startedAt: null, ports: [] }
];

test('filters by namespace, running state and case-insensitive search together', () => {
  assert.deepEqual(filterContainers(containers, 'NGINX', '*', false).map((item) => item.name), ['web', 'other']);
  assert.deepEqual(filterContainers(containers, '', 'team-a', true).map((item) => item.name), ['web']);
  assert.deepEqual(filterContainers(containers, '', '#none', false).map((item) => item.name), ['local']);
  assert.deepEqual(filterContainers(containers, 'db', 'team-b', false), []);
  assert.deepEqual(filterContainers(containers, 'stable', '*', false).map((item) => item.name), ['web']);
  assert.deepEqual(filterContainers(containers, 'abc123', '*', false).map((item) => item.name), ['web']);
});

test('keeps Compose projects in different namespaces separate and selects eligible actions', () => {
  assert.deepEqual(groupContainers(containers).map((group) => group.containers.map((item) => item.name)),
    [['web', 'db'], ['other'], ['local']]);
  assert.deepEqual(eligibleContainers(containers, 'start').map((item) => item.name), ['db']);
  assert.deepEqual(eligibleContainers(containers, 'stop').map((item) => item.name), ['web', 'local']);
  assert.deepEqual(eligibleContainers(containers, 'unpause').map((item) => item.name), ['other']);
  assert.equal(eligibleContainers(containers, 'remove').length, 4);
});
