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

const visualStudioRuntimeDlls = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'];

function visualStudioArchitecture(arch = process.arch) {
  if (arch === 'x64' || arch === 'arm64') return arch;
  throw new Error(`Unsupported Windows runtime architecture: ${arch}`);
}

function visualStudioRoots() {
  const roots = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft Visual Studio'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio')
  ];
  const vswhere = path.join(roots[1], 'Installer', 'vswhere.exe');
  if (!fs.existsSync(vswhere)) return roots;
  try {
    const output = execFileSync(vswhere, ['-all', '-products', '*', '-property', 'installationPath'], {
      encoding: 'utf8', windowsHide: true
    });
    return [...output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean), ...roots];
  } catch {
    return roots;
  }
}

function findVisualStudioRuntime(roots = visualStudioRoots(), arch = process.arch) {
  const target = visualStudioArchitecture(arch);
  const found = [];
  function visit(directory, depth) {
    if (depth > 12 || !directory || !fs.existsSync(directory)) return;
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const child = path.join(directory, entry.name);
      const segments = child.split(/[\\/]/);
      if (/^Microsoft\.VC14[23]\.CRT$/.test(entry.name) && segments.at(-2)?.toLowerCase() === target) {
        found.push({ directory: child, version: segments.at(-3) || '' });
        continue;
      }
      visit(child, depth + 1);
    }
  }
  for (const root of roots) visit(root, 0);
  found.sort((left, right) => right.version.localeCompare(left.version, undefined, { numeric: true }));
  return found[0];
}

function bundleVisualStudioRuntime(appDirectory, options = {}) {
  const required = options.required === true;
  const runtime = findVisualStudioRuntime(options.roots, options.arch);
  if (!runtime) {
    const message = 'Visual Studio C++ runtime was not found. The Windows app needs those DLLs beside the executable.';
    if (required) throw new Error(message);
    console.warn(message);
    return [];
  }
  const copied = [];
  for (const name of fs.readdirSync(runtime.directory)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\.dll$/.test(name)) continue;
    const source = path.join(runtime.directory, name);
    if (!fs.statSync(source).isFile()) continue;
    fs.copyFileSync(source, path.join(appDirectory, name));
    copied.push(name);
  }
  const missing = visualStudioRuntimeDlls.filter((name) => !fs.existsSync(path.join(appDirectory, name)));
  if (missing.length) throw new Error(`Visual Studio runtime is incomplete: ${missing.join(', ')}`);
  console.log(`Bundled Visual Studio runtime ${runtime.version} from ${runtime.directory}`);
  return copied.sort();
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
    } else {
      bundleVisualStudioRuntime(directory, { required: process.env.GITHUB_ACTIONS === 'true' });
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

module.exports = {
  bundleVisualStudioRuntime, findVisualStudioRuntime, linuxDesktopEntry, macSigningOptions, packageOptions,
  validatePlatform, writeLinuxDesktopEntry
};
