// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Windows cannot open the guest Unix socket. A Python relay inside WSL publishes
// it on the guest. Windows uses 127.0.0.1 when WSL forwards that listener, and
// otherwise the guest's private virtual address. macOS and Linux do not use this.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { usableProfileName } from '../../colimaProfiles';
import { bridgeDockerEndpoint, isDockerBridgeHost } from '../../dockerEndpoint';
import type { DockerBridge, DockerBridgeConnection } from '../../dockerEndpoint';
import { errorDetail } from '../../errors';
import { hostCommand, toWslPath, windowsProcessEnvironment } from '../../platform';

const execFileAsync = promisify(execFile);
const relaySource = [
  'import os, socket, sys, threading',
  'path, port = sys.argv[1], int(sys.argv[2])',
  'if not path.startswith("/") or chr(0) in path:',
  '    raise SystemExit("invalid socket")',
  'def private_host(host):',
  '    parts = host.split(".")',
  '    if len(parts) != 4 or any(not part.isdigit() for part in parts):',
  '        return False',
  '    numbers = [int(part) for part in parts]',
  '    if any(number > 255 or str(number) != part for part, number in zip(parts, numbers)):',
  '        return False',
  '    first, second = numbers[0], numbers[1]',
  '    return first == 10 or (first == 192 and second == 168) or (first == 172 and 16 <= second <= 31)',
  'def route_ip():',
  '    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)',
  '    try:',
  '        probe.connect(("192.0.2.1", 1))',
  '        return probe.getsockname()[0]',
  '    except Exception:',
  '        return "127.0.0.1"',
  '    finally:',
  '        probe.close()',
  'def listen(host, chosen):',
  '    server = socket.socket()',
  '    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)',
  '    server.bind((host, chosen))',
  '    server.listen(128)',
  '    return server',
  'loopback = listen("127.0.0.1", port)',
  'chosen = loopback.getsockname()[1]',
  'route = route_ip()',
  'routed = None',
  'if route != "127.0.0.1" and private_host(route):',
  '    try:',
  '        routed = listen(route, chosen)',
  '    except Exception:',
  '        routed = None',
  'if routed is None:',
  '    route = "127.0.0.1"',
  'print(f"port {chosen} pid {os.getpid()} host {route}", flush=True)',
  'def drop_route():',
  '    try:',
  '        line = sys.stdin.readline()',
  '    except Exception:',
  '        return',
  '    if line.strip() == "loopback" and routed is not None:',
  '        try:',
  '            routed.close()',
  '        except Exception:',
  '            pass',
  'threading.Thread(target=drop_route, daemon=True).start()',
  'def pipe(source, destination):',
  '    try:',
  '        while True:',
  '            data = source.recv(65536)',
  '            if not data:',
  '                break',
  '            destination.sendall(data)',
  '    except Exception:',
  '        pass',
  '    finally:',
  '        try:',
  '            destination.shutdown(socket.SHUT_WR)',
  '        except Exception:',
  '            pass',
  'def handle(client):',
  '    upstream = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)',
  '    try:',
  '        upstream.connect(path)',
  '    except Exception:',
  '        client.close()',
  '        return',
  '    threads = (threading.Thread(target=pipe, args=(client, upstream), daemon=True),',
  '               threading.Thread(target=pipe, args=(upstream, client), daemon=True))',
  '    for thread in threads: thread.start()',
  '    for thread in threads: thread.join()',
  '    client.close()',
  '    upstream.close()',
  'def accept(server):',
  '    while True:',
  '        try:',
  '            client, _ = server.accept()',
  '        except Exception:',
  '            return',
  '        threading.Thread(target=handle, args=(client,), daemon=True).start()',
  'servers = [loopback] if routed is None else [loopback, routed]',
  'threads = [threading.Thread(target=accept, args=(server,), daemon=True) for server in servers]',
  'for thread in threads: thread.start()',
  'for thread in threads: thread.join()',
  ''
].join('\n');

type Runner = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>;
type Relay = {
  port: number;
  /** Guest address Windows can route to when localhost forwarding is unavailable. */
  host: string;
  close(): Promise<void>;
  /** Drops the virtual-address listener after 127.0.0.1 was reached. */
  preferLoopback?(): Promise<void>;
};

export function parseRelayAnnouncement(line: string): { port: number; pid: number; host: string } | null {
  const match = /^port ([1-9]\d{0,4}) pid ([1-9]\d{0,9}) host (\d{1,3}(?:\.\d{1,3}){3})$/.exec(line.trim());
  const port = Number(match?.[1]);
  const pid = Number(match?.[2]);
  const host = match?.[3];
  if (!host || !isDockerBridgeHost(host) || port > 65535 || !Number.isSafeInteger(pid)) return null;
  return { port, pid, host };
}

export interface WslDockerBridgeOptions {
  environment?: NodeJS.ProcessEnv;
  run?: Runner;
  startRelay?: (socketPath: string, env: NodeJS.ProcessEnv) => Promise<Relay>;
  probe?: (host: string, port: number) => Promise<void>;
}

function decode(value: Buffer): string {
  if (value.length >= 2 && value[0] === 0xff && value[1] === 0xfe) return value.subarray(2).toString('utf16le');
  return value.includes(0) ? value.toString('utf16le').replace(/\u0000/g, '') : value.toString('utf8');
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function commandText(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'stderr' in error && Buffer.isBuffer(error.stderr)) {
    const text = decode(error.stderr).trim();
    if (text) return text;
  }
  return errorDetail(error);
}

export function guestDockerSocket(output: string): string | null {
  const found = output.match(/docker socket:\s+unix:\/\/(\/[^\s\0"]+)/)?.[1];
  if (!found) return null;
  if (found.split('/').includes('..')) throw new Error('Colima reported an invalid Docker socket');
  return found;
}

const runWsl: Runner = async (file, args, env) => {
  try {
    const result = await execFileAsync(file, args, {
      env, timeout: 20_000, maxBuffer: 1024 * 1024, encoding: 'buffer', windowsHide: true
    });
    const stdout = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(String(result.stdout));
    const stderr = Buffer.isBuffer(result.stderr) ? result.stderr : Buffer.from(String(result.stderr ?? ''));
    // Colima prints the socket line to stderr.
    return `${decode(stdout)}\n${decode(stderr)}`.trim();
  } catch (error) {
    if (isMissing(error)) throw error;
    throw new Error(commandText(error));
  }
};

function probeBridge(host: string, port: number): Promise<void> {
  const started = Date.now();
  const once = () => new Promise<void>((resolve, reject) => {
    const request = http.get({ host, port, path: '/_ping', timeout: 5_000 }, (response) => {
      response.resume();
      response.once('end', () => {
        if (response.statusCode === 200) resolve();
        else reject(new Error(`Docker bridge ping returned ${response.statusCode ?? 'no status'}`));
      });
    });
    request.once('timeout', () => request.destroy(new Error('Windows cannot reach the WSL Docker bridge')));
    request.once('error', reject);
  });
  const attempt = async (): Promise<void> => {
    try {
      await once();
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
      if ((code === 'ECONNREFUSED' || code === 'ECONNRESET') && Date.now() - started < 5_000) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return attempt();
      }
      throw error;
    }
  };
  return attempt();
}

async function startGuestRelay(socketPath: string, env: NodeJS.ProcessEnv, run: Runner): Promise<Relay> {
  const script = path.join(os.tmpdir(), `colima-desktop-docker-${randomUUID()}.py`);
  await fs.writeFile(script, relaySource, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  const invocation = hostCommand('win32', 'python3', [toWslPath(script), socketPath, '0'], env);
  const child = spawn(invocation.file, invocation.args, {
    env: windowsProcessEnvironment(env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
  });
  let pending = Buffer.alloc(0);
  let stderr = Buffer.alloc(0);
  let settled = false;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  try {
    const announced = await new Promise<{ port: number; pid: number; host: string }>((resolve, reject) => {
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error('The WSL Docker bridge did not start')), 15_000);
      child.once('error', (error) => {
        clearTimeout(timer);
        fail(error);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = Buffer.concat([stderr, chunk]).subarray(-4096);
      });
      child.stdout.on('data', (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        const line = decode(pending).split(/\r?\n/).find((item) => item.startsWith('port '));
        const announced = line ? parseRelayAnnouncement(line) : null;
        if (!announced) return;
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        resolve(announced);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        fail(new Error(decode(stderr).trim() || `The WSL Docker bridge exited with ${code ?? 'no status'}`));
      });
    });
    const close = async () => {
      const killer = hostCommand('win32', 'kill', [String(announced.pid)], env);
      await run(killer.file, killer.args, windowsProcessEnvironment(env)).catch(() => undefined);
      child.kill();
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2_000))]);
      await fs.rm(script, { force: true });
    };
    return {
      port: announced.port,
      host: announced.host,
      close,
      preferLoopback: () => new Promise((resolve) => {
        const stdin = child.stdin;
        if (!stdin) { resolve(); return; }
        stdin.write('loopback\n', () => resolve());
      })
    };
  } catch (error) {
    child.kill();
    await fs.rm(script, { force: true });
    throw error;
  }
}

export function createWslDockerBridge({
  environment = process.env,
  run = runWsl,
  startRelay,
  probe = probeBridge
}: WslDockerBridgeOptions = {}): DockerBridge {
  const relay = startRelay ?? ((socketPath: string, env: NodeJS.ProcessEnv) => startGuestRelay(socketPath, env, run));
  return {
    async connect(profile: string): Promise<DockerBridgeConnection | null> {
      if (!usableProfileName(profile)) throw new Error('Invalid Colima profile');
      const env = windowsProcessEnvironment(environment);
      const status = hostCommand('win32', 'colima', ['status', `--profile=${profile}`], env);
      let output: string;
      try {
        output = await run(status.file, status.args, env);
      } catch (error) {
        if (isMissing(error)) throw new Error('WSL is required to connect to Colima Docker on Windows');
        const detail = commandText(error);
        if (/not running|does not exist|no such file/i.test(detail)) return null;
        throw new Error(`Unable to inspect the Colima Docker socket: ${detail}`);
      }
      const socketPath = guestDockerSocket(output);
      if (!socketPath) return null;
      const started = await relay(socketPath, env);
      const route = started.host || '127.0.0.1';
      const reach = (host: string, limit: number) => {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Windows cannot reach the WSL Docker bridge')), limit);
        });
        return Promise.race([probe(host, started.port), timeout]).finally(() => { if (timer) clearTimeout(timer); });
      };
      // Localhost forwarding either answers immediately or is absent. Do not wait
      // out its retries before using the guest address that Windows can route to.
      let selected: string | undefined;
      let failure: unknown;
      try {
        await reach('127.0.0.1', route === '127.0.0.1' ? 5_000 : 800);
        selected = '127.0.0.1';
      } catch (error) {
        failure = error;
        if (route !== '127.0.0.1') {
          try {
            await reach(route, 5_000);
            selected = route;
          } catch (routeError) {
            failure = routeError;
          }
        }
      }
      if (!selected) {
        await started.close();
        throw new Error(`Windows cannot reach the WSL Docker bridge: ${errorDetail(failure)}`);
      }
      if (selected === '127.0.0.1') await started.preferLoopback?.().catch(() => undefined);
      return { socketPath: bridgeDockerEndpoint(selected, started.port), close: () => started.close() };
    }
  };
}

