// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BuildTargetError, createBuildService, streamBuild } from '../src/main/services/buildService';

const noImages = async () => [];
const testSocket = os.tmpdir();

function localCommands(socket: string, history: (args: string[]) => Promise<string>, name = 'colima') {
  return async (args: string[]): Promise<string> => {
    const discovery = args[2] === 'context' || (args[2] === 'buildx' && args[3] === 'ls');
    assert.deepEqual(args.slice(0, 2), discovery || name === 'default' ? ['--host', `unix://${socket}`] : ['--context', name]);
    if (args[2] === 'context') return JSON.stringify({ Name: name, DockerEndpoint: `unix://${socket}` });
    if (args[2] === 'buildx' && args[3] === 'ls') return JSON.stringify({ Name: name, Driver: 'docker' });
    return history(args.slice(2));
  };
}

test('build streams reject a missing command, a failed output callback, and cancellation', { timeout: 8_000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colima-build-stream-'));
  try {
    await assert.rejects(streamBuild(['version'], directory, AbortSignal.timeout(3_000), () => {}, {
      file: path.join(directory, 'missing-docker'), env: process.env
    }), /ENOENT|spawn/);
    await assert.rejects(streamBuild(['-c', 'printf hello; sleep 0.2'], directory, AbortSignal.timeout(3_000), () => {
      throw new Error('renderer gone');
    }, { file: '/bin/sh', env: process.env }), /renderer gone/);
    const controller = new AbortController();
    const pending = streamBuild(['-c', 'sleep 30'], directory, controller.signal, () => {}, {
      file: '/bin/sh', env: process.env
    });
    controller.abort();
    await assert.rejects(pending);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('lists build history with the selected builder and validates records', async () => {
  const calls: string[][] = [];
  const service = createBuildService(localCommands(testSocket, async (args) => {
    calls.push(args);
    return JSON.stringify([{
      ID: 'w6lgqa',
      Name: 'frontend',
      Status: 'Completed',
      CreatedAt: '2026-01-02T03:04:05Z',
      Duration: '4m 01s'
    }]);
  }, 'sample-builder'));

  assert.deepEqual(await service.list(testSocket, null, noImages), {
    builds: [{
      id: 'w6lgqa',
      name: 'frontend',
      imageReferences: [],
      status: 'Completed',
      createdAt: '2026-01-02T03:04:05Z',
      duration: '4m 01s',
      builder: 'sample-builder',
      author: 'N/A'
    }],
    builders: [{ name: 'sample-builder', driver: 'docker', selected: true }],
    selectedBuilder: 'sample-builder',
    preferredBuilder: null
  });
  assert.deepEqual(calls[0], ['buildx', 'history', 'ls', '--format', 'json', '--builder', 'sample-builder']);
});

test('treats empty Buildx history output as an empty list for the explicit socket default', async () => {
  for (const output of ['', ' \n', '[]']) {
    const service = createBuildService(localCommands(testSocket, async () => output, 'default'));
    assert.deepEqual(await service.list(testSocket, null, noImages), {
      builds: [],
      builders: [{ name: 'default', driver: 'docker', selected: true }],
      selectedBuilder: 'default',
      preferredBuilder: null
    });
  }
});

test('lists builders even when build history is unavailable', async () => {
  const service = createBuildService(localCommands(testSocket, async () => { throw new Error('history unavailable'); }));
  assert.deepEqual(await service.listBuilders(testSocket, null), {
    builders: [{ name: 'colima', driver: 'docker', selected: true }],
    selectedBuilder: 'colima',
    preferredBuilder: null
  });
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
  const service = createBuildService(localCommands(testSocket, async () => records.join('\n')));

  const expected = [
    { id: 'first123', name: '—', imageReferences: [], status: 'Completed', createdAt: '2026-12-20T11:46:25.761Z', duration: '61ms', builder: 'colima', author: 'N/A' },
    { id: 'second123', name: 'frontend', imageReferences: [], status: 'Running', createdAt: '2026-12-20T11:46:25.000Z', duration: '—', builder: 'colima', author: 'N/A' }
  ];
  assert.deepEqual((await service.list(testSocket, null, noImages)).builds, expected);
  records.pop();
  assert.deepEqual((await service.list(testSocket, null, noImages)).builds, [expected[0]]);
});

test('matches completed build outputs to local image tags by index or manifest digest', async () => {
  const index = `sha256:${'a'.repeat(64)}`;
  const child = `sha256:${'b'.repeat(64)}`;
  const unmatched = `sha256:${'c'.repeat(64)}`;
  const project = { name: 'project-dir', status: 'Completed', created_at: '2026-12-20T11:46:25.761Z' };
  const calls: string[] = [];
  const service = createBuildService(localCommands(testSocket, async (args) => {
    if (args[2] === 'ls') return JSON.stringify(['indexed', 'manifest', 'unmatched', 'deleted', 'running'].map((id) => ({
      ...project, ref: `colima/colima/${id}`, status: id === 'running' ? 'Running' : project.status
    })));
    const id = args.at(-1);
    assert.equal(args[2], 'inspect');
    assert.ok(id);
    calls.push(id);
    if (id === 'deleted') throw new Error('Record removed');
    const manifest = `application/vnd.oci.image.manifest.v1+json ${child}\n`;
    if (id === 'manifest') return manifest;
    return `application/vnd.oci.image.index.v1+json ${id === 'indexed' ? index : unmatched}\n${manifest}`;
  }));
  const snapshot = await service.list(testSocket, null, async () => [
    { Id: index, RepoTags: ['demo/web:v1', 'demo/web:latest', '<none>:<none>'], RepoDigests: [`demo/web@${index}`] },
    { Id: `sha256:${'d'.repeat(64)}`, RepoTags: ['localhost:5000/web:v2'], RepoDigests: [`localhost:5000/web@${child}`] }
  ]);
  assert.deepEqual(snapshot.builds.map(({ imageReferences }) => imageReferences), [
    ['demo/web:latest', 'demo/web:v1'], ['localhost:5000/web:v2'], [], [], []
  ]);
  assert.deepEqual(calls, ['indexed', 'manifest', 'unmatched', 'deleted']);
  assert.equal(snapshot.imageDetailsError, 'Record removed');
});

test('validates build IDs and builder names before passing them to Buildx', async () => {
  const calls: string[][] = [];
  const service = createBuildService(localCommands(testSocket, async (args) => {
    calls.push(args);
    return '';
  }, 'sample-builder'));

  await service.remove(testSocket, null, 'sample-builder', ['w6lgqa', 'build-02']);
  assert.equal(await service.validatePreference(testSocket, 'sample-builder'), 'sample-builder');
  assert.deepEqual(calls, [
    ['buildx', 'history', 'rm', '--builder', 'sample-builder', 'w6lgqa', 'build-02']
  ]);
  await assert.rejects(service.remove(testSocket, null, 'sample-builder', ['--all']), /Invalid build ID/);
  await assert.rejects(service.remove(testSocket, null, 'other-builder', ['w6lgqa']), BuildTargetError);
  await assert.rejects(service.validatePreference(testSocket, 'bad;name'), /Invalid builder name/);
  assert.equal(calls.length, 1);
});

test('checks and builds from the Dockerfile directory on the matching local daemon', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colima-build-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'Web Dockerfile');
  const socket = path.join(directory, 'docker.sock');
  await Promise.all([writeFile(file, 'FROM scratch\n'), writeFile(socket, '')]);
  const invocations: { args: string[]; cwd: string }[] = [];
  const output: string[] = [];
  const signals = new AbortController();
  const service = createBuildService(localCommands(socket, async () => { assert.fail('Unexpected Buildx command'); }), async (args, cwd, signal, emit) => {
    invocations.push({ args, cwd });
    assert.equal(signal, signals.signal);
    emit('Reading Dockerfile');
  });

  const buildArgs = [{ name: 'PIP_INDEX_URL', value: 'https://example.com/simple' },
    { name: 'DESCRIPTION', value: 'a b=c' }, { name: 'EMPTY', value: '' }];
  const options = { architecture: 'arm64', builder: 'colima', image: 'demo/web', tag: 'v1', buildArgs };
  await service.runDockerfile('check', file, { ...options, buildArgs: [] }, socket, null, signals.signal, (text) => output.push(text));
  await service.runDockerfile('build', file, { ...options, architecture: 'amd64' }, socket, null, signals.signal, (text) => output.push(text));
  const base = ['--context', 'colima', 'buildx', 'build', '--builder', 'colima', '--progress', 'plain', '--platform'];
  assert.deepEqual(invocations, [
    { cwd: directory, args: [...base, 'linux/arm64', '--file', file, '--check', '.'] },
    { cwd: directory, args: [...base, 'linux/amd64', '--file', file, '--build-arg', 'PIP_INDEX_URL=https://example.com/simple',
      '--build-arg', 'DESCRIPTION=a b=c', '--build-arg', 'EMPTY=', '--load', '--tag', 'demo/web:v1', '.'] }
  ]);
  assert.deepEqual(output, ['Reading Dockerfile', 'Reading Dockerfile']);
  await assert.rejects(service.runDockerfile('build', file, { ...options, architecture: 'amd64,linux/arm64' }, socket, null, signals.signal, () => {}),
    /Invalid target architecture/);
  await assert.rejects(service.runDockerfile('build', file, { ...options, image: '--push' }, socket, null, signals.signal, () => {}),
    /Invalid image name or tag/);
  for (const invalidArgs of [[{ name: '--push', value: 'true' }], [buildArgs[0], buildArgs[0]], [{ name: 'HOST_SECRET' }]]) {
    await assert.rejects(service.runDockerfile('check', file, { ...options, buildArgs: invalidArgs }, socket, null, signals.signal, () => {}),
      /invalidBuildArguments/);
  }
  assert.equal(invocations.length, 2);
});

test('refuses to send the build context to a builder with a different endpoint', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colima-build-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'Dockerfile');
  const socket = path.join(directory, 'docker.sock');
  await Promise.all([writeFile(file, 'FROM scratch\n'), writeFile(socket, '')]);
  const service = createBuildService(async (args) => args[2] === 'buildx'
    ? JSON.stringify({ Name: 'custom', Current: true, Driver: 'docker-container', Nodes: [{ Endpoint: 'ssh://remote' }] })
    : JSON.stringify({ Name: 'default', DockerEndpoint: `unix://${socket}` }),
  async () => { assert.fail('Buildx must not receive the Dockerfile'); });
  await assert.rejects(service.runDockerfile('check', file,
    { architecture: 'arm64', builder: 'custom', buildArgs: [] }, socket, 'custom', new AbortController().signal, () => {}), BuildTargetError);
});

for (const mode of ['check', 'build'] as const) {
  test(`retries ${mode} metadata failures using remaining instance mirrors without changing the source or target`, async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'colima-build-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'Dockerfile');
    const contents = 'ARG BASE=nginx:alpine\nFROM ${BASE} AS base\nFROM base\n';
    await writeFile(file, contents);
    const socket = path.join(directory, 'docker.sock');
    await writeFile(socket, '');
    const commands: string[][] = [];
    const policies: string[] = [];
    const log: string[] = [];
    const controller = new AbortController();
    const discovery = localCommands(socket, async () => assert.fail('Unexpected command'));
    const service = createBuildService(async (args, signal) => {
      if (args[2] !== 'info') return discovery(args);
      assert.deepEqual(args, ['--host', `unix://${socket}`, 'info', '--format', '{{json .RegistryConfig.Mirrors}}']);
      assert.equal(signal, controller.signal);
      return JSON.stringify(['https://first.example/', 'https://second.example/', 'https://second.example', 'https://third.example']);
    }, async (args, cwd, signal, emit, command) => {
      commands.push(args);
      assert.equal(cwd, directory);
      assert.equal(signal, controller.signal);
      if (command) {
        const policy = command.env.EXPERIMENTAL_BUILDKIT_SOURCE_POLICY;
        assert.ok(policy);
        policies.push(policy);
        const registry = commands.length === 2 ? 'second.example' : 'third.example';
        assert.deepEqual(JSON.parse(await readFile(policy, 'utf8')), {
          rules: [{
            action: 'CONVERT',
            selector: { identifier: 'docker-image://docker.io/*' },
            updates: { identifier: `docker-image://${registry}/\${1}` }
          }]
        });
        if (commands.length === 3) return;
      }
      emit('#2 [internal] load metadata for docker.io/library/nginx:alpine\n');
      emit('#2 ERROR: failed to copy: https://first.example/v2/library/nginx/manifests/latest: 403 Forbidden\n');
      throw new Error('failed to resolve source metadata');
    });
    const options = { architecture: 'arm64', builder: 'colima', image: 'demo/web', tag: 'v1',
      buildArgs: [{ name: 'BASE', value: 'nginx:alpine' }] };
    await service.runDockerfile(mode, file, options, socket, null, controller.signal, (text) => log.push(text));
    assert.equal(commands.length, 3);
    assert.deepEqual(commands[1], commands[0]);
    assert.deepEqual(commands[2], commands[0]);
    assert.ok(commands[0]?.includes(mode === 'check' ? '--check' : '--load'));
    assert.equal(await readFile(file, 'utf8'), contents);
    assert.match(log.join(''), /Retrying Docker Hub image sources via second.example/);
    assert.match(log.join(''), /Retrying Docker Hub image sources via third.example/);
    for (const policy of policies) await assert.rejects(stat(policy), { code: 'ENOENT' });
  });
}

test('tries the official registry last and surfaces the final failure', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colima-build-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'Dockerfile');
  await writeFile(file, 'FROM nginx:alpine\n');
  const socket = path.join(directory, 'docker.sock');
  await writeFile(socket, '');
  const discovery = localCommands(socket, async () => assert.fail('Unexpected command'));
  const registries: string[] = [];
  const service = createBuildService(async (args) => args[2] === 'info'
    ? JSON.stringify(['https://first.example']) : discovery(args), async (_args, _cwd, _signal, emit, command) => {
    if (command) {
      const policy = command.env.EXPERIMENTAL_BUILDKIT_SOURCE_POLICY;
      assert.ok(policy);
      registries.push(JSON.parse(await readFile(policy, 'utf8')).rules[0].updates.identifier);
    }
    emit('#2 [internal] load metadata for docker.io/library/nginx:alpine\n#2 ERROR: registry unavailable\n');
    throw new Error(command ? `Failed via ${registries.at(-1)}` : 'Initial failure');
  });
  await assert.rejects(service.runDockerfile('check', file, { architecture: 'arm64', builder: 'colima', buildArgs: [] },
    socket, null, new AbortController().signal, () => {}), /Failed via docker-image:\/\/registry-1.docker.io/);
  assert.deepEqual(registries, ['docker-image://first.example/${1}', 'docker-image://registry-1.docker.io/${1}']);
});

test('does not retry build-step errors, other registries, or canceled metadata requests', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colima-build-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'Dockerfile');
  await writeFile(file, 'FROM nginx:alpine\n');
  const socket = path.join(directory, 'docker.sock');
  await writeFile(socket, '');
  for (const log of [
    '#2 [internal] load metadata for docker.io/library/nginx:alpine\n#2 DONE\n#4 ERROR: RUN failed\n',
    '#2 [internal] load metadata for private.example/nginx:alpine\n#2 ERROR: access denied\n',
    '#2 [internal] load metadata for docker.io/library/nginx:alpine\n#2 ERROR: canceled\n'
  ]) {
    const controller = new AbortController();
    const service = createBuildService(localCommands(socket, async () => assert.fail('Must not query mirrors')), async (_args, _cwd, _signal, emit) => {
      emit(log);
      if (log.includes('canceled')) controller.abort(new Error('Canceled by user'));
      throw new Error('Original failure');
    });
    await assert.rejects(service.runDockerfile('check', file, { architecture: 'arm64', builder: 'colima', buildArgs: [] },
      socket, null, controller.signal, () => {}), log.includes('canceled') ? /Canceled by user/ : /Original failure/);
  }
});

test('cleans the retry policy when a running retry is canceled', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colima-build-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'Dockerfile');
  await writeFile(file, 'FROM nginx:alpine\n');
  const socket = path.join(directory, 'docker.sock');
  await writeFile(socket, '');
  const controller = new AbortController();
  let policy: string | undefined;
  const discovery = localCommands(socket, async () => assert.fail('Unexpected command'));
  const service = createBuildService(async (args) => args[2] === 'info' ? '[]' : discovery(args),
    async (_args, _cwd, _signal, emit, command) => {
      if (command) {
        policy = command.env.EXPERIMENTAL_BUILDKIT_SOURCE_POLICY;
        controller.abort(new Error('Canceled retry'));
      }
      emit('#2 [internal] load metadata for docker.io/library/nginx:alpine\n#2 ERROR: unavailable\n');
      throw new Error('Metadata failure');
    });
  await assert.rejects(service.runDockerfile('check', file, { architecture: 'arm64', builder: 'colima', buildArgs: [] },
    socket, null, controller.signal, () => {}), /Canceled retry/);
  assert.ok(policy);
  await assert.rejects(stat(policy), { code: 'ENOENT' });
});

test('reports malformed history without losing the selected builder', async () => {
  const invalidHistory = createBuildService(localCommands(testSocket, async () =>
    JSON.stringify([{ ID: '../invalid', Name: 'bad', Status: 'Completed', CreatedAt: 'today', Duration: '1s' }]), 'selected'));
  const snapshot = await invalidHistory.list(testSocket, null, noImages);
  assert.equal(snapshot.selectedBuilder, 'selected');
  assert.deepEqual(snapshot.builds, []);
  assert.deepEqual(snapshot.historyError, { key: 'errorBuildHistory', parameters: { detail: 'Invalid build ID' } });

  for (const output of ['null', '{"unexpected":true}', '{"ref":"colima/colima/id"}', '{"ref":']) {
    const invalid = createBuildService(localCommands(testSocket, async () => output, 'selected'));
    assert.match(String((await invalid.list(testSocket, null, noImages)).historyError?.parameters.detail), /Invalid build history/);
  }
});

test('automatically selects a built-in builder by socket and only accepts compatible preferences', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'colima-build-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const socket = path.join(directory, 'docker.sock');
  const alias = path.join(directory, 'alias.sock');
  const other = path.join(directory, 'other.sock');
  const unregistered = path.join(directory, 'unregistered.sock');
  await Promise.all([writeFile(socket, ''), writeFile(other, ''), writeFile(unregistered, '')]);
  await symlink(socket, alias);
  const contexts = [
    { Name: 'colima', DockerEndpoint: `unix://${alias}` },
    { Name: 'colima-other', DockerEndpoint: `unix://${other}` }
  ];
  const builders = [
    { Name: 'default', Driver: 'docker' },
    { Name: 'colima', Driver: 'docker' },
    { Name: 'colima-other', Driver: 'docker' },
    { Name: 'local-cache', Driver: 'docker-container', Nodes: [{ Endpoint: 'colima' }] },
    { Name: 'local-cache', Driver: 'docker-container', Nodes: [{ Endpoint: 'colima' }] },
    { Name: 'ambiguous', Driver: 'docker-container', Nodes: [{ Endpoint: 'colima' }] },
    { Name: 'ambiguous', Driver: 'docker-container', Nodes: [{ Endpoint: 'colima-other' }] },
    { Name: 'mixed', Driver: 'docker-container', Current: true, Nodes: [{ Endpoint: 'colima' }, { Endpoint: 'colima-other' }] },
    { Name: 'cloud', Driver: 'remote', Current: true, Nodes: [{ Endpoint: 'ssh://remote' }] }
  ];
  const service = createBuildService(async (args) => {
    assert.equal(args[0], '--host');
    assert.ok([socket, other, unregistered].some((file) => args[1] === `unix://${file}`));
    assert.equal(args[3], 'ls');
    return (args[2] === 'context' ? contexts : builders).map((row) => JSON.stringify(row)).join('\n');
  });
  const automatic = await service.listBuilders(socket, null);
  assert.equal(automatic.selectedBuilder, 'colima');
  assert.deepEqual(automatic.builders.map(({ name }) => name), ['colima', 'default', 'local-cache']);
  assert.equal((await service.listBuilders(socket, 'local-cache')).selectedBuilder, 'local-cache');
  assert.equal((await service.listBuilders(unregistered, null)).selectedBuilder, 'default');
  assert.deepEqual(await service.listBuilders(other, 'local-cache'), {
    builders: [{ name: 'colima-other', driver: 'docker', selected: true }, { name: 'default', driver: 'docker', selected: false }],
    selectedBuilder: 'colima-other',
    preferredBuilder: 'local-cache'
  });
  await assert.rejects(service.validatePreference(socket, 'mixed'), BuildTargetError);
  assert.equal(await service.validatePreference(socket, null), null);
  assert.deepEqual(await service.listBuilders(path.join(directory, 'missing.sock'), null), {
    builders: [], selectedBuilder: null, preferredBuilder: null
  });
});
