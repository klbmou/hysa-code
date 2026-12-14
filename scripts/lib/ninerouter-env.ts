/**
 * ninerouter-env.ts — Shared strict 9Router environment loader for benchmark scripts.
 *
 * Reads NINEROUTER_API_KEY / NINE_ROUTER_API_KEY / API_KEY strictly from the
 * project `.env` then `.env.local` (local overrides repo). Missing or placeholder
 * keys throw so callers fail loudly instead of silently degrading.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export interface NinerouterEnv {
  apiKey: string;
  rootUrl: string;
  baseUrl: string;
}

export const DEFAULT_NINEROUTER_URL = 'http://localhost:20128';
const ENV_FILES = ['.env', '.env.local'];
const KEY_CANDIDATES = ['NINEROUTER_API_KEY', 'NINE_ROUTER_API_KEY', 'API_KEY'];

export function parseDotEnv(filePath: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const content = readFileSync(filePath, 'utf-8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    vars[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
  }
  return vars;
}

export function isRealApiKey(value: string | undefined): boolean {
  if (!value) return false;
  const v = value.trim();
  return v.length >= 16 && !/YOUR_|HERE|PLACEHOLDER|<.+>|\*{2,}/i.test(v);
}

/**
 * Load the 9Router API key + base URL. `.env.local` wins over `.env`.
 * Throws with an actionable message when the key is missing/placeholder.
 */
export function loadNinerouterEnv(): NinerouterEnv {
  const vars: Record<string, string> = {};
  for (const f of ENV_FILES) {
    const p = join(process.cwd(), f);
    if (existsSync(p)) Object.assign(vars, parseDotEnv(p));
  }

  const apiKey = KEY_CANDIDATES.map(k => vars[k]).find(k => isRealApiKey(k));
  if (!apiKey) {
    throw new Error(
      `9Router API key missing from ${ENV_FILES.join(' / ')} — set NINEROUTER_API_KEY (or NINE_ROUTER_API_KEY / API_KEY).`,
    );
  }

  const rawUrl = (vars.NINEROUTER_URL || DEFAULT_NINEROUTER_URL).trim();
  const rootUrl = rawUrl.replace(/\/+$/, '').replace(/\/v1$/i, '');
  return { apiKey, rootUrl, baseUrl: `${rootUrl}/v1` };
}

/** Rough token estimate (used only when the provider omits usage). */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.round(text.length / 4));
}