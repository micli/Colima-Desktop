// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { createSettingsService } from '../src/main/services/settingsService';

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
  const incus = await service.load();
  assert.ok(incus);
  await assert.rejects(service.save(incus.revision, { kubernetes: true }), /requires the Docker or containerd runtime/);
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
