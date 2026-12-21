// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const desktopName = 'io.github.micli.colimadesktop.desktop';

function linuxDesktopEntry(directory) {
  const executable = path.join(directory, 'colima-desktop');
  if (/[=\r\n]/.test(executable)) throw new Error('The Linux application path cannot contain = or a line break');
  const quoted = executable.replace(/\\/g, '\\\\\\\\').replace(/["`$]/g, '\\\\$&').replace(/%/g, '%%');
  const icon = path.join(directory, 'colima-desktop.png').replace(/\\/g, '\\\\');
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Colima Desktop',
    `Exec="${quoted}"`,
    `Icon=${icon}`,
    'StartupWMClass=io.github.micli.colimadesktop',
    'Terminal=false',
    'Categories=Development;Utility;',
    ''
  ].join('\n');
}

function packageOptions(platform, output) {
  if (!['darwin', 'linux', 'win32'].includes(platform)) {
    throw new Error(`Unsupported packaging platform: ${platform}`);
  }
  return {
    dir: root,
    out: output,
    name: 'Colima Desktop',
    executableName: 'colima-desktop',
    appBundleId: 'io.github.micli.colimadesktop',
    platform,
    arch: process.arch,
    icon: platform === 'darwin'
      ? path.join(root, 'src', 'assets', 'icon-macos.icns')
      : platform === 'win32'
        ? path.join(root, 'src', 'assets', 'icon-windows.ico')
        : undefined,
    asar: false,
    prune: true,
    ignore: [/^\/(?!out(?:\/|$)|package\.json$|LICENSE$|node_modules(?:\/|$))/]
  };
}

function writeLinuxDesktopEntry(directory) {
  const entry = linuxDesktopEntry(directory);
  fs.copyFileSync(path.join(root, 'src', 'assets', 'icon.png'), path.join(directory, 'colima-desktop.png'));
  fs.writeFileSync(path.join(directory, desktopName), entry, { mode: 0o644 });
}

async function packageApp() {
  if (!['darwin', 'linux', 'win32'].includes(process.platform)) {
    throw new Error(`Unsupported packaging platform: ${process.platform}`);
  }
  const release = path.join(root, 'release');
  fs.mkdirSync(release, { recursive: true });
  const output = fs.mkdtempSync(path.join(release, 'build-'));
  try {
    const { packager } = await import('@electron/packager');
    const paths = await packager(packageOptions(process.platform, output));
    const directory = paths[0];
    if (!directory) throw new Error('Electron Packager did not produce an application');
    if (process.platform === 'darwin') {
      execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', path.join(directory, 'Colima Desktop.app')], { stdio: 'pipe' });
    } else if (process.platform === 'linux') {
      writeLinuxDesktopEntry(directory);
    }
    console.log(`Packaged application: ${directory}`);
  } catch (error) {
    fs.rmSync(output, { recursive: true, force: true });
    throw error;
  }
}

if (require.main === module) {
  packageApp().catch((error) => {
    console.error('Unable to package Colima Desktop:', error);
    process.exitCode = 1;
  });
}

module.exports = { linuxDesktopEntry, packageOptions, writeLinuxDesktopEntry };
