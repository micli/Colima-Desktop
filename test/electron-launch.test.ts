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
const { bundleVisualStudioRuntime, linuxDesktopEntry, macSigningOptions, packageOptions, validatePlatform, writeLinuxDesktopEntry }: {
  linuxDesktopEntry(directory: string): string;
  macSigningOptions(environment: NodeJS.ProcessEnv): {
    osxSign?: { identity: string; keychain?: string; continueOnError: boolean };
    osxNotarize?: { keychainProfile: string; keychain?: string };
  };
  packageOptions(platform: string, output: string, environment?: NodeJS.ProcessEnv): {
    icon?: string;
    platform: string;
    ignore: RegExp[];
    osxSign?: { identity: string; continueOnError: boolean };
    osxNotarize?: { keychainProfile: string };
  };
  validatePlatform(platform: string, host?: string): void;
  writeLinuxDesktopEntry(directory: string): void;
  bundleVisualStudioRuntime(directory: string, options?: { required?: boolean; roots?: string[]; arch?: string }): string[];
} =
  require(path.join(root, 'scripts', 'package-app.cjs'));
const { findRun, packageAll, packageSelection }: {
  findRun(runs: { displayTitle: string; headSha: string; databaseId: number }[], requestId: string, commit: string): number | undefined;
  packageAll(args: string[], run: (program: string, args: string[], capture?: boolean) => string, release: string): void;
  packageSelection(args: string[]): { signMacos: boolean; platforms: string };
} = require(path.join(root, 'scripts', 'package-all.cjs'));
const { createDmg }: {
  createDmg(app: string, output: string, environment?: NodeJS.ProcessEnv,
    run?: (program: string, args: string[], capture?: boolean) => string): void;
} = require(path.join(root, 'scripts', 'create-dmg.cjs'));

test('packaging selects the native icon for each supported platform', () => {
  assert.equal(packageOptions('darwin', '/tmp/output', {}).icon, path.join(root, 'src', 'assets', 'icon-macos.icns'));
  assert.equal(packageOptions('win32', '/tmp/output').icon, path.join(root, 'src', 'assets', 'icon-windows.ico'));
  assert.equal(packageOptions('linux', '/tmp/output').icon, undefined);
  assert.equal(packageOptions('linux', '/tmp/output').ignore[0]?.test('/LICENSE'), false);
  assert.throws(() => packageOptions('freebsd', '/tmp/output'), /Unsupported packaging platform/);
});

test('packaging rejects a target that differs from the native host', () => {
  assert.doesNotThrow(() => validatePlatform('darwin', 'darwin'));
  assert.throws(() => validatePlatform('linux', 'darwin'), /requires a linux host/);
  assert.throws(() => validatePlatform('other', 'darwin'), /Unsupported packaging platform/);
});

test('macOS release signing requires both a Developer ID identity and a notary profile', () => {
  assert.deepEqual(macSigningOptions({}), {});
  assert.throws(() => macSigningOptions({ COLIMA_MAC_SIGN_IDENTITY: '', COLIMA_MAC_NOTARY_PROFILE: '' }), /Set both/);
  assert.throws(() => macSigningOptions({ COLIMA_MAC_SIGN_IDENTITY: 'Developer ID Application: Example (TEAM)' }), /Set both/);
  assert.throws(() => macSigningOptions({ COLIMA_MAC_NOTARY_PROFILE: 'notary' }), /Set both/);
  assert.throws(() => macSigningOptions({
    COLIMA_MAC_SIGN_IDENTITY: 'Apple Development: Example (TEAM)', COLIMA_MAC_NOTARY_PROFILE: 'notary'
  }), /Developer ID Application/);
  const options = macSigningOptions({
    COLIMA_MAC_SIGN_IDENTITY: 'Developer ID Application: Example (TEAM)',
    COLIMA_MAC_NOTARY_PROFILE: 'notary',
    COLIMA_MAC_KEYCHAIN: '/tmp/signing.keychain-db'
  });
  assert.equal(options.osxSign?.identity, 'Developer ID Application: Example (TEAM)');
  assert.equal(options.osxSign?.continueOnError, false);
  assert.equal(options.osxSign?.keychain, '/tmp/signing.keychain-db');
  assert.deepEqual(options.osxNotarize, { keychainProfile: 'notary', keychain: '/tmp/signing.keychain-db' });
  const packageConfig = packageOptions('darwin', '/tmp/output', {
    COLIMA_MAC_SIGN_IDENTITY: 'Developer ID Application: Example (TEAM)', COLIMA_MAC_NOTARY_PROFILE: 'notary'
  });
  assert.equal(packageConfig.osxSign?.identity, 'Developer ID Application: Example (TEAM)');
  assert.equal(packageConfig.osxSign?.continueOnError, false);
  assert.equal(packageConfig.osxNotarize?.keychainProfile, 'notary');
});

test('macOS disk image fails when notarization is rejected', {
  skip: process.platform === 'win32' ? 'requires POSIX symlinks' : false
}, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-dmg-signing-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const calls: string[][] = [];
  const run = (program: string, args: string[]): string => {
    calls.push([program, ...args]);
    return args[0] === 'notarytool' ? '{"status":"Invalid","id":"fixture"}' : '';
  };
  assert.throws(() => createDmg(directory, path.join(directory, 'output.dmg'), {
    COLIMA_MAC_SIGN_IDENTITY: 'Developer ID Application: Example (TEAM)',
    COLIMA_MAC_NOTARY_PROFILE: 'notary', COLIMA_MAC_KEYCHAIN: '/tmp/signing.keychain-db'
  }, run), /notarization failed: Invalid/);
  assert.ok(calls.some((call) => call[0] === '/usr/bin/codesign' && call.includes('--timestamp')));
  assert.ok(calls.some((call) => call.includes('--keychain-profile') && call.includes('--wait')));
  assert.ok(!calls.some((call) => call.includes('staple')));
});

test('macOS disk image is signed and stapled after notarization', {
  skip: process.platform === 'win32' ? 'requires POSIX symlinks' : false
}, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-dmg-signing-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const calls: string[][] = [];
  createDmg(directory, path.join(directory, 'output.dmg'), {
    COLIMA_MAC_SIGN_IDENTITY: 'Developer ID Application: Example (TEAM)',
    COLIMA_MAC_NOTARY_PROFILE: 'notary', COLIMA_MAC_KEYCHAIN: '/tmp/signing.keychain-db'
  }, (program, args) => {
    calls.push([program, ...args]);
    return args[0] === 'notarytool' ? '{"status":"Accepted","id":"fixture"}' : '';
  });
  assert.ok(calls.some((call) => call.includes('--sign') && call.includes('--timestamp')));
  assert.ok(calls.some((call) => call.includes('staple')));
  assert.ok(calls.some((call) => call.includes('validate')));
  assert.ok(calls.some((call) => call.includes('--verify')));
});

test('macOS disk image contains the app and Applications shortcut', {
  skip: process.platform !== 'darwin' ? 'requires macOS' : false
}, (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-dmg-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const app = path.join(directory, 'fixture.app');
  const mount = path.join(directory, 'mount');
  const image = path.join(directory, 'fixture.dmg');
  fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Contents', 'fixture'), 'test');
  fs.mkdirSync(mount);
  createDmg(app, image, {});
  const modernDiskutil = Number(os.release().split('.')[0]) >= 25;
  const tool = modernDiskutil ? '/usr/sbin/diskutil' : '/usr/bin/hdiutil';
  const args = modernDiskutil ? ['image', 'attach', '--nobrowse', '--readOnly', '--mountPoint', mount, image]
    : ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, image];
  execFileSync(tool, args);
  try {
    assert.equal(fs.readFileSync(path.join(mount, 'Colima Desktop.app', 'Contents', 'fixture'), 'utf8'), 'test');
    assert.equal(fs.readlinkSync(path.join(mount, 'Applications')), '/Applications');
  } finally {
    execFileSync('/usr/sbin/diskutil', ['eject', mount]);
  }
});

test('all-platform packaging selects only the requested workflow and commit', () => {
  const runs = [
    { displayTitle: 'Package another-request', headSha: 'abc', databaseId: 1 },
    { displayTitle: 'Package this-request', headSha: 'abc', databaseId: 2 }
  ];
  assert.equal(findRun(runs, 'this-request', 'abc'), 2);
  assert.equal(findRun(runs, 'missing', 'abc'), undefined);
  assert.throws(() => findRun(runs, 'this-request', 'different'), /different commit/);
  assert.throws(() => findRun([...runs, runs[1]!], 'this-request', 'abc'), /Multiple workflows/);
});

test('all-platform packaging dispatches, waits for, and downloads the matching run', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-package-all-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const calls: string[][] = [];
  let requestId = '';
  const run = (program: string, args: string[]): string => {
    calls.push([program, ...args]);
    if (program === 'git' && args[0] === 'status') return '';
    if (program === 'git' && args[0] === 'branch') return 'feature/test\n';
    if (program === 'git' && args[0] === 'rev-parse') return 'abc\n';
    if (program === 'gh' && args[0] === 'api') return 'abc\n';
    if (program === 'gh' && args[0] === 'workflow') {
      requestId = args.find((arg) => arg.startsWith('request_id='))!.slice('request_id='.length);
      assert.ok(args.includes('sign_macos=true'));
      assert.ok(args.includes('platforms=all'));
      return '';
    }
    if (program === 'gh' && args[0] === 'run' && args[1] === 'list') {
      return JSON.stringify([{ displayTitle: `Package ${requestId}`, headSha: 'abc', databaseId: 123 }]);
    }
    if (program === 'gh' && args[0] === 'run' && ['watch', 'download'].includes(args[1]!)) return '';
    throw new Error(`Unexpected command: ${program} ${args.join(' ')}`);
  };
  packageAll(['--sign-macos'], run, directory);
  assert.ok(calls.some((call) => call.includes('repos/{owner}/{repo}/commits/feature%2Ftest')));
  assert.ok(calls.some((call) => call.join(' ') === 'gh run watch 123 --exit-status'));
  assert.ok(calls.some((call) => call.join(' ') === `gh run download 123 --dir ${path.join(directory, 'github-123')}`));
});

test('Windows packaging can be dispatched without the other platforms', (t) => {
  assert.deepEqual(packageSelection(['--windows']), { signMacos: false, platforms: 'windows' });
  assert.throws(() => packageSelection(['--windows', '--sign-macos']), /Usage/);
  assert.throws(() => packageSelection(['--linux']), /Usage/);
  const release = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-package-windows-'));
  t.after(() => fs.rmSync(release, { recursive: true, force: true }));
  const calls: string[][] = [];
  packageAll(['--windows'], (program, args) => {
    calls.push([program, ...args]);
    if (program === 'git' && args[0] === 'status') return '';
    if (program === 'git' && args[0] === 'branch') return 'feature/windows\n';
    if (program === 'git' && args[0] === 'rev-parse') return 'abc\n';
    if (program === 'gh' && args[0] === 'api') return 'abc\n';
    if (program === 'gh' && args[0] === 'workflow') {
      assert.ok(args.includes('sign_macos=false'));
      assert.ok(args.includes('platforms=windows'));
      return '';
    }
    if (program === 'gh' && args[0] === 'run' && args[1] === 'list') {
      const requestId = calls.flat().find((arg) => arg.startsWith('request_id='))!.slice('request_id='.length);
      return JSON.stringify([{ displayTitle: `Package ${requestId}`, headSha: 'abc', databaseId: 77 }]);
    }
    if (program === 'gh' && args[0] === 'run') return '';
    throw new Error(`Unexpected command: ${program} ${args.join(' ')}`);
  }, release);
  assert.ok(calls.some((call) => call.join(' ') === 'gh run watch 77 --exit-status'));
});

test('Windows packaging copies the newest Visual Studio runtime beside the app', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-windows-runtime-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const older = path.join(directory, 'MSVC', '14.30.30704', 'x64', 'Microsoft.VC143.CRT');
  const newer = path.join(directory, 'MSVC', '14.44.35207', 'x64', 'Microsoft.VC143.CRT');
  const arm = path.join(directory, 'MSVC', '14.50.0', 'arm64', 'Microsoft.VC143.CRT');
  fs.mkdirSync(older, { recursive: true });
  fs.mkdirSync(newer, { recursive: true });
  fs.mkdirSync(arm, { recursive: true });
  for (const name of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'msvcp140_1.dll', 'notes.txt']) {
    fs.writeFileSync(path.join(older, name), 'old');
    fs.writeFileSync(path.join(newer, name), 'new');
    fs.writeFileSync(path.join(arm, name), 'arm');
  }
  const app = path.join(directory, 'app');
  fs.mkdirSync(app);
  assert.deepEqual(bundleVisualStudioRuntime(app, { required: true, roots: [directory], arch: 'x64' }), [
    'msvcp140.dll', 'msvcp140_1.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'
  ]);
  assert.equal(fs.readFileSync(path.join(app, 'vcruntime140.dll'), 'utf8'), 'new');
  assert.equal(fs.existsSync(path.join(app, 'notes.txt')), false);
  const incomplete = path.join(directory, 'incomplete-app');
  fs.mkdirSync(incomplete);
  fs.rmSync(path.join(newer, 'vcruntime140_1.dll'));
  assert.throws(() => bundleVisualStudioRuntime(incomplete, { required: true, roots: [directory], arch: 'x64' }), /incomplete/);
  assert.deepEqual(bundleVisualStudioRuntime(app, { roots: [path.join(directory, 'missing')], arch: 'x64' }), []);
  assert.throws(() => bundleVisualStudioRuntime(app, { required: true, roots: [path.join(directory, 'missing')], arch: 'x64' }), /was not found/);
  assert.throws(() => bundleVisualStudioRuntime(app, { roots: [directory], arch: 'ia32' }), /Unsupported Windows runtime architecture/);
});

test('all-platform packaging stops before dispatching uncommitted or unpushed changes', () => {
  assert.throws(() => packageAll([], () => ' M file\n', '/unused'), /local changes/);
  const calls: string[][] = [];
  const run = (program: string, args: string[]): string => {
    calls.push([program, ...args]);
    if (args[0] === 'status') return '';
    if (args[0] === 'branch') return 'main';
    if (args[0] === 'rev-parse') return 'local';
    if (args[0] === 'api') return 'remote';
    throw new Error('The workflow must not be dispatched');
  };
  assert.throws(() => packageAll([], run, '/unused'), /Push branch main/);
  assert.ok(!calls.some((call) => call[1] === 'workflow'));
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
