/**
 * process.ts — async, time-bounded, tree-killing process executor.
 *
 * Replaces `execSync`-based command execution so that long-running or hung
 * child processes can be cancelled. On timeout the entire child process tree
 * is terminated (taskkill /T /F on Windows; process-group SIGTERM→SIGKILL on
 * POSIX), and stdout/stderr are bounded to a maximum buffer.
 */
import { spawn } from 'node:child_process';
import { resolve, normalize } from 'node:path';

export type ProcessShell = 'auto' | 'cmd' | 'powershell' | 'unix';

export interface ProcessRunOptions {
  cwd?: string;
  timeoutMs?: number;
  shell?: ProcessShell;
  maxBufferBytes?: number;
  /** Abort the whole process tree when the signal fires. */
  signal?: AbortSignal;
}

export interface ProcessRunResult {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  truncatedStdoutBytes: number;
  truncatedStderrBytes: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BUFFER = 10 * 1024 * 1024;

interface ShellPlan {
  exec: string;
  args: string[];
  posix?: boolean;
  verbatim?: boolean;
}

function planShell(command: string, shell: ProcessShell | undefined): ShellPlan {
  const choice = shell ?? 'auto';
  if (process.platform === 'win32') {
    if (choice === 'powershell') {
      return { exec: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', command] };
    }
    if (choice === 'cmd') {
      return { exec: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', command], verbatim: true };
    }
    const looksPowerShell = /\b(Get-Content|Select-String|Get-ChildItem|Select-Object|Get-Unique|Format-Table|Measure-Object|Stop-Process|SendKeys|SetCursorPos)\b/i.test(command);
    return looksPowerShell
      ? { exec: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', command] }
      : { exec: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', command], verbatim: true };
  }
  return { exec: '/bin/sh', args: ['-c', command], posix: true };
}

function killWindowsTree(pid: number): void {
  try {
    const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    killer.on('error', () => {});
    killer.unref();
  } catch {
    // best-effort: the parent may already be reaped
  }
}

function killPosixTree(pid: number, signal: NodeJS.Signals, child: ReturnType<typeof spawn>): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // already gone
    }
  }
}

export function runProcessAsync(command: string, options: ProcessRunOptions = {}): Promise<ProcessRunResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBuffer = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER;
  const plan = planShell(command, options.shell);

  return new Promise<ProcessRunResult>((finish) => {
    let stdout = '';
    let stderr = '';
    let stdoutTrunc = 0;
    let stderrTrunc = 0;
    let timedOut = false;
    let aborted = false;
    let done = false;

    const appendBounded = (current: string, trunc: number, chunk: Buffer): { next: string; nextTrunc: number } => {
      const chunkStr = chunk.toString('utf-8');
      if (current.length < maxBuffer) {
        const room = maxBuffer - current.length;
        if (chunkStr.length > room) {
          return { next: current + chunkStr.slice(0, room), nextTrunc: trunc + (chunkStr.length - room) };
        }
        return { next: current + chunkStr, nextTrunc: trunc };
      }
      return { next: current, nextTrunc: trunc + chunkStr.length };
    };

    let child;
    try {
      child = spawn(plan.exec, plan.args, {
        cwd: options.cwd ? resolve(normalize(options.cwd)) : undefined,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: !!plan.posix,
        windowsVerbatimArguments: !!plan.verbatim,
      });
    } catch {
      finish({
        command,
        stdout: '',
        stderr: '',
        exitCode: null,
        signal: null,
        timedOut: false,
        aborted: false,
        truncatedStdoutBytes: 0,
        truncatedStderrBytes: 0,
      });
      return;
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      const r = appendBounded(stdout, stdoutTrunc, chunk);
      stdout = r.next;
      stdoutTrunc = r.nextTrunc;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const r = appendBounded(stderr, stderrTrunc, chunk);
      stderr = r.next;
      stderrTrunc = r.nextTrunc;
    });
    child.on('error', () => {
      if (!done) child.kill('SIGKILL');
    });
    child.on('close', (code, signal) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      finish({
        command,
        stdout,
        stderr,
        exitCode: code,
        signal,
        timedOut,
        aborted,
        truncatedStdoutBytes: stdoutTrunc,
        truncatedStderrBytes: stderrTrunc,
      });
    });

    let timer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;

    timer = setTimeout(() => {
      if (done || child.pid === undefined) return;
      timedOut = true;
      if (plan.posix) {
        killPosixTree(child.pid, 'SIGTERM', child);
      } else {
        killWindowsTree(child.pid);
      }
      killTimer = setTimeout(() => {
        if (done || child.pid === undefined) return;
        if (plan.posix) {
          killPosixTree(child.pid, 'SIGKILL', child);
        } else {
          killWindowsTree(child.pid);
        }
      }, 2000);
      killTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();
    if (timeoutMs <= 0) clearTimeout(timer);

    if (options.signal) {
      const onAbort = () => {
        if (done || child.pid === undefined) return;
        aborted = true;
        if (plan.posix) {
          killPosixTree(child.pid, 'SIGTERM', child);
        } else {
          killWindowsTree(child.pid);
        }
      };
      if (options.signal.aborted) onAbort();
      else options.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}