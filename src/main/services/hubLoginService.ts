// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Docker Hub browser login. A temporary CLI config and an in-memory credential
// helper keep this sign-in from writing the user's existing Docker config.
// Cancelling or signing out invalidates the in-flight exchange.
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node-pty';
import type { IPty } from 'node-pty';
import { commandEnvironment } from './colimaService';
import { defaultDockerSocket } from './dockerService';

type Credential = { username: string; secret: string };
type Event = { type: 'code'; code: string } | { type: 'complete'; account: string } | { type: 'error'; detail: string };

const credentialKeys = new Set([
  'https://index.docker.io/v1',
  'https://index.docker.io/v1/',
  'https://index.docker.io/v1/access-token',
  'https://index.docker.io/v1/refresh-token'
]);

interface Options {
  helperPath: string;
  login(username: string, secret: string): Promise<string>;
  logout(): void;
  openBrowser(url: string): Promise<void>;
  dockerExecutable?: string;
  environment?: NodeJS.ProcessEnv;
  executable?: string;
}

interface Run {
  owner: number;
  cancelled: boolean;
  pty?: IPty;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function createHubLoginService(options: Options) {
  let active: Run | null = null;

  function cancel(owner: number) {
    if (!active || active.owner !== owner) return;
    active.cancelled = true;
    try {
      active.pty?.kill();
    } finally {
      options.logout();
    }
  }

  async function start(owner: number, emit: (event: Event) => void): Promise<void> {
    if (active) throw new Error('Docker Hub login is already in progress');
    if (process.platform === 'win32') throw new Error('Browser login requires macOS or Linux');
    const run: Run = { owner, cancelled: false };
    active = run;
    let directory = '';
    let server: net.Server | undefined;
    const sockets = new Set<net.Socket>();
    const credentials = new Map<string, Credential>();
    let timer: NodeJS.Timeout | undefined;
    let failure = '';
    let finished = false;

    async function cleanup() {
      if (timer) clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      if (server?.listening) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
      if (directory) {
        await fs.rm(path.join(directory, 'docker-credential-colimadesktop'), { force: true });
        await fs.rm(path.join(directory, 'config.json'), { force: true });
        await fs.rm(path.join(directory, 'credentials.sock'), { force: true });
        for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
          if (entry.isFile() && /^config\.json\d+$/.test(entry.name)) await fs.unlink(path.join(directory, entry.name));
        }
        await fs.rmdir(directory);
      }
    }

    async function finish(exitCode: number) {
      if (finished) return;
      finished = true;
      const credential = credentials.get('https://index.docker.io/v1/') ?? credentials.get('https://index.docker.io/v1');
      credentials.clear();
      try {
        await cleanup();
      } catch (error) {
        if (!run.cancelled) emit({ type: 'error', detail: error instanceof Error ? error.message : 'Docker Hub login cleanup failed' });
        else console.error('Unable to clean up Docker Hub login:', error);
        if (active === run) active = null;
        return;
      }
      try {
        if (run.cancelled) return;
        if (failure) throw new Error(failure);
        if (exitCode !== 0 || !credential) throw new Error('Docker CLI browser login failed or returned no credentials');
        const account = await options.login(credential.username, credential.secret);
        if (run.cancelled) { options.logout(); return; }
        emit({ type: 'complete', account });
      } catch (error) {
        if (!run.cancelled) emit({ type: 'error', detail: error instanceof Error ? error.message : 'Docker Hub login failed' });
      } finally {
        if (active === run) active = null;
      }
    }

    try {
      directory = await fs.mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'cd-hub-'));
      const socketPath = path.join(directory, 'credentials.sock');
      const nonce = randomBytes(32).toString('hex');
      server = net.createServer({ allowHalfOpen: true }, (socket) => {
        sockets.add(socket);
        socket.setTimeout(5000, () => socket.destroy());
        let body = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => {
          body += chunk;
          if (body.length > 65536) socket.destroy();
        });
        socket.on('end', () => {
          let response: { ok: boolean; output?: string } = { ok: false };
          try {
            const request: unknown = JSON.parse(body);
            if (!isRecord(request) || request.nonce !== nonce || typeof request.action !== 'string' || typeof request.input !== 'string') throw new Error('Invalid request');
            if (request.action === 'store') {
              const entry: unknown = JSON.parse(request.input);
              if (!isRecord(entry) || typeof entry.ServerURL !== 'string' ||
                  !credentialKeys.has(entry.ServerURL) ||
                  typeof entry.Username !== 'string' || !entry.Username || entry.Username.length > 255 ||
                  typeof entry.Secret !== 'string' || !entry.Secret || entry.Secret.length > 16384) throw new Error('Invalid credential');
              credentials.set(entry.ServerURL, { username: entry.Username, secret: entry.Secret });
              response = { ok: true };
            } else if (request.action === 'get') {
              const credential = credentials.get(request.input.trim());
              response = credential
                ? { ok: true, output: JSON.stringify({ Username: credential.username, Secret: credential.secret }) }
                : { ok: false, output: 'credentials not found in native keychain' };
            } else if (request.action === 'erase') {
              credentials.delete(request.input.trim());
              response = { ok: true };
            } else if (request.action === 'list') {
              response = { ok: true, output: JSON.stringify(Object.fromEntries([...credentials].map(([key, value]) => [key, value.username]))) };
            }
          } catch {
            response = { ok: false, output: 'invalid credential helper request' };
          }
          socket.end(JSON.stringify(response));
        });
        socket.on('error', (error) => { if (!run.cancelled) console.error('Docker Hub credential helper connection failed:', error.message); });
        socket.on('close', () => sockets.delete(socket));
      });
      await new Promise<void>((resolve, reject) => {
        server!.once('error', reject);
        server!.listen(socketPath, () => { server!.removeListener('error', reject); resolve(); });
      });
      server.on('error', (error) => {
        failure = `Docker Hub credential helper failed: ${error.message}`;
        run.pty?.kill();
      });
      await fs.writeFile(path.join(directory, 'config.json'), JSON.stringify({ credsStore: 'colimadesktop' }), { mode: 0o600 });
      await fs.writeFile(path.join(directory, 'docker-credential-colimadesktop'),
        '#!/bin/sh\nexec "$COLIMA_HUB_EXECUTABLE" "$COLIMA_HUB_HELPER" "$@"\n', { mode: 0o700 });
      if (run.cancelled) { await finish(1); return; }
      const env = commandEnvironment(options.environment);
      delete env.DOCKER_AUTH_CONFIG;
      delete env.DOCKER_CONTEXT;
      delete env.DOCKER_HOST;
      delete env.DOCKER_TLS;
      delete env.DOCKER_TLS_VERIFY;
      delete env.DOCKER_CERT_PATH;
      delete env.DOCKER_CLI_DISABLE_OAUTH_LOGIN;
      delete env.NODE_OPTIONS;
      delete env.NODE_PATH;
      Object.assign(env, {
        PATH: `${directory}${path.delimiter}${env.PATH ?? ''}`,
        DOCKER_CONFIG: directory,
        ELECTRON_RUN_AS_NODE: '1',
        COLIMA_HUB_EXECUTABLE: options.executable ?? process.execPath,
        COLIMA_HUB_HELPER: options.helperPath,
        COLIMA_HUB_SOCKET: socketPath,
        COLIMA_HUB_NONCE: nonce,
        TERM: 'xterm-256color'
      });
      const pty = spawn(options.dockerExecutable ?? 'docker', ['--host', `unix://${defaultDockerSocket}`, 'login'], {
        name: 'xterm-256color', cols: 120, rows: 30, cwd: os.homedir(), env
      });
      run.pty = pty;
      let output = '';
      let codeSent = false;
      pty.onData((data) => {
        output = (output + data).slice(-32768);
        const text = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
        if (!codeSent) {
          const code = text.match(/one-time device confirmation code is:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i)?.[1];
          if (code) {
            codeSent = true;
            emit({ type: 'code', code });
            const url = new URL('https://login.docker.com/activate');
            url.searchParams.set('user_code', code);
            void options.openBrowser(url.href).catch(() => {
              failure = 'Unable to open the browser';
              pty.kill();
            });
          } else if (/falling back to command line login|username:/i.test(text)) {
            failure = 'Docker CLI could not start browser login';
            pty.kill();
          }
        }
      });
      pty.onExit(({ exitCode }) => { run.pty = undefined; void finish(exitCode); });
      timer = setTimeout(() => {
        failure = 'Docker Hub login timed out';
        pty.kill();
      }, 10 * 60_000);
      if (run.cancelled) pty.kill();
    } catch (error) {
      try {
        await cleanup();
      } finally {
        if (active === run) active = null;
      }
      if (!run.cancelled) throw error;
    }
  }

  return { start, cancel };
}
