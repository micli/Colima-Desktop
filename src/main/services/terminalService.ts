// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
// Local and container PTYs. The socket getter is read when a session starts,
// so an already open terminal keeps the profile it was opened against.
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node-pty';
import type { IPty } from 'node-pty';
import { terminalSessionLimit } from '../../types';
import type { TerminalEvent, TerminalSize } from '../../types';
import { dockerCliCommand } from '../../dockerEndpoint';
import { windowsProcessEnvironment } from '../../platform';
import { commandEnvironment } from './colimaService';
import { containerId, defaultDockerSocket } from './dockerService';

function sessionId(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error('Invalid terminal session ID');
  }
  return value;
}

function dimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1000;
}

function terminalSize(value: unknown): TerminalSize {
  if (value && typeof value === 'object' && 'cols' in value && 'rows' in value &&
      dimension(value.cols) && dimension(value.rows)) {
    return { cols: value.cols, rows: value.rows };
  }
  throw new Error('Invalid terminal dimensions');
}

type TerminalCommand = { file: string; args: string[]; env: NodeJS.ProcessEnv };

function launch(target: unknown, socketPath: string, containerCommand?: TerminalCommand): TerminalCommand {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: commandEnvironment().PATH, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  if (target && typeof target === 'object' && 'kind' in target) {
    if (target.kind === 'local') {
      const shell = env.SHELL || os.userInfo().shell || '/bin/sh';
      if (!path.isAbsolute(shell)) throw new Error('The configured login shell must be an absolute path');
      return { file: shell, args: ['-l'], env };
    }
    if (target.kind === 'container' && 'containerId' in target) {
      if (containerCommand) {
        return { ...containerCommand, env: { ...containerCommand.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } };
      }
      delete env.DOCKER_CONTEXT;
      delete env.DOCKER_TLS;
      delete env.DOCKER_TLS_VERIFY;
      const invocation = dockerCliCommand(socketPath, ['exec', '-it', containerId(target.containerId), '/bin/sh'], process.platform, env);
      return { file: invocation.file, args: invocation.args, env: invocation.file === 'docker' ? env : windowsProcessEnvironment(env) };
    }
  }
  throw new Error('Invalid terminal target');
}

export function createTerminalService(socketPath: () => string = () => defaultDockerSocket) {
  const owners = new Map<number, Map<number, IPty>>();

  function remove(owner: number, id: number, pty: IPty) {
    const sessions = owners.get(owner);
    if (sessions?.get(id) !== pty) return false;
    sessions.delete(id);
    if (!sessions.size) owners.delete(owner);
    return true;
  }

  function close(owner: number, id: number, pty: IPty) {
    if (!remove(owner, id, pty)) return;
    try {
      pty.kill();
    } finally {
      pty.resume();
    }
  }

  return {
    start(owner: number, id: unknown, target: unknown, size: unknown, emit: (event: TerminalEvent) => void,
      containerCommand?: TerminalCommand) {
      const key = sessionId(id);
      const sessions = owners.get(owner) ?? new Map<number, IPty>();
      if (sessions.has(key)) throw new Error('Terminal session already exists');
      if (sessions.size >= terminalSessionLimit) throw new Error('Too many terminal sessions');
      const dimensions = terminalSize(size);
      const { file, args, env } = launch(target, socketPath(), containerCommand);
      const pty = spawn(file, args, { ...dimensions, cwd: os.homedir(), env, name: 'xterm-256color' });
      sessions.set(key, pty);
      owners.set(owner, sessions);
      pty.onData((data) => {
        if (owners.get(owner)?.get(key) !== pty) return;
        // Wait for xterm to consume the chunk before reading more PTY output.
        pty.pause();
        try {
          emit({ id: key, type: 'output', data });
        } catch (error) {
          console.error('Unable to deliver terminal output:', error);
          try {
            close(owner, key, pty);
          } catch (closeError) {
            console.error('Unable to close terminal session:', closeError);
          }
        }
      });
      pty.onExit(({ exitCode, signal }) => {
        if (remove(owner, key, pty)) emit({ id: key, type: 'exit', exitCode, signal });
      });
    },
    write(owner: number, id: unknown, data: unknown) {
      if (typeof data !== 'string' || data.length > 64 * 1024) throw new Error('Invalid terminal input');
      owners.get(owner)?.get(sessionId(id))?.write(data);
    },
    resize(owner: number, id: unknown, size: unknown) {
      const { cols, rows } = terminalSize(size);
      owners.get(owner)?.get(sessionId(id))?.resize(cols, rows);
    },
    resume(owner: number, id: unknown) {
      owners.get(owner)?.get(sessionId(id))?.resume();
    },
    close(owner: number, id: unknown) {
      const key = sessionId(id);
      const pty = owners.get(owner)?.get(key);
      if (pty) close(owner, key, pty);
    },
    closeOwner(owner: number) {
      for (const [id, pty] of owners.get(owner) ?? []) {
        try {
          close(owner, id, pty);
        } catch (error) {
          console.error('Unable to close terminal session:', error);
        }
      }
    }
  };
}
