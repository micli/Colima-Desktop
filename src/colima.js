const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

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
      throw new Error(`Colima 返回的第 ${index + 1} 行不是有效的 JSON：${error.message}`);
    }
    if (!instance || typeof instance !== 'object' || Array.isArray(instance) ||
        typeof instance.name !== 'string' || !instance.name.trim()) {
      throw new Error(`Colima 返回的第 ${index + 1} 行缺少有效的实例名称。`);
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
        throw new Error('未找到 Colima。请先安装 Colima 及其依赖项，然后刷新。');
      }
      if (error.killed) {
        throw new Error('Colima 命令超时，请检查 Colima 的状态后重试。');
      }
      const detail = typeof error.stderr === 'string' && error.stderr.trim()
        ? error.stderr.trim()
        : error.message;
      throw new Error(`Colima 命令执行失败：${detail}`);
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
        throw new Error('不支持的实例操作。');
      }
      if (typeof profile !== 'string' || !profile.trim() || profile.length > 255 || profile.includes('\0')) {
        throw new Error('实例名称无效。');
      }
      await run([action, `--profile=${profile}`], 30 * 60_000);
    }
  };
}

module.exports = { commandEnvironment, createColima, parseInstances };
