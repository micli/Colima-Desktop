// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createColimaInstaller } from '../src/main/services/colimaInstaller';

function guestCommand(args: string[]): string[] {
  const separator = args.indexOf('--');
  return separator === -1 ? [] : args.slice(separator + 1);
}

function commandAt(args: string[], index: number): string {
  const value = args[index];
  if (value === undefined) throw new Error(`Missing argument ${index}`);
  return value;
}

function windowsStagingDirectory(prefix: string): string {
  return process.platform === 'win32'
    ? fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    : fs.mkdtempSync(`C:\\temp\\${prefix}`);
}

test('Windows installation uses WSL instead of Homebrew and installs Linux releases', async (t) => {
  const parent = windowsStagingDirectory('colima-windows-installer-');
  const directory = path.join(parent, 'bin');
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const calls: string[][] = [];
  const downloads: string[] = [];
  let ready = false;
  const present = new Set<string>();
  const run = async (command: string, args: string[]) => {
    calls.push([command, ...args]);
    assert.notEqual(command, 'brew');
    if (args[0] === '--list') return '  NAME STATE VERSION\n* Ubuntu-26.04 Running 2\n';
    if (args[0] === '--install') {
      ready = true;
      return '';
    }
    const guest = guestCommand(args);
    const name = guest[0];
    if (name === 'true') {
      if (!ready) throw new Error('There is no distribution with the supplied name.');
      return '';
    }
    if (name === 'sh') {
      const script = commandAt(guest, 2);
      assert.match(script, /apt-get install/);
      assert.match(script, /qemu-system-x86 qemu-utils ovmf docker.io docker-buildx/);
      assert.match(script, /systemctl disable --now docker.socket/);
      present.add('qemu-system-x86_64');
      present.add('qemu-img');
      present.add('firmware');
      present.add('docker');
      present.add('buildx');
      return '';
    }
    if (name === 'tar') {
      present.add('lima');
      present.add('limactl');
      return '';
    }
    if (name === 'install') {
      assert.equal(guest.at(-1), '/usr/local/bin/colima');
      present.add('colima');
      return '';
    }
    if (!name) return missing('command');
    if (name === 'colima') return present.has('colima') ? 'colima version v1.2.3' : missing(name);
    if (name === 'docker' && guest[1] === 'buildx') {
      return present.has('buildx') ? 'github.com/docker/buildx v0.30.1' : missing('docker');
    }
    if (name === 'test') return present.has('firmware') ? '' : missing('test');
    if (!present.has(name)) return missing(name);
    return 'version';
  };
  const stages: string[] = [];
  const result = await createColimaInstaller({
    directory, platform: 'win32', architecture: 'x64', run, environment: { HOME: directory },
    download: async (repository, assetName, destination) => {
      const name = assetName(repository === 'lima-vm/lima' ? 'v2.3.2' : 'v1.2.3');
      downloads.push(`${repository}:${name}`);
      fs.writeFileSync(destination, name);
      return repository === 'lima-vm/lima' ? 'v2.3.2' : 'v1.2.3';
    }
  }).install((progress) => { if (!stages.includes(progress.stage)) stages.push(progress.stage); });

  assert.deepEqual(result, { version: 'v1.2.3', buildxVersion: 'v0.30.1', buildxExisting: false });
  assert.deepEqual(downloads, [
    'lima-vm/lima:lima-2.3.2-Linux-x86_64.tar.gz',
    'abiosoft/colima:colima-Linux-x86_64'
  ]);
  assert.ok(calls.some((call) => call[1] === '--install' && call[2] === 'Ubuntu-26.04' && call[3] === '--no-launch'));
  assert.deepEqual(stages, ['checking', 'dependencies', 'colima', 'buildx', 'verifying']);
  assert.equal(fs.existsSync(path.join(directory, 'colima')), false);
});

test('Windows installation accepts Ubuntu Buildx versions without a v prefix', async (t) => {
  const directory = windowsStagingDirectory('colima-windows-buildx-');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const present = new Set(['qemu-system-x86_64', 'qemu-img', 'firmware', 'docker', 'lima', 'limactl']);
  const run = async (_command: string, args: string[]) => {
    if (args[0] === '--list') return '* Ubuntu Running 2';
    const guest = guestCommand(args);
    const name = guest[0];
    if (name === 'true' || name === 'install') {
      if (name === 'install') present.add('colima');
      return '';
    }
    if (name === 'colima') return present.has('colima') ? 'colima version v1.2.3' : missing(name);
    if (name === 'docker' && guest[1] === 'buildx') return 'github.com/docker/buildx 0.30.1 0.30.1-0ubuntu1';
    if (name === 'test') return '';
    if (name && present.has(name)) return 'version';
    return missing(name ?? 'command');
  };
  const result = await createColimaInstaller({
    directory, platform: 'win32', architecture: 'x64', run, environment: { HOME: directory },
    download: async (_repository, _assetName, destination) => {
      fs.writeFileSync(destination, 'colima');
      return 'v1.2.3';
    }
  }).install();
  assert.equal(result.buildxVersion, 'v0.30.1');
  assert.equal(result.buildxExisting, true);
});

test('Windows preparation keeps an existing guest and does not install Docker for containerd', async () => {
  const calls: string[][] = [];
  const present = new Set(['qemu-system-x86_64', 'qemu-img', 'firmware', 'lima', 'limactl']);
  const run = async (_command: string, args: string[]) => {
    calls.push(args);
    if (args[0] === '--list') return '* Ubuntu Running 2';
    const name = guestCommand(args)[0];
    if (name === 'true' || (name !== undefined && present.has(name))) return 'version';
    if (name === 'test') return '';
    throw Object.assign(new Error(`${name ?? 'command'} not found`), { code: 'ENOENT' });
  };
  await createColimaInstaller({
    directory: os.tmpdir(), platform: 'win32', architecture: 'x64', run,
    download: async () => { throw new Error('download was not required'); }
  }).prepareInstance('dev', 'containerd', false, () => {});
  assert.equal(calls.some((args) => args.includes('apt-get') || commandAt(args, 0) === '--install'), false);
  assert.equal(calls.some((args) => guestCommand(args)[0] === 'docker'), false);
});

test('Windows installation reports a missing WSL command without using Homebrew', async () => {
  await assert.rejects(createColimaInstaller({
    directory: os.tmpdir(), platform: 'win32', architecture: 'arm64',
    run: async () => { throw Object.assign(new Error('not found'), { code: 'ENOENT' }); },
    download: async () => 'v1.2.3'
  }).install(), /WSL is required/);
  assert.throws(() => createColimaInstaller({
    directory: os.tmpdir(), platform: 'win32', architecture: 'ia32', download: async () => 'v1.2.3'
  }), /Unsupported platform or architecture: win32\/ia32/);
});

function missing(command: string): never {
  throw new Error(`${command} not found`);
}
