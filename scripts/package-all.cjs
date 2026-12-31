// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const workflow = 'package.yml';

function findRun(runs, requestId, commit) {
  const matches = runs.filter((run) => run.displayTitle === `Package ${requestId}`);
  if (matches.length > 1) throw new Error(`Multiple workflows matched request ${requestId}`);
  if (!matches.length) return undefined;
  if (matches[0].headSha !== commit) throw new Error('The workflow is building a different commit than the local checkout');
  return matches[0].databaseId;
}

function command(program, args, capture = true) {
  return execFileSync(program, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit'
  });
}

function packageSelection(args) {
  const signMacos = args.includes('--sign-macos');
  const windows = args.includes('--windows');
  if (args.some((arg) => arg !== '--sign-macos' && arg !== '--windows') || args.length > 1 || (signMacos && windows)) {
    throw new Error('Usage: npm run package:all -- [--sign-macos|--windows]');
  }
  return { signMacos, platforms: windows ? 'windows' : 'all' };
}

function packageAll(args, run = command, release = path.join(root, 'release')) {
  const selection = packageSelection(args);
  if (run('git', ['status', '--porcelain', '--untracked-files=normal']).trim()) {
    throw new Error('Commit or otherwise remove all local changes before building; GitHub Actions only builds pushed commits');
  }
  const branch = run('git', ['branch', '--show-current']).trim();
  if (!branch) throw new Error('Check out a branch before dispatching the workflow');
  const commit = run('git', ['rev-parse', 'HEAD']).trim();
  const remoteCommit = run('gh', ['api', `repos/{owner}/{repo}/commits/${encodeURIComponent(branch)}`, '--jq', '.sha']).trim();
  if (commit !== remoteCommit) throw new Error(`Push branch ${branch} before building; its remote commit differs from HEAD`);

  const requestId = randomUUID();
  run('gh', [
    'workflow', 'run', workflow, '--ref', branch,
    '-f', `request_id=${requestId}`, '-f', `sign_macos=${selection.signMacos}`, '-f', `platforms=${selection.platforms}`
  ], false);

  const deadline = Date.now() + 120_000;
  let runId;
  while (!runId && Date.now() < deadline) {
    const runs = JSON.parse(run('gh', [
      'run', 'list', '--workflow', workflow, '--branch', branch, '--event', 'workflow_dispatch',
      '--limit', '50', '--json', 'databaseId,displayTitle,headSha'
    ]));
    runId = findRun(runs, requestId, commit);
    if (!runId) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  }
  if (!runId) throw new Error(`Timed out finding workflow request ${requestId}; check GitHub Actions before retrying`);

  run('gh', ['run', 'watch', String(runId), '--exit-status'], false);
  const output = path.join(release, `github-${runId}`);
  fs.mkdirSync(output, { recursive: true });
  run('gh', ['run', 'download', String(runId), '--dir', output], false);
  console.log(`Downloaded packages: ${output}`);
}

if (require.main === module) {
  try {
    packageAll(process.argv.slice(2));
  } catch (error) {
    console.error('Unable to build all platforms:', error.message);
    process.exitCode = 1;
  }
}

module.exports = { findRun, packageAll, packageSelection };
