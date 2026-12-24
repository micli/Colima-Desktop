// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { macSigningOptions } = require('./package-app.cjs');

function command(program, args, capture = false) {
  return execFileSync(program, args, {
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit'
  });
}

function createDmg(app, output, environment = process.env, run = command) {
  const { osxSign, osxNotarize } = macSigningOptions(environment);
  if (!fs.statSync(app).isDirectory()) throw new Error('The macOS application is not a directory');
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-desktop-dmg-'));
  try {
    run('/usr/bin/ditto', [app, path.join(staging, 'Colima Desktop.app')]);
    fs.symlinkSync('/Applications', path.join(staging, 'Applications'));
    run('/usr/bin/hdiutil', ['create', '-volname', 'Colima Desktop', '-srcfolder', staging, '-fs', 'HFS+', '-format', 'UDZO', output]);
    if (osxSign && osxNotarize) {
      const keychain = osxSign.keychain ? ['--keychain', osxSign.keychain] : [];
      run('/usr/bin/codesign', ['--sign', osxSign.identity, '--timestamp', ...keychain, output]);
      const result = JSON.parse(run('/usr/bin/xcrun', [
        'notarytool', 'submit', output, '--keychain-profile', osxNotarize.keychainProfile,
        ...keychain, '--wait', '--output-format', 'json'
      ], true));
      if (result.status !== 'Accepted') {
        throw new Error(`Disk image notarization failed: ${String(result.status)} (${String(result.id)})`);
      }
      run('/usr/bin/xcrun', ['stapler', 'staple', output]);
      run('/usr/bin/xcrun', ['stapler', 'validate', output]);
      run('/usr/bin/codesign', ['--verify', '--verbose=2', output]);
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    if (process.platform !== 'darwin' || process.argv.length !== 4) {
      throw new Error('Usage on macOS: node scripts/create-dmg.cjs <app> <output.dmg>');
    }
    createDmg(process.argv[2], process.argv[3]);
  } catch (error) {
    console.error('Unable to create macOS disk image:', error);
    process.exitCode = 1;
  }
}

module.exports = { createDmg };
