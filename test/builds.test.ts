// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import test from 'node:test';
import { createBuildService } from '../src/main/services/buildService';

test('lists build history with the selected builder and validates records', async () => {
  const calls: string[][] = [];
  const service = createBuildService(async (args) => {
    calls.push(args);
    if (args[1] === 'ls') {
      return [
        'NAME/NODE DRIVER/ENDPOINT STATUS BUILDKIT PLATFORMS',
        'sample-builder* docker-container running v0.20.0 linux/arm64',
        ' \\_ sample-builder0 \\_ unix:///tmp/docker.sock running v0.20.0 linux/arm64'
      ].join('\n');
    }
    return JSON.stringify([{
      ID: 'w6lgqa',
      Name: 'frontend',
      Status: 'Completed',
      CreatedAt: '2026-01-02T03:04:05Z',
      Duration: '4m 01s'
    }]);
  });

  assert.deepEqual(await service.list(), {
    builds: [{
      id: 'w6lgqa',
      name: 'frontend',
      status: 'Completed',
      createdAt: '2026-01-02T03:04:05Z',
      duration: '4m 01s',
      builder: 'sample-builder',
      author: 'N/A'
    }],
    builders: [{ name: 'sample-builder', driver: 'docker-container', selected: true }],
    selectedBuilder: 'sample-builder'
  });
  assert.ok(calls.some((args) => args.join(' ') === 'buildx history ls --format json'));
});

test('treats empty Buildx history output as an empty list', async () => {
  for (const output of ['', ' \n', '[]']) {
    const service = createBuildService(async (args) => args[1] === 'ls'
      ? 'NAME/NODE DRIVER/ENDPOINT STATUS\nselected* docker running'
      : output);
    assert.deepEqual(await service.list(), {
      builds: [],
      builders: [{ name: 'selected', driver: 'docker', selected: true }],
      selectedBuilder: 'selected'
    });
  }
});

test('lists builders even when build history is unavailable', async () => {
  const calls: string[][] = [];
  const service = createBuildService(async (args) => {
    calls.push(args);
    if (args.join(' ') !== 'buildx ls') throw new Error('history unavailable');
    return 'NAME/NODE DRIVER/ENDPOINT STATUS\nselected* docker running\nother docker-container running';
  });
  assert.deepEqual(await service.listBuilders(), [
    { name: 'selected', driver: 'docker', selected: true },
    { name: 'other', driver: 'docker-container', selected: false }
  ]);
  assert.deepEqual(calls, [['buildx', 'ls']]);
});

test('reads actual Buildx JSON-line history records', async () => {
  const records = [
    JSON.stringify({
      ref: 'colima/colima/first123', name: '', status: 'Completed',
      created_at: '2026-12-20T11:46:25.761Z', completed_at: '2026-12-20T11:46:25.822Z',
      total_steps: 3, completed_steps: 3, cached_steps: 0
    }),
    JSON.stringify({
      ref: 'colima/colima/second123', name: 'frontend', status: 'Running',
      created_at: '2026-12-20T11:46:25.000Z'
    })
  ];
  const service = createBuildService(async (args) => args[1] === 'ls'
    ? 'NAME/NODE DRIVER/ENDPOINT STATUS\ncolima* docker running'
    : records.join('\n'));

  const expected = [
    { id: 'first123', name: '—', status: 'Completed', createdAt: '2026-12-20T11:46:25.761Z', duration: '61ms', builder: 'colima', author: 'N/A' },
    { id: 'second123', name: 'frontend', status: 'Running', createdAt: '2026-12-20T11:46:25.000Z', duration: '—', builder: 'colima', author: 'N/A' }
  ];
  assert.deepEqual((await service.list()).builds, expected);
  records.pop();
  assert.deepEqual((await service.list()).builds, [expected[0]]);
});

test('removes selected build IDs and imports only absolute dockerbuild archive paths', async () => {
  const calls: string[][] = [];
  const service = createBuildService(async (args) => {
    calls.push(args);
    return '';
  });

  await service.remove(['w6lgqa', 'build-02']);
  await service.import('/tmp/build.dockerbuild');
  await service.use('sample-builder');
  assert.deepEqual(calls, [
    ['buildx', 'history', 'rm', 'w6lgqa', 'build-02'],
    ['buildx', 'history', 'import', '--file', '/tmp/build.dockerbuild'],
    ['buildx', 'use', 'sample-builder']
  ]);
  await assert.rejects(service.remove(['--all']), /Invalid build ID/);
  await assert.rejects(service.import('build.dockerbuild'), /Invalid build archive path/);
  await assert.rejects(service.import('/tmp/build.tar'), /Invalid build archive path/);
  await assert.rejects(service.use('bad;name'), /Invalid builder name/);
  assert.equal(calls.length, 3);
});

test('rejects malformed Buildx history and builder responses', async () => {
  const invalidHistory = createBuildService(async (args) => args[1] === 'ls'
    ? 'NAME/NODE DRIVER/ENDPOINT STATUS\nselected* docker running'
    : JSON.stringify([{ ID: '../invalid', Name: 'bad', Status: 'Completed', CreatedAt: 'today', Duration: '1s' }]));
  await assert.rejects(invalidHistory.list(), /Invalid build ID/);

  for (const output of ['null', '{"unexpected":true}', '{"ref":"colima/colima/id"}', '{"ref":']) {
    const invalid = createBuildService(async (args) => args[1] === 'ls'
      ? 'NAME/NODE DRIVER/ENDPOINT STATUS\nselected* docker running'
      : output);
    await assert.rejects(invalid.list(), /Invalid build history/);
  }

  const noSelectedBuilder = createBuildService(async (args) => args[1] === 'ls'
    ? 'NAME/NODE DRIVER/ENDPOINT STATUS\nbuilder docker running'
    : '[]');
  await assert.rejects(noSelectedBuilder.list(), /Unable to determine the selected Docker builder/);
});
