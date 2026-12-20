const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { commandEnvironment, createColima, parseInstances } = require('../src/colima');

const executable = path.join(__dirname, 'fixtures', 'colima');

test('parses Colima JSON lines and an empty instance list', () => {
  assert.deepEqual(parseInstances(''), []);
  assert.deepEqual(parseInstances('{"name":"default","status":"Running","cpus":2}\n{"name":"dev","status":"Stopped"}\n'), [
    { name: 'default', status: 'Running', cpus: 2 },
    { name: 'dev', status: 'Stopped' }
  ]);
  assert.throws(() => parseInstances('not json'), /不是有效的 JSON/);
  assert.throws(() => parseInstances('{"status":"Running"}'), /缺少有效的实例名称/);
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
      ...process.env,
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
  const commands = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(commands.length, 3);
  assert.ok(commands.some((command) => command.args.join(' ') === 'list --json'));
  assert.ok(commands.some((command) => command.args.join(' ') === 'version'));
  assert.ok(commands.some((command) => JSON.stringify(command.args) === JSON.stringify(['stop', '--profile=default; echo unsafe'])));
  assert.ok(commands.every((command) => command.profileEnv === null));
});

test('reports invalid actions, invalid profiles, missing commands and command errors', async () => {
  const colima = createColima({ executable });
  await assert.rejects(colima.perform('delete', 'default'), /不支持/);
  await assert.rejects(colima.perform('start', ''), /实例名称无效/);
  await assert.rejects(colima.perform('start', 'invalid\0name'), /实例名称无效/);
  await assert.rejects(createColima({ executable: '/nonexistent/colima' }).snapshot(), /未找到 Colima/);
  await assert.rejects(createColima({
    executable,
    environment: { ...process.env, FAKE_COLIMA_ERROR: 'lima is missing' }
  }).snapshot(), /lima is missing/);
});
