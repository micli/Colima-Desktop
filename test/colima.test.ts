// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { createResourceFlags, normalizeCreateResources } from '../src/colimaProfiles';
import { ColimaError, bindCommandInput, commandEnvironment, createColima, guestCommandMissing, parseInstances } from '../src/main/services/colimaService';
import { createColimaInstaller } from '../src/main/services/colimaInstaller';
import { defaultRegistryMirrors } from '../src/registryMirrors';
import type { TranslationKey } from '../src/i18n';

const executable = path.resolve(__dirname, '../../../test/fixtures/colima');
const hasKey = (key: TranslationKey) => (error: unknown): boolean => error instanceof ColimaError && error.key === key;
const environment = { ...process.env };
delete environment.FAKE_COLIMA_ERROR;
delete environment.FAKE_COLIMA_LIST;
delete environment.FAKE_COLIMA_LIST_FILE;
delete environment.FAKE_COLIMA_LOG;
delete environment.FAKE_COLIMA_PROGRESS;
delete environment.FAKE_COLIMA_DELAY;
delete environment.FAKE_COLIMA_LIST_DELAY;
delete environment.FAKE_COLIMA_ACTION_ERROR_FILE;

test('stops a Colima command when writing its input fails', async () => {
  let stopped = 0;
  const failing = new Writable({
    write(_chunk, _encoding, callback) {
      callback(new Error('write EPIPE'));
    }
  });
  const error = await bindCommandInput(failing, 'payload', () => { stopped++; });
  assert.equal(stopped, 1);
  assert.match(error?.message ?? '', /EPIPE/);

  const accepting = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    }
  });
  assert.equal(await bindCommandInput(accepting, 'payload', () => { stopped++; }), undefined);
  assert.equal(stopped, 1);
});

test('treats a missing WSL guest command as Colima missing, not a generic failure', () => {
  assert.equal(guestCommandMissing('/bin/bash: line 1: colima: command not found', 'colima'), true);
  assert.equal(guestCommandMissing('/bin/bash: line 1: docker: command not found', 'docker'), true);
  assert.equal(guestCommandMissing('nerdctl: command not found', 'colima'), false);
});

test('parses Colima JSON lines and an empty instance list', () => {
  assert.deepEqual(parseInstances(''), []);
  assert.deepEqual(parseInstances('{"name":"default","status":"Running","cpus":2}\n{"name":"dev","status":"Stopped"}\n'), [
    { name: 'default', status: 'Running', cpus: 2 },
    { name: 'dev', status: 'Stopped' }
  ]);
  assert.throws(() => parseInstances('not json'), hasKey('errorInvalidJson'));
  assert.throws(() => parseInstances('{"status":"Running"}'), hasKey('errorInvalidInstance'));
});

test('Windows commands use the selected distribution and force UTF-8 WSL output', async () => {
  const result = commandEnvironment({ PATH: 'C:\\Windows', COLIMA_PROFILE: 'dev' }, 'win32');
  assert.equal(result.PATH, 'C:\\Windows');
  assert.equal(result.COLIMA_PROFILE, undefined);
  assert.equal(result.WSL_UTF8, '1');

  const colima = createColima({
    platform: 'win32',
    environment: { PATH: 'C:\\Windows', COLIMA_PROFILE: 'other', COLIMA_WSL_DISTRO: 'Ubuntu-26.04' }
  });
  const command = await colima.sshCommand('dev', ['true']);
  assert.equal(command.file, 'wsl.exe');
  assert.deepEqual(command.args, ['--distribution', 'Ubuntu-26.04', '--', 'colima', 'ssh', '--profile=dev', '--', 'true']);
  assert.equal(command.env.COLIMA_PROFILE, undefined);
  assert.equal(command.env.COLIMA_WSL_DISTRO, 'Ubuntu-26.04');
  assert.equal(command.env.WSL_UTF8, '1');
});

test('uses the macOS Homebrew paths without filtering by the configured profile', () => {
  const result = commandEnvironment({ PATH: '/usr/bin', COLIMA_PROFILE: 'dev' }, 'darwin');
  assert.equal(result.PATH, '/usr/bin:/opt/homebrew/bin:/usr/local/bin');
  assert.equal(result.COLIMA_PROFILE, undefined);
  assert.equal(commandEnvironment({ PATH: '/usr/bin', HOME: '/home/user' }, 'linux').PATH,
    '/usr/bin:/home/linuxbrew/.linuxbrew/bin:/home/user/.linuxbrew/bin');
});

test('reads actual command output and passes profile names as one argument', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-desktop-test-'));
  const log = path.join(directory, 'commands.log');
  t.after(() => {
    if (fs.existsSync(log)) fs.unlinkSync(log);
    fs.rmdirSync(directory);
  });
  const colima = createColima({
    executable,
    environment: {
      ...environment,
      COLIMA_PROFILE: 'other',
      FAKE_COLIMA_LOG: log,
      FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n'
    }
  });
  assert.deepEqual(await colima.snapshot(), {
    instances: [{ name: 'default', status: 'Running', cpus: 2 }],
    version: 'colima version v0.10.3'
  });
  await colima.perform('stop', 'default; echo unsafe');
  const commands: { args: string[]; profileEnv: string | null }[] = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(commands.length, 3);
  assert.ok(commands.some((command) => command.args.join(' ') === 'list --json'));
  assert.ok(commands.some((command) => command.args.join(' ') === 'version'));
  assert.ok(commands.some((command) => JSON.stringify(command.args) === JSON.stringify(['stop', '--profile=default; echo unsafe'])));
  assert.ok(commands.every((command) => command.profileEnv === null));
});

test('stops every running profile and reports failed or unknown statuses', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-stop-all-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const log = path.join(directory, 'commands.log');
  const failure = path.join(directory, 'failure');
  const list = [
    { name: 'default', status: 'Running' }, { name: 'dev', status: 'Running' },
    { name: 'stopped', status: 'Stopped' }, { name: 'broken', status: 'Broken' }
  ].map((item) => JSON.stringify(item)).join('\n');
  const options = { ...environment, FAKE_COLIMA_LOG: log, FAKE_COLIMA_LIST: list };
  const progress: string[] = [];
  await createColima({ executable, environment: { ...options, FAKE_COLIMA_PROGRESS: 'stopping' } })
    .stopAll((profile, detail) => { progress.push(`${profile}:${detail}`); });
  assert.deepEqual(progress, ['default:', 'default:stopping', 'dev:', 'dev:stopping']);
  let commands: { args: string[] }[] = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(commands.filter((command) => command.args[0] === 'stop').map((command) => command.args[1]).sort(),
    ['--profile=default', '--profile=dev']);
  fs.writeFileSync(failure, 'stop failed');
  await assert.rejects(createColima({
    executable, environment: { ...options, FAKE_COLIMA_PROGRESS: 'stopping', FAKE_COLIMA_ACTION_ERROR_FILE: failure }
  }).stopAll(), /default:.*stop failed.*dev:.*stop failed|dev:.*stop failed.*default:.*stop failed/s);
  commands = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(commands.filter((command) => command.args[0] === 'stop').length, 4);
  await assert.rejects(createColima({
    executable, environment: { ...options, FAKE_COLIMA_LIST: `${list}\n{"name":"unknown","status":"Starting"}` }
  }).stopAll(), /unknown: unknown status Starting/);
});

test('reports invalid actions, invalid profiles, missing commands and command errors', async () => {
  const colima = createColima({ executable, environment });
  await assert.rejects(colima.perform('restart', 'default'), hasKey('errorInvalidAction'));
  await assert.rejects(colima.perform('start', ''), hasKey('errorInvalidProfile'));
  await assert.rejects(colima.perform('start', 'invalid\0name'), hasKey('errorInvalidProfile'));
  await assert.rejects(createColima({ executable: '/nonexistent/colima' }).snapshot(), hasKey('errorMissing'));
  await assert.rejects(createColima({
    executable,
    environment: { ...environment, FAKE_COLIMA_ERROR: 'lima is missing' }
  }).snapshot(), (error: unknown) => error instanceof ColimaError &&
    error.key === 'errorCommand' && String(error.parameters.detail).includes('lima is missing'));
});

test('creates and completely deletes named profiles without accepting aliases or unsafe names', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-profile-test-'));
  const log = path.join(directory, 'commands.log');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const colima = createColima({ executable, environment: { ...environment, FAKE_COLIMA_LOG: log } });
  await colima.perform('create', 'dev-1', { runtime: 'docker' });
  await colima.perform('create', 'sandbox', { runtime: 'containerd', mirrors: defaultRegistryMirrors });
  await colima.perform('start', 'sandbox');
  await assert.rejects(colima.perform('create', 'dev-1'), hasKey('errorInvalidRuntime'));
  await assert.rejects(colima.perform('create', 'dev-1', { runtime: 'container' }), hasKey('errorInvalidRuntime'));
  await assert.rejects(colima.perform('create', 'system', { runtime: 'incus' }), hasKey('errorInvalidRuntime'));
  await assert.rejects(colima.perform('start', 'dev-1', { runtime: 'incus' }), hasKey('errorInvalidRuntime'));
  await colima.perform('delete', 'dev-1');
  await colima.perform('delete', 'Dev_1');
  const commands: { args: string[] }[] = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(commands.map((command) => command.args), [
    ['start', '--profile=dev-1', '--runtime=docker'],
    ['start', '--profile=sandbox', '--runtime=containerd'],
    ['start', '--profile=sandbox'],
    ['delete', '--profile=dev-1', '--data', '--force'],
    ['delete', '--profile=Dev_1', '--data', '--force']
  ]);
  for (const name of ['../default', 'colima', 'colima-default', '-dev', 'a'.repeat(256)]) {
    await assert.rejects(colima.perform('create', name), hasKey('errorInvalidProfile'));
    await assert.rejects(colima.perform('delete', name), hasKey('errorInvalidProfile'));
  }
  for (const name of ['DEV', 'Dev_1', 'a'.repeat(53)]) {
    await assert.rejects(colima.perform('create', name), hasKey('errorInvalidProfile'));
  }
});

test('passes CPU, memory, and disk only when creating an instance', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-create-resources-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const log = path.join(directory, 'commands.log');
  const colima = createColima({ executable, environment: { ...environment, FAKE_COLIMA_LOG: log } });
  const host = { hostCpus: 8, hostMemory: 16 };
  assert.deepEqual(normalizeCreateResources({ cpu: 4, memory: 1.5, disk: 20 }, host), { cpu: 4, memory: 1.5, disk: 20 });
  assert.deepEqual(createResourceFlags({ cpu: 4, memory: 1.5, disk: 20 }), ['--cpus=4', '--memory=1.5', '--disk=20']);
  assert.equal(normalizeCreateResources({ cpu: 4, memory: 1.2346, disk: 20 }, host)?.memory, 1.235);
  assert.equal(normalizeCreateResources({ cpu: 9, memory: 1, disk: 20 }, host), null);
  assert.equal(normalizeCreateResources({ cpu: 1, memory: 1, disk: 20, extra: true }, host), null);
  await colima.perform('create', 'sized', { runtime: 'containerd', resources: { cpu: 1, memory: 1, disk: 40 } });
  await assert.rejects(colima.perform('create', 'sized', { runtime: 'docker', resources: { cpu: 0, memory: 1, disk: 40 } }), hasKey('errorInvalidResources'));
  await assert.rejects(colima.perform('start', 'sized', { resources: { cpu: 1, memory: 1, disk: 40 } }), hasKey('errorInvalidResources'));
  const commands: { args: string[] }[] = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(commands.map((command) => command.args), [
    ['start', '--profile=sized', '--runtime=containerd', '--cpus=1', '--memory=1', '--disk=40']
  ]);
});

test('passes default mirrors to Colima when starting a new instance', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-default-mirrors-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const log = path.join(directory, 'commands.log');
  const colima = createColima({ executable, environment: { ...environment, FAKE_COLIMA_LOG: log } });
  assert.equal(await colima.supportsRegistryMirrors(), true);
  await colima.perform('create', 'dev', { runtime: 'docker', mirrors: defaultRegistryMirrors });
  const commands: { args: string[] }[] = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(commands.map((command) => command.args), [
    ['start', '--help'],
    ['start', '--profile=dev', '--runtime=docker', ...defaultRegistryMirrors.map((mirror) => `--registry-mirror=${mirror}`)]
  ]);
});

test('detects component versions independently of the Colima instance list', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-components-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const dockerExecutable = path.join(directory, 'docker');
  const managedExecutable = path.join(directory, 'colima');
  fs.writeFileSync(dockerExecutable, '#!/bin/sh\necho "github.com/docker/buildx v0.39.1 Homebrew"\n', { mode: 0o700 });
  fs.writeFileSync(managedExecutable, '#!/bin/sh\necho "colima version 0.10.3"\n', { mode: 0o700 });
  const colima = createColima({
    executable, managedExecutable, dockerExecutable, environment: { ...environment, FAKE_COLIMA_LIST: 'invalid' }
  });
  assert.deepEqual(await colima.components(), {
    colima: { status: 'installed', version: '0.10.3' },
    buildx: { status: 'installed', version: 'v0.39.1' }
  });
  fs.unlinkSync(managedExecutable);
  assert.deepEqual((await colima.components()).colima, { status: 'installed', version: 'v0.10.3' });
  await assert.rejects(colima.snapshot(), hasKey('errorInvalidJson'));
  const missing = await createColima({
    executable: path.join(directory, 'absent-colima'),
    dockerExecutable: path.join(directory, 'absent-docker')
  }).components();
  assert.deepEqual(missing, { colima: { status: 'missing' }, buildx: { status: 'missing' } });
});

test('reads the selected containerd server version, not a different component', async () => {
  const options = { executable, environment: { ...environment, FAKE_CONTAINERD_TEST: '1' } };
  const colima = createColima(options);
  assert.equal(await colima.containerdVersion('work'), 'v2.3.1');
  assert.equal(await colima.containerdVersion('sandbox'), 'v2.4.0');
  await assert.rejects(createColima({
    ...options, environment: { ...options.environment, FAKE_CONTAINERD_VERSION_OUTPUT: '{"Components":[{"Name":"runc","Version":"1.4.2"}]}' }
  }).containerdVersion('work'), /did not report the containerd server version/);
});

test('distinguishes a missing Buildx plugin from command and version errors', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-components-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const dockerExecutable = path.join(directory, 'docker');
  const colima = createColima({ executable, dockerExecutable, environment });
  fs.writeFileSync(dockerExecutable, `#!/bin/sh
echo "docker: 'buildx' is not a docker command." >&2
exit 1
`, { mode: 0o700 });
  assert.deepEqual((await colima.components()).buildx, { status: 'missing' });
  fs.writeFileSync(dockerExecutable, '#!/bin/sh\necho "permission denied" >&2\nexit 1\n');
  const failed = (await colima.components()).buildx;
  assert.equal(failed.status, 'error');
  if (failed.status === 'error') {
    assert.equal(failed.error.key, 'errorBuildxCheck');
    assert.match(String(failed.error.parameters.detail), /permission denied/);
  }
  fs.writeFileSync(dockerExecutable, '#!/bin/sh\necho "unexpected output"\n');
  const invalid = (await colima.components()).buildx;
  assert.equal(invalid.status, 'error');
  if (invalid.status === 'error') assert.match(String(invalid.error.parameters.detail), /Invalid Docker Buildx version/);
  const brokenColima = await createColima({
    executable, dockerExecutable, environment: { ...environment, FAKE_COLIMA_ERROR: 'fixture failure' }
  }).components();
  assert.equal(brokenColima.colima.status, 'error');
  if (brokenColima.colima.status === 'error') assert.equal(brokenColima.colima.error.key, 'errorCommand');
});

test('streams Colima operation output before the command finishes', async () => {
  const colima = createColima({
    executable,
    environment: { ...environment, FAKE_COLIMA_PROGRESS: '\u001b[32mStarting virtual machine\u001b[0m', FAKE_COLIMA_DELAY: '250' }
  });
  let finished = false;
  let resolveProgress: (line: string) => void = () => {};
  const progress = new Promise<string>((resolve) => { resolveProgress = resolve; });
  const command = colima.perform('start', 'default', { progress: resolveProgress }).then(() => { finished = true; });
  assert.equal(await progress, 'Starting virtual machine');
  assert.equal(finished, false);
  await command;
});

test('installs verified Colima and Buildx releases for supported platforms', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-installer-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const cases: [NodeJS.Platform, string, string, string][] = [
    ['darwin', 'arm64', 'colima-Darwin-arm64', 'darwin-arm64'],
    ['darwin', 'x64', 'colima-Darwin-x86_64', 'darwin-amd64'],
    ['linux', 'arm64', 'colima-Linux-aarch64', 'linux-arm64'],
    ['linux', 'x64', 'colima-Linux-x86_64', 'linux-amd64']
  ];

  for (const [platform, architecture, name, buildxPlatform] of cases) {
    const requests: string[] = [];
    const requestRelease = releaseRequest(name, `buildx-v2.3.4.${buildxPlatform}`, requests);
    const request: typeof fetch = async (input, init) => {
      const response = await requestRelease(input, init);
      if (String(input).endsWith('/releases/latest')) return response;
      const binary = new Uint8Array(await response.arrayBuffer());
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(binary.slice(0, 9));
          controller.enqueue(binary.slice(9));
          controller.close();
        }
      }));
    };
    const home = path.join(directory, `${platform}-${architecture}`);
    const installDirectory = path.join(home, 'bin');
    const plugin = path.join(home, 'custom-docker', 'cli-plugins', 'docker-buildx');
    const stages: string[] = [];
    const downloads: { stage: string; current?: number; total?: number }[] = [];
    const run = async (command: string, args: string[]) => {
      if (command === '/usr/bin/sw_vers') return '14.0';
      if (command === 'docker' && args[0] === 'buildx') {
        if (!fs.existsSync(plugin)) throw new Error('docker buildx not found');
        return 'github.com/docker/buildx v2.3.4';
      }
      if (command.endsWith('/docker-buildx')) return 'github.com/docker/buildx v2.3.4';
      if (command.endsWith('/colima')) return 'colima version v1.2.3';
      return 'version';
    };
    const installer = createColimaInstaller({
      directory: installDirectory, platform, architecture, request, run,
      environment: { HOME: home, DOCKER_CONFIG: path.join(home, 'custom-docker'), PATH: '/nonexistent' }
    });
    const result = await installer.install(({ stage, current, total }) => {
      if (current === undefined) stages.push(stage);
      else downloads.push({ stage, current, total });
    });
    assert.deepEqual(result, { version: 'v1.2.3', buildxVersion: 'v2.3.4', buildxExisting: false });
    assert.equal(fs.readFileSync(path.join(installDirectory, 'colima'), 'utf8'), 'official colima fixture');
    assert.equal(fs.readFileSync(plugin, 'utf8'), 'official buildx fixture');
    assert.equal(fs.readlinkSync(plugin), path.join(installDirectory, 'docker-buildx'));
    assert.equal(fs.statSync(path.join(installDirectory, 'colima')).mode & 0o700, 0o700);
    assert.ok(requests.includes(`https://github.com/abiosoft/colima/releases/download/v1.2.3/${name}`));
    assert.ok(requests.includes(`https://github.com/docker/buildx/releases/download/v2.3.4/buildx-v2.3.4.${buildxPlatform}`));
    assert.deepEqual(stages, ['checking', 'colima', 'buildx', 'verifying']);
    assert.deepEqual(downloads, [
      { stage: 'colima', current: 0, total: 23 },
      { stage: 'colima', current: 9, total: 23 },
      { stage: 'colima', current: 23, total: 23 },
      { stage: 'buildx', current: 0, total: 23 },
      { stage: 'buildx', current: 9, total: 23 },
      { stage: 'buildx', current: 23, total: 23 }
    ]);
    assert.deepEqual(await installer.install(), result);
    assert.equal(fs.readlinkSync(plugin), path.join(installDirectory, 'docker-buildx'));
  }
});

test('only installs QEMU when the default VM needs it on macOS', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-vm-dependencies-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const cases: { name: string; version: string; profile?: string; state?: string; qemu?: string; customHomes?: boolean }[] = [
    { name: 'fresh-vz', version: '14.0' },
    { name: 'existing-vz', version: '14.0', profile: 'vmType: vz\narch: aarch64\n' },
    { name: 'state-overrides-profile', version: '14.0', profile: 'vmType: qemu\narch: x86_64\n', state: 'vmType: vz\narch: aarch64\n' },
    { name: 'qemu-state', version: '14.0', profile: 'vmType: vz\n', state: 'vmType: qemu\narch: aarch64\n', qemu: 'qemu-system-aarch64' },
    { name: 'custom-homes', version: '14.0', profile: 'vmType: vz\n', state: 'vmType: qemu\narch: aarch64\n', qemu: 'qemu-system-aarch64', customHomes: true },
    { name: 'cross-architecture', version: '14.0', profile: 'vmType: vz\narch: x86_64\n', qemu: 'qemu-system-x86_64' },
    { name: 'older-macos', version: '12.7', qemu: 'qemu-system-aarch64' }
  ];
  for (const item of cases) {
    const home = path.join(directory, item.name);
    const configHome = path.join(home, item.customHomes ? 'custom-config' : '.colima');
    const limaHome = item.customHomes ? path.join(home, 'custom-lima') : path.join(configHome, '_lima');
    const files: [string, string | undefined][] = [
      [path.join(configHome, 'default', 'colima.yaml'), item.profile],
      [path.join(limaHome, 'colima', 'colima.yaml'), item.state]
    ];
    for (const [file, text] of files) {
      if (!text) continue;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    let installed = false;
    const calls: string[] = [];
    const run = async (command: string, args: string[]) => {
      calls.push(command);
      if (command === '/usr/bin/sw_vers') return item.version;
      if (command === 'brew') {
        assert.deepEqual(args, ['install', 'qemu']);
        installed = true;
        return '';
      }
      if (command === 'qemu-img' || command.startsWith('qemu-system-')) {
        if (!installed) throw Object.assign(new Error('not found'), { code: 'ENOENT' });
        return 'version';
      }
      if (command === 'docker' && args[0] === 'buildx') return 'github.com/docker/buildx v0.9.0';
      if (command.endsWith('/colima')) return 'colima version v1.2.3';
      return 'version';
    };
    const installer = createColimaInstaller({
      directory: path.join(home, 'bin'), platform: 'darwin', architecture: 'arm64', run,
      environment: { HOME: home, ...(item.customHomes ? { COLIMA_HOME: configHome, LIMA_HOME: limaHome } : {}) },
      request: releaseRequest('colima-Darwin-arm64', '')
    });
    await installer.install();
    assert.equal(calls.includes('brew'), !!item.qemu, item.name);
    assert.equal(calls.some((call) => call.startsWith('qemu-system-')), !!item.qemu, item.name);
    if (item.qemu) assert.ok(calls.includes(item.qemu), item.name);
  }
});

function releaseRequest(colimaName: string, buildxName: string, requests: string[] = []): typeof fetch {
  return async (input) => {
    const url = String(input);
    requests.push(url);
    const isColima = url.includes('/abiosoft/colima/');
    const binary = isColima ? 'official colima fixture' : 'official buildx fixture';
    const name = isColima ? colimaName : buildxName;
    if (url.endsWith('/releases/latest')) {
      return new Response(JSON.stringify({
        tag_name: isColima ? 'v1.2.3' : 'v2.3.4',
        assets: [{
          name, size: Buffer.byteLength(binary),
          digest: `sha256:${createHash('sha256').update(binary).digest('hex')}`
        }]
      }));
    }
    return new Response(binary);
  };
}

test('prepares only the selected runtime and bootstraps Colima without Buildx', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-runtime-dependencies-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const runtime of ['docker', 'containerd'] as const) {
    const colimaHome = path.join(home, runtime, 'colima');
    const directory = path.join(home, runtime, 'bin');
    const requests: string[] = [];
    const commands: [string, ...string[]][] = [];
    const installed = new Set(['lima', 'limactl']);
    if (runtime === 'docker') {
      fs.mkdirSync(path.join(colimaHome, '_templates'), { recursive: true });
      fs.writeFileSync(path.join(colimaHome, '_templates', 'default.yaml'), 'vmType: qemu\narch: x86_64\n');
    }
    const installer = createColimaInstaller({
      directory, platform: 'darwin', architecture: 'arm64', environment: { HOME: home, COLIMA_HOME: colimaHome },
      request: releaseRequest('colima-Darwin-arm64', '', requests),
      run: async (command, args) => {
        commands.push([command, ...args]);
        if (command === '/usr/bin/sw_vers') return '14.0';
        if (command === 'brew') {
          for (const formula of args.slice(1)) {
            if (formula === 'qemu') {
              installed.add('qemu-img');
              installed.add('qemu-system-x86_64');
            } else installed.add(formula);
          }
          return '';
        }
        if (command.endsWith('/colima')) return 'colima version v1.2.3';
        if (!installed.has(command)) throw Object.assign(new Error('not found'), { code: 'ENOENT' });
        return 'version';
      }
    });
    await installer.prepareInstance('work', runtime, runtime === 'containerd', () => {});
    const brew = commands.filter(([command]) => command === 'brew');
    if (runtime === 'docker') assert.deepEqual(brew, [['brew', 'install', 'qemu', 'docker']]);
    if (runtime === 'containerd') {
      assert.deepEqual(brew, []);
      assert.ok(!commands.some(([command]) => ['docker', 'nerdctl'].includes(command)));
      assert.equal(fs.readFileSync(path.join(directory, 'colima'), 'utf8'), 'official colima fixture');
      assert.equal(requests.length, 2);
      assert.ok(requests.every((url) => url.includes('/abiosoft/colima/')));
    } else {
      assert.deepEqual(requests, []);
    }
  }
});

test('preserves managed installations when a release fails verification', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-installer-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const bin = path.join(directory, 'bin');
  const pluginDir = path.join(directory, '.docker', 'cli-plugins');
  fs.mkdirSync(bin);
  fs.mkdirSync(pluginDir, { recursive: true });
  const installed = path.join(bin, 'colima');
  fs.writeFileSync(installed, 'previous version');
  fs.writeFileSync(path.join(bin, 'docker-buildx'), 'previous buildx');
  fs.symlinkSync(path.join(bin, 'docker-buildx'), path.join(pluginDir, 'docker-buildx'));
  const validRequest = releaseRequest('colima-Linux-x86_64', 'buildx-v2.3.4.linux-amd64');
  const request: typeof fetch = async (input, init) => String(input).includes('/docker/buildx/releases/download/')
    ? new Response('incorrect buildx fixture')
    : validRequest(input, init);
  const run = async (command: string, args: string[]) =>
    command === 'docker' && args[0] === 'buildx' ? 'github.com/docker/buildx v1.0.0' :
      command.endsWith('/colima') ? 'colima version v1.2.3' : 'version';
  await assert.rejects(createColimaInstaller({
    directory: bin, platform: 'linux', architecture: 'x64', request, run, environment: { HOME: directory }
  }).install(), /checksum verification|exceeds the expected size/);
  assert.equal(fs.readFileSync(installed, 'utf8'), 'previous version');
  assert.equal(fs.readFileSync(path.join(pluginDir, 'docker-buildx'), 'utf8'), 'previous buildx');
  assert.deepEqual(fs.readdirSync(bin).sort(), ['colima', 'docker-buildx']);
  await assert.rejects(createColimaInstaller({
    directory: bin, platform: 'linux', architecture: 'ia32', request
  }).install(), /Unsupported platform or architecture/);
  await assert.rejects(createColimaInstaller({
    directory: bin, platform: 'linux', architecture: 'x64', run, environment: { HOME: directory },
    request: async () => new Response('', { status: 503 })
  }).install(), /HTTP 503/);
});

test('uses Homebrew for missing dependencies and verifies them after installation', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-installer-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const calls: string[][] = [];
  let installed = false;
  const run = async (command: string, args: string[], env: NodeJS.ProcessEnv) => {
    calls.push([command, ...args]);
    if (command === 'brew') {
      assert.equal(env.NONINTERACTIVE, '1');
      installed = true;
      return '';
    }
    if (!installed && ['lima', 'limactl', 'qemu-img', 'qemu-system-x86_64'].includes(command)) {
      throw Object.assign(new Error('not found'), { code: 'ENOENT' });
    }
    if (command === 'docker' && args[0] === 'buildx') return 'github.com/docker/buildx v0.9.0';
    if (command.endsWith('/colima')) return 'colima version v1.2.3';
    return 'version';
  };
  const installer = createColimaInstaller({
    directory: path.join(directory, 'bin'), platform: 'linux', architecture: 'x64', run,
    environment: { HOME: directory }, request: releaseRequest('colima-Linux-x86_64', '')
  });
  assert.deepEqual(await installer.install(), { version: 'v1.2.3', buildxVersion: 'v0.9.0', buildxExisting: true });
  assert.ok(calls.some((call) => call.join(' ') === 'brew install lima qemu'));
  assert.equal(calls.filter((call) => call[0] === 'limactl').length, 2);
  await assert.rejects(createColimaInstaller({
    directory: path.join(directory, 'other'), platform: 'linux', architecture: 'x64',
    run: async (command) => {
      if (command === 'lima' || command === 'brew') throw Object.assign(new Error('not found'), { code: 'ENOENT' });
      return 'version';
    }
  }).install(), /Homebrew is required.*lima/);
});

test('keeps existing Buildx plugins and refuses to replace a broken plugin', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-installer-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const plugin = path.join(home, '.docker', 'cli-plugins', 'docker-buildx');
  fs.mkdirSync(path.dirname(plugin), { recursive: true });
  fs.writeFileSync(plugin, 'user plugin');
  let broken = false;
  const requests: string[] = [];
  const run = async (command: string, args: string[]) => {
    if (command === 'docker' && args[0] === 'buildx') {
      if (broken) throw new Error('broken plugin');
      return 'github.com/docker/buildx v0.11.0';
    }
    if (command.endsWith('/colima')) return 'colima version v1.2.3';
    return 'version';
  };
  const installer = createColimaInstaller({
    directory: path.join(home, 'bin'), platform: 'linux', architecture: 'x64', run,
    environment: { HOME: home }, request: releaseRequest('colima-Linux-x86_64', '', requests)
  });
  assert.equal((await installer.install()).buildxExisting, true);
  assert.ok(requests.every((url) => !url.includes('docker/buildx')));
  broken = true;
  await assert.rejects(installer.install(), /will not be overwritten.*broken plugin/);
  assert.equal(fs.readFileSync(plugin, 'utf8'), 'user plugin');
});

test('rejects a Buildx plugin shadowed by Docker configuration without replacing Colima', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-installer-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'colima'), 'previous version');
  const plugin = path.join(home, '.docker', 'cli-plugins', 'docker-buildx');
  const run = async (command: string, args: string[]) => {
    if (command === 'docker' && args[0] === 'buildx') {
      if (!fs.existsSync(plugin)) throw new Error('plugin missing');
      return 'github.com/docker/buildx v0.1.0';
    }
    if (command.endsWith('/docker-buildx')) return 'github.com/docker/buildx v2.3.4';
    if (command.endsWith('/colima')) return 'colima version v1.2.3';
    return 'version';
  };
  await assert.rejects(createColimaInstaller({
    directory: bin, platform: 'linux', architecture: 'x64', run, environment: { HOME: home },
    request: releaseRequest('colima-Linux-x86_64', 'buildx-v2.3.4.linux-amd64')
  }).install(), /using Buildx v0.1.0 instead of v2.3.4/);
  assert.equal(fs.readFileSync(path.join(bin, 'colima'), 'utf8'), 'previous version');
});

test('executes and verifies installed binaries through the Docker CLI', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'colima installer process '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const tools = path.join(home, 'tools');
  const config = path.join(home, 'docker config');
  fs.mkdirSync(tools);
  for (const command of ['lima', 'limactl', 'qemu-img', 'qemu-system-x86_64']) {
    fs.writeFileSync(path.join(tools, command), '#!/bin/sh\necho version\n', { mode: 0o700 });
  }
  fs.writeFileSync(path.join(tools, 'docker'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "Docker version"; exit 0; fi
if [ "$1" = "buildx" ] && [ -x "$DOCKER_CONFIG/cli-plugins/docker-buildx" ]; then
  exec "$DOCKER_CONFIG/cli-plugins/docker-buildx" version
fi
exit 1
`, { mode: 0o700 });
  const colima = '#!/bin/sh\necho "colima version v1.2.3"\n';
  const buildx = '#!/bin/sh\necho "github.com/docker/buildx v2.3.4"\n';
  const request: typeof fetch = async (input) => {
    const url = String(input);
    const isColima = url.includes('/abiosoft/colima/');
    const binary = isColima ? colima : buildx;
    if (url.endsWith('/releases/latest')) {
      return new Response(JSON.stringify({
        tag_name: isColima ? 'v1.2.3' : 'v2.3.4',
        assets: [{
          name: isColima ? 'colima-Linux-x86_64' : 'buildx-v2.3.4.linux-amd64',
          size: Buffer.byteLength(binary), digest: `sha256:${createHash('sha256').update(binary).digest('hex')}`
        }]
      }));
    }
    return new Response(binary);
  };
  const result = await createColimaInstaller({
    directory: path.join(home, 'app bin'), platform: 'linux', architecture: 'x64', request,
    environment: { HOME: home, DOCKER_CONFIG: config, PATH: tools }
  }).install();
  assert.deepEqual(result, { version: 'v1.2.3', buildxVersion: 'v2.3.4', buildxExisting: false });
  assert.equal(fs.readFileSync(path.join(config, 'cli-plugins', 'docker-buildx'), 'utf8'), buildx);
});

test('prefers the app-managed binary after installation and otherwise uses PATH', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-managed-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const managedExecutable = path.join(directory, 'colima');
  const colima = createColima({ executable, managedExecutable, environment });
  assert.equal((await colima.snapshot()).version, 'colima version v0.10.3');
  fs.writeFileSync(managedExecutable, '#!/bin/sh\nif [ "$1" = version ]; then echo "colima version managed"; fi\n', { mode: 0o700 });
  assert.equal((await colima.snapshot()).version, 'colima version managed');
});
