// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { createSettingsService, hostCapacity, inheritsIncusRuntime, newProfileUsesDefaultMirrors, profileCreateDefaults } from '../src/main/services/settingsService';
import { defaultRegistryMirrors } from '../src/registryMirrors';

const config = `# Existing Colima configuration
cpu: 2
memory: 2
disk: 100
runtime: docker
kubernetes:
  enabled: false
  version: v1.30.0+k3s1
network:
  dns: []
  hostAddresses: true
docker:
  debug: false
mounts: null
env:
  CUSTOM: preserved
`;

function fixture(t: test.TestContext) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-settings-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const directory = path.join(home, '.colima', 'default');
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'colima.yaml');
  fs.writeFileSync(file, config, { mode: 0o600 });
  return { home, file, service: createSettingsService({ home, environment: {}, platform: 'darwin' }) };
}

test('does not let overlapping saves overwrite each other', async (t) => {
  const { home, file, service } = fixture(t);
  const other = createSettingsService({ home, environment: {}, platform: 'darwin' });
  const first = await service.load();
  const second = await other.load();
  assert.ok(first && second);
  const results = await Promise.allSettled([
    service.save(first.revision, { cpu: 4 }),
    other.save(second.revision, { memory: 3 })
  ]);
  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  const rejected = results.filter((result) => result.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.match(String(rejected[0]?.reason), /reload/);
  const saved = fulfilled[0]?.status === 'fulfilled' ? fulfilled[0].value : undefined;
  assert.ok(saved);
  const parsed = parse(fs.readFileSync(file, 'utf8'));
  assert.equal(parsed.cpu, saved.cpu);
  assert.equal(parsed.memory, saved.memory);
  const reloaded = await createSettingsService({ home, environment: {}, platform: 'darwin' }).load();
  assert.equal(reloaded?.cpu, saved.cpu);
  assert.equal(reloaded?.memory, saved.memory);
});

test('reads and saves Colima settings without losing unrelated configuration', async (t) => {
  const { file, service } = fixture(t);
  const original = await service.load();
  assert.ok(original);
  assert.equal(original.runtime, 'docker');
  assert.equal(original.cpu, 2);
  assert.equal(original.kubernetes, false);
  const saved = await service.save(original.revision, {
    cpu: 1,
    memory: 1.5,
    disk: 120,
    kubernetes: true,
    docker: '{"debug":true,"registry-mirrors":["https://mirror.example"]}',
    mounts: '[{"location":"/tmp/shared","writable":true}]',
    dns: ['1.1.1.1', '2001:4860:4860::8888']
  }, 100);
  assert.equal(saved.kubernetes, true);
  assert.equal(saved.cpu, 1);
  assert.equal(saved.disk, 120);
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /# Existing Colima configuration/);
  const result = parse(text);
  assert.equal(result.kubernetes.version, 'v1.30.0+k3s1');
  assert.equal(result.network.hostAddresses, true);
  assert.deepEqual(result.network.dns, ['1.1.1.1', '2001:4860:4860::8888']);
  assert.deepEqual(result.docker, { debug: true, 'registry-mirrors': ['https://mirror.example'] });
  assert.deepEqual(result.mounts, [{ location: '/tmp/shared', writable: true }]);
  assert.equal(result.env.CUSTOM, 'preserved');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['colima.yaml']);
});

test('loads and saves only the selected profile configuration', async (t) => {
  const { home, file: defaultFile, service: defaults } = fixture(t);
  const directory = path.join(home, '.colima', 'dev');
  fs.mkdirSync(directory);
  const devFile = path.join(directory, 'colima.yaml');
  fs.writeFileSync(devFile, config.replace('cpu: 2', 'cpu: 3'));
  const dev = createSettingsService({ home, environment: {}, platform: 'darwin', profile: 'dev' });
  const before = await defaults.load();
  const selected = await dev.load();
  assert.ok(before && selected);
  assert.equal(selected.cpu, 3);
  await dev.save(selected.revision, { cpu: 1 });
  assert.equal(parse(fs.readFileSync(devFile, 'utf8')).cpu, 1);
  assert.equal(fs.readFileSync(defaultFile, 'utf8'), config);
});

test('rejects invalid changes and refuses to shrink the configured or actual disk', async (t) => {
  const { file, service } = fixture(t);
  const current = await service.load();
  assert.ok(current);
  await assert.rejects(service.save(current.revision, { disk: 99 }), /cannot be reduced/);
  await assert.rejects(service.save(current.revision, { disk: 120 }, 150), /cannot be reduced/);
  await assert.rejects(service.save(current.revision, { cpu: 0 }), /Invalid CPU/);
  await assert.rejects(service.save(current.revision, { docker: '[]' }), /Invalid Docker/);
  await assert.rejects(service.save(current.revision, { dns: ['not-an-address'] }), /Invalid DNS/);
  await assert.rejects(service.save(current.revision, { mounts: '[{"location":"/path with spaces","writable":true}]' }), /valid path/);
  assert.equal(fs.readFileSync(file, 'utf8'), config);
});

test('detects external edits and stale settings without overwriting them', async (t) => {
  const { file, service } = fixture(t);
  const current = await service.load();
  assert.ok(current);
  fs.appendFileSync(file, '# external change\n');
  await assert.rejects(service.save(current.revision, { kubernetes: true }), /changed externally/);
  assert.match(fs.readFileSync(file, 'utf8'), /# external change/);
  const reloaded = await service.load();
  assert.ok(reloaded);
  await assert.rejects(service.save(current.revision, { kubernetes: true }), /reload/);
  await service.save(reloaded.revision, { kubernetes: true });
});

test('refuses to write when the configuration symlink is retargeted', async (t) => {
  const { file, service } = fixture(t);
  const first = path.join(path.dirname(file), 'first.yaml');
  const second = path.join(path.dirname(file), 'second.yaml');
  fs.renameSync(file, first);
  fs.writeFileSync(second, config);
  fs.symlinkSync('first.yaml', file);
  const current = await service.load();
  assert.ok(current);
  fs.unlinkSync(file);
  fs.symlinkSync('second.yaml', file);
  await assert.rejects(service.save(current.revision, { kubernetes: true }), /changed externally/);
  assert.equal(fs.readFileSync(first, 'utf8'), config);
  assert.equal(fs.readFileSync(second, 'utf8'), config);
});

test('honors Colima home and XDG directories and handles absent or invalid profiles', async (t) => {
  const { home, file } = fixture(t);
  const custom = path.join(home, 'custom');
  fs.mkdirSync(path.join(custom, 'default'), { recursive: true });
  fs.copyFileSync(file, path.join(custom, 'default', 'colima.yaml'));
  const explicit = createSettingsService({ home, environment: { COLIMA_HOME: custom }, platform: 'darwin' });
  assert.ok(await explicit.load());
  const missingHome = path.join(home, 'empty');
  fs.mkdirSync(missingHome);
  const absent = createSettingsService({ home: missingHome, environment: {}, platform: 'linux' });
  assert.equal(await absent.load(), null);
  await assert.rejects(absent.save(1, { cpu: 1 }), /reload/);
  const xdg = path.join(home, 'xdg');
  fs.mkdirSync(path.join(xdg, 'colima', 'default'), { recursive: true });
  fs.writeFileSync(path.join(xdg, 'colima', 'default', 'colima.yaml'), 'cpu: [\n');
  const invalid = createSettingsService({ home: missingHome, environment: { XDG_CONFIG_HOME: xdg }, platform: 'linux' });
  await assert.rejects(invalid.load());
});

test('does not accept Docker daemon changes for non-Docker runtimes', async (t) => {
  const { file, service } = fixture(t);
  fs.writeFileSync(file, config.replace('runtime: docker', 'runtime: containerd'));
  const current = await service.load();
  assert.ok(current);
  await assert.rejects(service.save(current.revision, { docker: '{}' }), /does not use the Docker runtime/);
  fs.writeFileSync(file, config.replace('runtime: docker', 'runtime: incus'));
  const leftover = await service.load();
  assert.equal(leftover?.runtime, 'incus');
  await assert.rejects(service.save(leftover?.revision ?? 0, { kubernetes: true }), /requires the Docker or containerd runtime/);
  await assert.rejects(service.save(leftover?.revision ?? 0, { docker: '{}' }), /does not use the Docker runtime/);
});

test('detects a Colima template that would start Incus and prefers an explicit profile runtime', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-incus-template-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const environment = { COLIMA_HOME: home };
  fs.mkdirSync(path.join(home, '_templates'), { recursive: true });
  fs.writeFileSync(path.join(home, '_templates', 'default.yaml'), 'runtime: incus\n');
  assert.equal(await inheritsIncusRuntime('default', home, environment, 'darwin'), true);
  fs.mkdirSync(path.join(home, 'default'));
  fs.writeFileSync(path.join(home, 'default', 'colima.yaml'), 'runtime: docker\n');
  assert.equal(await inheritsIncusRuntime('default', home, environment, 'darwin'), false);
});

test('only allows model runner selection for a compatible Colima instance', async (t) => {
  const { home, file } = fixture(t);
  fs.writeFileSync(file, `${config}\nvmType: krunkit\nmodelRunner: docker\n`);
  const supported = createSettingsService({ home, environment: {}, platform: 'darwin', architecture: 'arm64' });
  const current = await supported.load();
  assert.ok(current);
  assert.equal(current.modelRunner, 'docker');
  const saved = await supported.save(current.revision, { modelRunner: 'ramalama' });
  assert.equal(saved.modelRunner, 'ramalama');
  assert.equal(parse(fs.readFileSync(file, 'utf8')).modelRunner, 'ramalama');
  const unsupported = createSettingsService({ home, environment: {}, platform: 'linux', architecture: 'arm64' });
  const linux = await unsupported.load();
  assert.ok(linux);
  assert.equal(linux.modelRunner, null);
  await assert.rejects(unsupported.save(linux.revision, { modelRunner: 'docker' }), /unavailable/);
});

test('saves and clears registry mirrors without losing other Docker configuration', async (t) => {
  const { file, service } = fixture(t);
  const current = await service.load();
  assert.ok(current);
  assert.deepEqual(current.registryMirrors, []);
  const saved = await service.save(current.revision, {
    docker: '{"debug":true,"features":{"buildkit":true},"registry-mirrors":["https://old.example"]}',
    registryMirrors: ['https://mirror.example', 'http://localhost:5000']
  });
  assert.deepEqual(saved.registryMirrors, ['https://mirror.example', 'http://localhost:5000']);
  assert.deepEqual(parse(fs.readFileSync(file, 'utf8')).docker, {
    debug: true, features: { buildkit: true }, 'registry-mirrors': ['https://mirror.example', 'http://localhost:5000']
  });
  const reordered = await service.save(saved.revision, { registryMirrors: ['http://localhost:5000', 'https://mirror.example'] });
  assert.deepEqual(parse(fs.readFileSync(file, 'utf8')).docker['registry-mirrors'], ['http://localhost:5000', 'https://mirror.example']);
  const cleared = await service.save(reordered.revision, { registryMirrors: [] });
  assert.deepEqual(cleared.registryMirrors, []);
  assert.deepEqual(parse(fs.readFileSync(file, 'utf8')).docker, { debug: true, features: { buildkit: true }, 'registry-mirrors': [] });
  assert.equal(await service.initializeDefaultMirrors(), 'unchanged');
  assert.deepEqual((await service.load())?.registryMirrors, []);
});

test('initializes absent Docker mirrors without changing configured or non-Docker instances', async (t) => {
  const { home, file, service } = fixture(t);
  fs.writeFileSync(file, config.replace('debug: false', '# Keep this comment\n  debug: false'));
  assert.equal(await service.initializeDefaultMirrors(), 'configured');
  assert.deepEqual(parse(fs.readFileSync(file, 'utf8')).docker['registry-mirrors'], [...defaultRegistryMirrors]);
  assert.match(fs.readFileSync(file, 'utf8'), /# Keep this comment/);
  assert.equal(await service.initializeDefaultMirrors(), 'unchanged');

  for (const value of ['[]', 'null', '["https://custom.example"]', 'invalid']) {
    const text = config.replace('debug: false', `debug: false\n  registry-mirrors: ${value}`);
    fs.writeFileSync(file, text);
    assert.equal(await service.initializeDefaultMirrors(), 'unchanged');
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
  const containerd = config.replace('runtime: docker', 'runtime: containerd');
  fs.writeFileSync(file, containerd);
  assert.equal(await service.initializeDefaultMirrors(), 'unchanged');
  assert.equal(fs.readFileSync(file, 'utf8'), containerd);
  assert.equal(await createSettingsService({ home, environment: {}, platform: 'darwin', profile: 'missing' }).initializeDefaultMirrors(), 'missing');
});

test('respects custom registry mirrors and runtimes in new instance templates', async (t) => {
  const { home } = fixture(t);
  const options = { home, environment: {}, platform: 'darwin' as const };
  assert.equal(await newProfileUsesDefaultMirrors(options), true);
  const templates = path.join(home, '.colima', '_templates');
  fs.mkdirSync(templates);
  const file = path.join(templates, 'default.yaml');
  for (const [text, expected] of [
    ['runtime: docker\ndocker:\n  debug: true\n', true],
    ['runtime: docker\ndocker:\n  registry-mirrors: []\n', false],
    ['runtime: docker\ndocker:\n  registry-mirrors: ["https://custom.example"]\n', false],
    ['runtime: containerd\n', false]
  ] as const) {
    fs.writeFileSync(file, text);
    assert.equal(await newProfileUsesDefaultMirrors(options), expected);
  }
  fs.writeFileSync(file, 'runtime: containerd\n');
  assert.equal(await newProfileUsesDefaultMirrors({ ...options, runtime: 'docker' }), true);
  fs.writeFileSync(file, 'docker: [\n');
  await assert.rejects(newProfileUsesDefaultMirrors(options));
});

test('uses Colima defaults and template resource values for a new instance', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-create-defaults-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const options = { home, environment: {}, platform: 'darwin' as const };
  const host = hostCapacity();
  const fallback = await profileCreateDefaults(options);
  assert.deepEqual(fallback, {
    cpu: Math.min(2, host.hostCpus),
    memory: Math.min(2, host.hostMemory),
    disk: 100,
    ...host
  });
  const templates = path.join(home, '.colima', '_templates');
  fs.mkdirSync(templates, { recursive: true });
  const file = path.join(templates, 'default.yaml');
  fs.writeFileSync(file, 'cpu: 1\nmemory: 1.5\ndisk: 60\nruntime: docker\n');
  assert.deepEqual(await profileCreateDefaults(options), {
    cpu: 1,
    memory: Math.min(1.5, host.hostMemory),
    disk: 60,
    ...host
  });
  fs.writeFileSync(file, 'cpu: 999\nmemory: 0\ndisk: -1\n');
  assert.deepEqual(await profileCreateDefaults(options), {
    cpu: host.hostCpus,
    memory: Math.min(2, host.hostMemory),
    disk: 100,
    ...host
  });
  fs.writeFileSync(file, 'cpu: [\n');
  await assert.rejects(profileCreateDefaults(options));
});

test('initializes Docker settings expressed as a YAML alias without altering the anchor', async (t) => {
  const { file, service } = fixture(t);
  fs.writeFileSync(file, config.replace('docker:\n  debug: false', 'base: &base\n  debug: false\ndocker: *base'));
  assert.equal(await service.initializeDefaultMirrors(), 'configured');
  const result = parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(result.base, { debug: false });
  assert.deepEqual(result.docker, { debug: false, 'registry-mirrors': [...defaultRegistryMirrors] });
  for (const docker of ['docker: null', 'docker: {}', '']) {
    fs.writeFileSync(file, config.replace('docker:\n  debug: false', docker));
    assert.equal(await service.initializeDefaultMirrors(), 'configured');
    assert.deepEqual(parse(fs.readFileSync(file, 'utf8')).docker['registry-mirrors'], [...defaultRegistryMirrors]);
  }
});

test('rejects invalid mirror URLs and exposes malformed existing lists for correction', async (t) => {
  const { file, service } = fixture(t);
  const current = await service.load();
  assert.ok(current);
  for (const url of ['mirror.example', 'ftp://mirror.example', 'https://user:secret@mirror.example', 'https://mirror.example/?x=1', 'https://host:99999']) {
    await assert.rejects(service.save(current.revision, { registryMirrors: [url] }), /Invalid registry mirror/);
  }
  await assert.rejects(service.save(current.revision, { registryMirrors: Array(21).fill('https://mirror.example') }), /Invalid registry mirror/);
  assert.equal(fs.readFileSync(file, 'utf8'), config);
  fs.writeFileSync(file, config.replace('debug: false', 'debug: false\n  registry-mirrors: invalid'));
  const malformed = await service.load();
  assert.ok(malformed);
  assert.equal(malformed.registryMirrors, null);
  const fixed = await service.save(malformed.revision, { docker: '{"debug":false,"registry-mirrors":["https://mirror.example"]}' });
  assert.deepEqual(fixed.registryMirrors, ['https://mirror.example']);
  fs.writeFileSync(file, config.replace('runtime: docker', 'runtime: containerd'));
  const containerd = await service.load();
  assert.ok(containerd);
  await assert.rejects(service.save(containerd.revision, { registryMirrors: ['https://mirror.example'] }), /does not use the Docker runtime/);
});
