const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

class ColimaError extends Error {
  constructor(key, parameters = {}) {
    super(key);
    this.key = key;
    this.parameters = parameters;
  }
}

function commandEnvironment(environment = process.env, platform = process.platform) {
  const env = { ...environment };
  delete env.COLIMA_PROFILE;
  if (platform === 'darwin') {
    env.PATH = [env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(path.delimiter);
  }
  return env;
}

function parseInstances(output) {
  return output.split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    let instance;
    try {
      instance = JSON.parse(line);
    } catch (error) {
      throw new ColimaError('errorInvalidJson', { line: index + 1, detail: error.message });
    }
    if (!instance || typeof instance !== 'object' || Array.isArray(instance) ||
        typeof instance.name !== 'string' || !instance.name.trim()) {
      throw new ColimaError('errorInvalidInstance', { line: index + 1 });
    }
    return instance;
  });
}

function createColima({ executable = 'colima', environment = process.env, platform = process.platform } = {}) {
  const env = commandEnvironment(environment, platform);

  async function run(args, timeout) {
    try {
      const { stdout } = await execFileAsync(executable, args, {
        env,
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true
      });
      return stdout;
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new ColimaError('errorMissing');
      }
      if (error.killed) {
        throw new ColimaError('errorTimeout');
      }
      const detail = typeof error.stderr === 'string' && error.stderr.trim()
        ? error.stderr.trim()
        : error.message;
      throw new ColimaError('errorCommand', { detail });
    }
  }

  return {
    async snapshot() {
      const [output, version] = await Promise.all([
        run(['list', '--json'], 30_000),
        run(['version'], 30_000)
      ]);
      return { instances: parseInstances(output), version: version.split(/\r?\n/)[0].trim() };
    },

    async perform(action, profile) {
      if (!['start', 'stop'].includes(action)) {
        throw new ColimaError('errorInvalidAction');
      }
      if (typeof profile !== 'string' || !profile.trim() || profile.length > 255 || profile.includes('\0')) {
        throw new ColimaError('errorInvalidProfile');
      }
      await run([action, `--profile=${profile}`], 30 * 60_000);
    }
  };
}

module.exports = { ColimaError, commandEnvironment, createColima, parseInstances };
