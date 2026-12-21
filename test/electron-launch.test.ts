// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = process.env.COLIMA_TEST_ROOT || path.resolve(__dirname, '../../..');
const { prepareMacRuntime }: { prepareMacRuntime(cacheRoot: string, executable?: string): string } =
  require(path.join(root, 'scripts', 'launch-electron.cjs'));
const { linuxDesktopEntry, packageOptions, writeLinuxDesktopEntry }: {
  linuxDesktopEntry(directory: string): string;
  packageOptions(platform: string, output: string): { icon?: string; platform: string; ignore: RegExp[] };
  writeLinuxDesktopEntry(directory: string): void;
} =
  require(path.join(root, 'scripts', 'package-app.cjs'));

test('packaging selects the native icon for each supported platform', () => {
  assert.equal(packageOptions('darwin', '/tmp/output').icon, path.join(root, 'src', 'assets', 'icon-macos.icns'));
  assert.equal(packageOptions('win32', '/tmp/output').icon, path.join(root, 'src', 'assets', 'icon-windows.ico'));
  assert.equal(packageOptions('linux', '/tmp/output').icon, undefined);
  assert.equal(packageOptions('linux', '/tmp/output').ignore[0]?.test('/LICENSE'), false);
  assert.throws(() => packageOptions('freebsd', '/tmp/output'), /Unsupported packaging platform/);
});

test('Windows icon contains usable multi-resolution images', () => {
  const icon = fs.readFileSync(path.join(root, 'src', 'assets', 'icon-windows.ico'));
  assert.equal(icon.readUInt16LE(0), 0);
  assert.equal(icon.readUInt16LE(2), 1);
  const count = icon.readUInt16LE(4);
  const sizes: number[] = [];
  for (let index = 0; index < count; index++) {
    const offset = 6 + index * 16;
    sizes.push(icon.readUInt8(offset) || 256);
    const length = icon.readUInt32LE(offset + 8);
    const position = icon.readUInt32LE(offset + 12);
    assert.ok(length > 0 && position + length <= icon.length);
  }
  assert.ok(sizes.includes(16) && sizes.includes(32) && sizes.includes(256));
});

test('Linux desktop entry uses the packaged executable and icon', {
  skip: process.platform === 'win32' ? 'Linux paths use POSIX separators' : false
}, (t) => {
  const entry = linuxDesktopEntry('/opt/Colima Desktop 100%');
  assert.match(entry, /Exec="\/opt\/Colima Desktop 100%%\/colima-desktop"/);
  assert.match(entry, /Icon=\/opt\/Colima Desktop 100%\/colima-desktop\.png/);
  assert.match(entry, /StartupWMClass=io\.github\.micli\.colimadesktop/);
  assert.throws(() => linuxDesktopEntry('/opt/invalid=path'), /cannot contain/);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-desktop-entry-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  writeLinuxDesktopEntry(directory);
  assert.equal(fs.readFileSync(path.join(directory, 'io.github.micli.colimadesktop.desktop'), 'utf8'), linuxDesktopEntry(directory));
  assert.deepEqual(fs.readFileSync(path.join(directory, 'colima-desktop.png')), fs.readFileSync(path.join(root, 'src', 'assets', 'icon.png')));
});

test('macOS runtime has the native icon before launch and leaves Electron untouched', {
  skip: process.platform !== 'darwin' ? 'requires macOS' : false,
  timeout: 120_000
}, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-runtime-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const original: string = require('electron');
  const sourceBundle = path.resolve(path.dirname(original), '../..');
  const originalIcon = path.join(sourceBundle, 'Contents', 'Resources', 'electron.icns');
  const originalBytes = fs.readFileSync(originalIcon);
  const executable = prepareMacRuntime(directory, original);
  const bundle = path.resolve(path.dirname(executable), '../..');
  const plist = path.join(bundle, 'Contents', 'Info.plist');
  assert.notEqual(bundle, sourceBundle);
  assert.equal(execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIconFile', plist], { encoding: 'utf8' }).trim(), 'colima-desktop.icns');
  assert.deepEqual(fs.readFileSync(path.join(bundle, 'Contents', 'Resources', 'colima-desktop.icns')),
    fs.readFileSync(path.join(root, 'src', 'assets', 'icon-macos.icns')));
  assert.deepEqual(fs.readFileSync(originalIcon), originalBytes);
  assert.equal(prepareMacRuntime(directory, original), executable);
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  fs.writeFileSync(path.join(bundle, 'Contents', 'Resources', 'colima-desktop.icns'), 'invalid');
  assert.throws(() => prepareMacRuntime(directory, original), /invalid icon/);
});

test('simultaneous macOS launches share a complete runtime cache', {
  skip: process.platform !== 'darwin' ? 'requires macOS' : false,
  timeout: 120_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-runtime-race-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const script = path.join(root, 'scripts', 'launch-electron.cjs');
  function prepare(): Promise<string> {
    const child = spawn(process.execPath, [
      '-e',
      'process.stdout.write(require(process.argv[1]).prepareMacRuntime(process.argv[2]))',
      script,
      directory
    ], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let errors = '';
    child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
    child.stderr.on('data', (data: Buffer) => { errors += data.toString(); });
    return new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => code === 0 ? resolve(output) : reject(new Error(errors)));
    });
  }
  const [first, second] = await Promise.all([prepare(), prepare()]);
  assert.equal(first, second);
  assert.ok(fs.existsSync(first));
  assert.equal(fs.readdirSync(directory).length, 1);
});

test('macOS launcher keeps the native icon through startup and quit', {
  skip: process.platform !== 'darwin' || process.env.COLIMA_DESKTOP_E2E !== '1'
    ? 'requires macOS and COLIMA_DESKTOP_E2E=1' : false,
  timeout: 120_000
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-launch-test-'));
  const report = path.join(directory, 'report.json');
  const observer = path.join(root, 'test', 'fixtures', 'branded-launch-observer.cjs');
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: directory,
    COLIMA_TEST_HOME: directory,
    COLIMA_HOME: path.join(directory, 'colima'),
    COLIMA_TEST_REPORT: report,
    FAKE_COLIMA_LIST: '{"name":"default","status":"Stopped","cpus":2}\n',
    PATH: `${path.join(root, 'test', 'fixtures')}${path.delimiter}${process.env.PATH}`,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${JSON.stringify(observer)}`].filter(Boolean).join(' ')
  };
  delete environment.FAKE_COLIMA_ERROR;
  delete environment.FAKE_COLIMA_LOG;
  const child = spawn(process.execPath, [
    path.join(root, 'scripts', 'launch-electron.cjs'), 'start',
    `--user-data-dir=${path.join(directory, 'profile')}`
  ], { cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  child.stderr.on('data', (data: Buffer) => { output += data.toString(); });
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code));
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exit;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  assert.equal(await exit, 0, output);
  const result: { executable: string; dockOverrides: number; brandedRuntime: string; appName: string } =
    JSON.parse(fs.readFileSync(report, 'utf8'));
  assert.match(result.executable, /Colima Desktop\.app\/Contents\/MacOS\/Electron$/);
  assert.equal(result.brandedRuntime, '1');
  assert.equal(result.dockOverrides, 0);
  assert.equal(result.appName, 'colima-desktop');
});
