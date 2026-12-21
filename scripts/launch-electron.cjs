// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const { spawn, execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const macIcon = path.join(root, 'src', 'assets', 'icon-macos.icns');
const defaultCache = path.join(root, '.cache', 'electron-runtime');

function prepareMacRuntime(cacheRoot = defaultCache, executable = require('electron')) {
  const source = path.resolve(path.dirname(executable), '..', '..');
  const plist = path.join(source, 'Contents', 'Info.plist');
  const stats = fs.statSync(executable);
  const hash = createHash('sha256')
    .update(fs.readFileSync(macIcon))
    .update(fs.readFileSync(plist))
    .update(fs.readFileSync(__filename))
    .update(`${source}:${stats.size}:${stats.mtimeMs}:${process.arch}`)
    .digest('hex').slice(0, 24);
  const directory = path.join(cacheRoot, hash);
  const bundle = path.join(directory, 'Colima Desktop.app');
  const runtime = path.join(bundle, 'Contents', 'MacOS', path.basename(executable));
  const cachedIcon = path.join(bundle, 'Contents', 'Resources', 'colima-desktop.icns');
  function verifyCachedRuntime() {
    if (!fs.existsSync(runtime) || !fs.readFileSync(cachedIcon).equals(fs.readFileSync(macIcon))) {
      throw new Error(`The cached Electron runtime is incomplete or has an invalid icon: ${directory}`);
    }
  }
  if (fs.existsSync(directory)) {
    verifyCachedRuntime();
    return runtime;
  }

  fs.mkdirSync(cacheRoot, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(cacheRoot, '.runtime-'));
  const target = path.join(temporary, 'Colima Desktop.app');
  try {
    fs.cpSync(source, target, { recursive: true, verbatimSymlinks: true, errorOnExist: true });
    const targetPlist = path.join(target, 'Contents', 'Info.plist');
    fs.copyFileSync(macIcon, path.join(target, 'Contents', 'Resources', 'colima-desktop.icns'));
    for (const [key, value] of [
      ['CFBundleIconFile', 'colima-desktop.icns'],
      ['CFBundleIdentifier', 'io.github.micli.colimadesktop.dev'],
      ['CFBundleName', 'Colima Desktop'],
      ['CFBundleDisplayName', 'Colima Desktop']
    ]) {
      execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, targetPlist], { stdio: 'pipe' });
    }
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', target], { stdio: 'pipe' });
    try {
      fs.renameSync(temporary, directory);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
      verifyCachedRuntime();
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  return runtime;
}

function launch(mode, args = []) {
  if (mode !== 'dev' && mode !== 'start') throw new Error('Expected "dev" or "start"');
  const env = { ...process.env };
  const executable = process.platform === 'darwin' ? prepareMacRuntime() : require('electron');
  if (process.platform === 'darwin') {
    env.ELECTRON_EXEC_PATH = executable;
    env.COLIMA_DESKTOP_BRANDED_RUNTIME = '1';
  }
  const command = mode === 'dev' ? process.execPath : executable;
  const arguments_ = mode === 'dev'
    ? [path.join(path.dirname(require.resolve('electron-vite/package.json')), 'bin', 'electron-vite.js'), 'dev', ...args]
    : ['.', ...args];
  const child = spawn(command, arguments_, { cwd: root, env, stdio: 'inherit', windowsHide: false });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    });
  }
  child.once('error', (error) => {
    console.error('Unable to launch Colima Desktop:', error);
    process.exitCode = 1;
  });
  child.once('exit', (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}

if (require.main === module) {
  try {
    launch(process.argv[2], process.argv.slice(3));
  } catch (error) {
    console.error('Unable to prepare Colima Desktop:', error);
    process.exitCode = 1;
  }
}

module.exports = { prepareMacRuntime };
