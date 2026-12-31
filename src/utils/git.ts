import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runProcessAsync } from './process.js';

export interface GitInfo {
  isRepo: boolean;
  branch: string | null;
  hasChanges: boolean;
  lastCommitMessage: string | null;
  remoteUrl: string | null;
}

let cachedGitInfo: GitInfo | null = null;
let lastGitCheck = 0;
const GIT_CACHE_TTL = 5000;

export function getGitInfo(rootDir: string): GitInfo {
  if (cachedGitInfo && Date.now() - lastGitCheck < GIT_CACHE_TTL) {
    return cachedGitInfo;
  }

  const gitRoot = findGitRoot(resolve(rootDir));
  if (!gitRoot) {
    cachedGitInfo = { isRepo: false, branch: null, hasChanges: false, lastCommitMessage: null, remoteUrl: null };
    lastGitCheck = Date.now();
    return cachedGitInfo;
  }

  try {
    const branch = execFileSync('git', ['branch', '--show-current'], { encoding: 'utf-8', cwd: rootDir }).trim() || null;
    const hasChanges = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf-8', cwd: rootDir }).trim().length > 0;
    let lastCommitMessage: string | null = null;
    let remoteUrl: string | null = null;

    try {
      lastCommitMessage = execFileSync('git', ['log', '-1', '--format=%s'], { encoding: 'utf-8', cwd: rootDir }).trim();
    } catch {}

    try {
      remoteUrl = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf-8', cwd: rootDir }).trim();
    } catch {}

    cachedGitInfo = { isRepo: true, branch, hasChanges, lastCommitMessage, remoteUrl };
    lastGitCheck = Date.now();
    return cachedGitInfo;
  } catch {
    cachedGitInfo = { isRepo: false, branch: null, hasChanges: false, lastCommitMessage: null, remoteUrl: null };
    lastGitCheck = Date.now();
    return cachedGitInfo;
  }
}

let cachedGitInfoAsync: GitInfo | null = null;
let lastGitCheckAsync = 0;

/**
 * Async, web-server-safe variant of getGitInfo: no execSync, bounded timeout
 * and output, and an optional AbortSignal (e.g. when the client disconnects).
 */
export async function getGitInfoAsync(rootDir: string, signal?: AbortSignal): Promise<GitInfo> {
  if (cachedGitInfoAsync && Date.now() - lastGitCheckAsync < GIT_CACHE_TTL) {
    return cachedGitInfoAsync;
  }

  const gitRoot = findGitRoot(resolve(rootDir));
  if (!gitRoot) {
    cachedGitInfoAsync = { isRepo: false, branch: null, hasChanges: false, lastCommitMessage: null, remoteUrl: null };
    lastGitCheckAsync = Date.now();
    return cachedGitInfoAsync;
  }

  const run = (command: string) =>
    runProcessAsync(command, { cwd: rootDir, timeoutMs: 5000, maxBufferBytes: 256 * 1024, signal });

  const branchResult = await run('git branch --show-current');
  const statusResult = await run('git status --porcelain');
  const logResult = await run('git log -1 --format=%s');
  const remoteResult = await run('git remote get-url origin');

  cachedGitInfoAsync = {
    isRepo: true,
    branch: branchResult.stdout.trim() || null,
    hasChanges: statusResult.stdout.trim().length > 0,
    lastCommitMessage: logResult.exitCode === 0 ? logResult.stdout.trim() : null,
    remoteUrl: remoteResult.exitCode === 0 ? remoteResult.stdout.trim() : null,
  };
  lastGitCheckAsync = Date.now();
  return cachedGitInfoAsync;
}

export function getCommitSuggestion(rootDir: string): string {
  try {
    const changes = execSync('git status --short', { encoding: 'utf-8', cwd: rootDir }).trim();
    if (!changes) return 'No changes to commit';

    const lines = changes.split('\n').slice(0, 5);
    const files = lines.map(l => l.trim().slice(2).trim());
    const types = new Set(lines.map(l => {
      const op = l.trim().slice(0, 1);
      if (op === 'M') return 'update';
      if (op === 'A') return 'add';
      if (op === 'D') return 'delete';
      if (op === 'R') return 'rename';
      return 'change';
    }));

    const typeStr = Array.from(types).join('/');
    const fileStr = files.length <= 3 ? files.join(', ') : `${files[0]}, ${files[1]} +${files.length - 2} more`;
    return `${typeStr}: ${fileStr}`;
  } catch {
    return '';
  }
}

function findGitRoot(dir: string): string | null {
  let current = dir;
  while (true) {
    try {
      const gitDir = join(current, '.git');
      if (existsSync(gitDir)) return current;
    } catch {
      return null;
    }
    const parent = join(current, '..');
    if (resolve(parent) === resolve(current)) return null;
    current = parent;
  }
}
