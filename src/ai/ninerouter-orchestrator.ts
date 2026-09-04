import { spawn, execSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const DEFAULT_9ROUTER_URL = 'http://localhost:20128';
const HEALTH_ENDPOINT = '/api/health';
const MAX_RETRIES = 30;
const RETRY_DELAY_MS = 1000;

async function checkHealth(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const response = await fetch(`${url.replace(/\/+$/, '')}${HEALTH_ENDPOINT}`, { signal: controller.signal });
    clearTimeout(timeout);
    if (response.ok) {
      const data = await response.json() as Record<string, unknown>;
      return data?.ok === true;
    }
  } catch {}
  return false;
}

function findGlobal9Router(): string | null {
  try {
    const cmd = process.platform === 'win32' ? 'where 9router' : 'which 9router';
    const result = execSync(cmd, { encoding: 'utf-8', timeout: 5000 }).trim().split('\n')[0].trim();
    if (result && existsSync(result)) return result;
    if (result && existsSync(result + '.cmd')) return result + '.cmd';
    if (result && existsSync(result + '.ps1')) return result + '.ps1';
  } catch {}
  const candidates = [
    join(homedir(), 'AppData', 'Roaming', 'npm', '9router.cmd'),
    join(homedir(), 'AppData', 'Roaming', 'npm', '9router'),
    join(homedir(), 'AppData', 'Roaming', 'npm', '9router.ps1'),
    join(process.env.LOCALAPPDATA || '', 'npm', '9router.cmd'),
    '/usr/local/bin/9router',
    '/usr/bin/9router',
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function getNinerouterUrl(): string {
  return process.env.NINEROUTER_URL || DEFAULT_9ROUTER_URL;
}

export async function ensureNinerouterRunning(): Promise<boolean> {
  const rootUrl = getNinerouterUrl();

  const alreadyRunning = await checkHealth(rootUrl);
  if (alreadyRunning) {
    console.log(`[9Router-Orchestrator] Already running at ${rootUrl}`);
    return true;
  }

  console.log(`[9Router-Orchestrator] 9Router not detected at ${rootUrl} — attempting auto-start...`);

  const binary = findGlobal9Router();
  if (!binary) {
    console.warn(`[9Router-Orchestrator] 9Router binary not found. Install with: npm install -g 9router`);
    console.warn(`[9Router-Orchestrator] Continuing without 9Router — HYSA will use other providers.`);
    return false;
  }

  console.log(`[9Router-Orchestrator] Starting 9Router: ${binary}`);

  try {
    const proc = spawn(binary, [], {
      detached: true,
      stdio: 'inherit',
      windowsHide: true,
      shell: true,
    });
    proc.unref();

    for (let i = 0; i < MAX_RETRIES; i++) {
      await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
      const healthy = await checkHealth(rootUrl);
      if (healthy) {
        console.log(`[9Router-Orchestrator] Started successfully at ${rootUrl} (${((i + 1) * RETRY_DELAY_MS / 1000).toFixed(0)}s)`);
        return true;
      }
    }

    console.warn(`[9Router-Orchestrator] Timed out after ${(MAX_RETRIES * RETRY_DELAY_MS / 1000).toFixed(0)}s — continuing without 9Router`);
    return false;
  } catch (err) {
    console.warn(`[9Router-Orchestrator] Spawn failed: ${(err as Error).message} — continuing without 9Router`);
    return false;
  }
}

const ENV_PATH = join(process.cwd(), '.env');

function readExistingEnv(): string {
  try {
    return readFileSync(ENV_PATH, 'utf-8');
  } catch {
    return '';
  }
}

function appendToEnv(content: string): void {
  try {
    writeFileSync(ENV_PATH, content, { flag: 'a' });
    console.log(`[9Router-Orchestrator] Appended to .env: ${ENV_PATH}`);
  } catch (err) {
    console.warn(`[9Router-Orchestrator] Could not write .env: ${(err as Error).message}`);
  }
}

export function ensureNinerouterEnvVar(): boolean {
  const existing = readExistingEnv();
  const lines = existing.split('\n').map(l => l.trim());
  for (const l of lines) {
    if (l.startsWith('NINEROUTER_API_KEY=')) {
      process.env.NINEROUTER_API_KEY = l.substring('NINEROUTER_API_KEY='.length).trim();
    }
  }
  const hasVar = lines.some(l => l.startsWith('NINEROUTER_URL='));
  if (hasVar) {
    console.log(`[9Router-Orchestrator] NINEROUTER_URL already present in .env`);
    return true;
  }
  if (process.env.NINEROUTER_URL) {
    console.log(`[9Router-Orchestrator] NINEROUTER_URL set via environment (${process.env.NINEROUTER_URL})`);
    return true;
  }
  const appendLine = `\n# 9Router server URL (auto-added by HYSA orchestrator)\nNINEROUTER_URL=${DEFAULT_9ROUTER_URL}\n`;
  appendToEnv(appendLine);
  process.env.NINEROUTER_URL = DEFAULT_9ROUTER_URL;
  console.log(`[9Router-Orchestrator] NINEROUTER_URL=${DEFAULT_9ROUTER_URL} written to .env`);
  return true;
}
