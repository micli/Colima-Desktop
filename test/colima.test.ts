import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ColimaError, commandEnvironment, createColima, parseInstances } from '../src/colima';
import type { TranslationKey } from '../src/i18n';

const executable = path.resolve(__dirname, '../../../test/fixtures/colima');
const hasKey = (key: TranslationKey) => (error: unknown): boolean => error instanceof ColimaError && error.key === key;
const environment = { ...process.env };
delete environment.FAKE_COLIMA_ERROR;
delete environment.FAKE_COLIMA_LIST;
delete environment.FAKE_COLIMA_LOG;

test('parses Colima JSON lines and an empty instance list', () => {
  assert.deepEqual(parseInstances(''), []);
  assert.deepEqual(parseInstances('{"name":"default","status":"Running","cpus":2}\n{"name":"dev","status":"Stopped"}\n'), [
    { name: 'default', status: 'Running', cpus: 2 },
    { name: 'dev', status: 'Stopped' }
  ]);
  assert.throws(() => parseInstances('not json'), hasKey('errorInvalidJson'));
  assert.throws(() => parseInstances('{"status":"Running"}'), hasKey('errorInvalidInstance'));
});

test('uses the macOS Homebrew paths without filtering by the configured profile', () => {
  const result = commandEnvironment({ PATH: '/usr/bin', COLIMA_PROFILE: 'dev' }, 'darwin');
  assert.equal(result.PATH, '/usr/bin:/opt/homebrew/bin:/usr/local/bin');
  assert.equal(result.COLIMA_PROFILE, undefined);
  assert.equal(commandEnvironment({ PATH: '/usr/bin' }, 'linux').PATH, '/usr/bin');
});

test('reads actual command output and passes profile names as one argument', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'colima-desktop-test-'));
  const log = path.join(directory, 'commands.log');
  t.after(() => {
    if (fs.existsSync(log)) fs.unlinkSync(log);
    fs.rmdirSync(directory);
  });
  const colima = createColima({
    executable,
    environment: {
      ...environment,
      COLIMA_PROFILE: 'other',
      FAKE_COLIMA_LOG: log,
      FAKE_COLIMA_LIST: '{"name":"default","status":"Running","cpus":2}\n'
    }
  });
  assert.deepEqual(await colima.snapshot(), {
    instances: [{ name: 'default', status: 'Running', cpus: 2 }],
    version: 'colima version v0.10.3'
  });
  await colima.perform('stop', 'default; echo unsafe');
  const commands: { args: string[]; profileEnv: string | null }[] = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(commands.length, 3);
  assert.ok(commands.some((command) => command.args.join(' ') === 'list --json'));
  assert.ok(commands.some((command) => command.args.join(' ') === 'version'));
  assert.ok(commands.some((command) => JSON.stringify(command.args) === JSON.stringify(['stop', '--profile=default; echo unsafe'])));
  assert.ok(commands.every((command) => command.profileEnv === null));
});

test('reports invalid actions, invalid profiles, missing commands and command errors', async () => {
  const colima = createColima({ executable, environment });
  await assert.rejects(colima.perform('delete', 'default'), hasKey('errorInvalidAction'));
  await assert.rejects(colima.perform('start', ''), hasKey('errorInvalidProfile'));
  await assert.rejects(colima.perform('start', 'invalid\0name'), hasKey('errorInvalidProfile'));
  await assert.rejects(createColima({ executable: '/nonexistent/colima' }).snapshot(), hasKey('errorMissing'));
  await assert.rejects(createColima({
    executable,
    environment: { ...environment, FAKE_COLIMA_ERROR: 'lima is missing' }
  }).snapshot(), (error: unknown) => error instanceof ColimaError &&
    error.key === 'errorCommand' && String(error.parameters.detail).includes('lima is missing'));
});
