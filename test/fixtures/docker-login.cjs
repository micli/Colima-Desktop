#!/usr/bin/env node
// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

if (process.env.FAKE_HUB_LOGIN_CONFIG_PATH_FILE) {
  fs.writeFileSync(process.env.FAKE_HUB_LOGIN_CONFIG_PATH_FILE, process.env.DOCKER_CONFIG);
}
if (process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT || process.env.DOCKER_TLS || process.env.DOCKER_TLS_VERIFY || process.env.DOCKER_CERT_PATH) {
  process.stderr.write('fixture inherited a Docker connection setting\n');
  process.exit(1);
}
if (process.env.FAKE_IMAGE_PUSH_LOG && process.argv[4] === 'image' && process.argv[5] === 'push') {
  fs.writeFileSync(process.env.FAKE_IMAGE_PUSH_LOG, JSON.stringify(process.argv.slice(2)));
  process.stdout.write('fixture push complete\n', () => process.exit(0));
  return;
}
if (process.env.FAKE_HUB_LOGIN_MODE === 'fail') {
  process.stdout.write('Failed to start web-based login - falling back to command line login...\n');
  setInterval(() => {}, 1000);
} else {
  process.stdout.write('Your one-time device confirmation code is: TEST-1234\n');
  if (process.env.FAKE_HUB_LOGIN_MODE === 'cancel') {
    setInterval(() => {}, 1000);
  } else {
    setTimeout(() => {
      const helper = path.join(process.env.DOCKER_CONFIG, 'docker-credential-colimadesktop');
      for (const [server, secret] of [
        ['https://index.docker.io/v1/access-token', 'fixture-access-token'],
        ['https://index.docker.io/v1/refresh-token', 'fixture-refresh-token'],
        ['https://index.docker.io/v1/', 'fixture-token']
      ]) {
        const result = spawnSync(helper, ['store'], {
          input: JSON.stringify({ ServerURL: server, Username: 'alice', Secret: secret }),
          encoding: 'utf8',
          env: process.env
        });
        if (result.status !== 0) {
          process.stderr.write('fixture helper failed\n');
          process.exit(1);
        }
      }
      process.stdout.write('Login Succeeded\n');
    }, 350);
  }
}
