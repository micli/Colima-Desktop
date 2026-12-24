// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const desktopName = 'io.github.micli.colimadesktop.desktop';

function validatePlatform(platform, host = process.platform) {
  if (!['darwin', 'linux', 'win32'].includes(platform)) {
    throw new Error(`Unsupported packaging platform: ${platform}`);
  }
  if (platform !== host) {
    throw new Error(`Packaging for ${platform} requires a ${platform} host; current host is ${host}`);
  }
}

function macSigningOptions(environment) {
  const identity = environment.COLIMA_MAC_SIGN_IDENTITY?.trim();
  const keychainProfile = environment.COLIMA_MAC_NOTARY_PROFILE?.trim();
  const keychain = environment.COLIMA_MAC_KEYCHAIN?.trim();
  const configured = ['COLIMA_MAC_SIGN_IDENTITY', 'COLIMA_MAC_NOTARY_PROFILE', 'COLIMA_MAC_KEYCHAIN']
    .some((key) => environment[key] !== undefined);
  if (!configured) return {};
  if (!identity || !keychainProfile) {
    throw new Error('Set both COLIMA_MAC_SIGN_IDENTITY and COLIMA_MAC_NOTARY_PROFILE for a signed macOS build');
  }
  if (!identity.startsWith('Developer ID Application: ')) {
    throw new Error('COLIMA_MAC_SIGN_IDENTITY must be a Developer ID Application certificate name');
  }
  return {
    osxSign: { identity, ...(keychain ? { keychain } : {}), preEmbedProvisioningProfile: false, continueOnError: false },
    osxNotarize: { keychainProfile, ...(keychain ? { keychain } : {}) }
  };
}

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

function packageOptions(platform, output, environment = process.env) {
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
    ignore: [/^\/(?!out(?:\/|$)|package\.json$|LICENSE$|node_modules(?:\/|$))/],
    ...(platform === 'darwin' ? macSigningOptions(environment) : {})
  };
}

function writeLinuxDesktopEntry(directory) {
  const entry = linuxDesktopEntry(directory);
  fs.copyFileSync(path.join(root, 'src', 'assets', 'icon.png'), path.join(directory, 'colima-desktop.png'));
  fs.writeFileSync(path.join(directory, desktopName), entry, { mode: 0o644 });
}

async function packageApp(platform = process.platform) {
  validatePlatform(platform);
  const options = packageOptions(platform, undefined);
  const release = path.join(root, 'release');
  fs.mkdirSync(release, { recursive: true });
  const output = fs.mkdtempSync(path.join(release, 'build-'));
  try {
    const { packager } = await import('@electron/packager');
    const paths = await packager({ ...options, out: output });
    const directory = paths[0];
    if (!directory) throw new Error('Electron Packager did not produce an application');
    if (platform === 'darwin') {
      const app = path.join(directory, 'Colima Desktop.app');
      if (options.osxSign) {
        execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
        execFileSync('/usr/bin/xcrun', ['stapler', 'validate', app], { stdio: 'inherit' });
      } else {
        execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'pipe' });
      }
    } else if (platform === 'linux') {
      writeLinuxDesktopEntry(directory);
    }
    if (process.env.GITHUB_OUTPUT) {
      if (/[\r\n]/.test(directory)) throw new Error('The package path cannot contain a line break');
      fs.appendFileSync(process.env.GITHUB_OUTPUT, `directory=${directory}\n`);
    }
    console.log(`Packaged application: ${directory}`);
  } catch (error) {
    fs.rmSync(output, { recursive: true, force: true });
    throw error;
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length > 1) {
    console.error('Usage: node scripts/package-app.cjs [darwin|linux|win32]');
    process.exitCode = 1;
  } else packageApp(args[0]).catch((error) => {
    console.error('Unable to package Colima Desktop:', error);
    process.exitCode = 1;
  });
}

module.exports = { linuxDesktopEntry, macSigningOptions, packageOptions, validatePlatform, writeLinuxDesktopEntry };
