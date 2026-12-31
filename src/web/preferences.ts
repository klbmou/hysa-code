import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, chmodSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';

const CONFIG_DIR = join(homedir(), '.hysa');
const MAX_PREF_BYTES = 64 * 1024;
const MAX_FACTS = 50;

export type VerbosityLevel = 'Concise' | 'Balanced' | 'Detailed';
export type AiTone = 'Professional' | 'Friendly / Supportive' | 'Witty / Humorous' | 'Academic';
export type ContextWindow = 'Last 5' | 'Last 10' | 'Full Context';
export type ThemeChoice = 'Light' | 'Dark' | 'System Default';
export type FontSize = 'Small' | 'Medium' | 'Large';
export type CodeTheme = 'Dracula' | 'GitHub Dark' | 'One Dark';

export type LanguageChoice = 'en' | 'ar' | 'fr';

export interface MemoryFactShape {
  fact: string;
  createdAt: number;
}

export interface UserPreferences {
  theme: string;
  language: LanguageChoice;
  provider: string;
  model: string;
  memoryFacts: MemoryFactShape[];
  verbosity: VerbosityLevel;
  tone: AiTone;
  contextWindow: ContextWindow;
  autoMemory: boolean;
  fontSize: FontSize;
  codeTheme: CodeTheme;
  customSystemPrompt: string;
  systemPromptEnabled: boolean;
  searchEnabled: boolean;
}

const DEFAULTS: UserPreferences = {
  theme: 'dark',
  language: 'en',
  provider: 'HYSA',
  model: 'hysa-pro',
  memoryFacts: [],
  verbosity: 'Balanced',
  tone: 'Friendly / Supportive',
  contextWindow: 'Last 10',
  autoMemory: true,
  fontSize: 'Medium',
  codeTheme: 'Dracula',
  customSystemPrompt: '',
  systemPromptEnabled: false,
  searchEnabled: true,
};

function ensureDir(): void {
  try {
    if (!existsSync(CONFIG_DIR)) mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    try { chmodSync(CONFIG_DIR, 0o700); } catch { /* noop */ }
  } catch {
    // non-fatal
  }
}

function isValidUserId(userId: unknown): userId is string {
  if (typeof userId !== 'string') return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,127}$/.test(userId)) return false;
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(userId)) return false;
  return true;
}

function prefPath(userId: string): string {
  const safeId = isValidUserId(userId) ? userId : 'local';
  const base = resolve(CONFIG_DIR);
  const full = resolve(base, `prefs_${safeId}.json`);
  const prefix = base.endsWith(sep) ? base : base + sep;
  if (!full.startsWith(prefix)) throw new Error('Invalid user id');
  return full;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function cleanText(input: unknown, max: number): string {
  return String(input ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function sanitizeMemory(facts: unknown): MemoryFactShape[] {
  if (!Array.isArray(facts)) return [];
  const out: MemoryFactShape[] = [];
  for (const f of facts.slice(-MAX_FACTS)) {
    if (f && typeof f === 'object') {
      const rec = f as Record<string, unknown>;
      if (typeof rec.fact === 'string' && rec.fact.trim()) {
        out.push({
          fact: cleanText(rec.fact, 500),
          createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
        });
      }
    }
  }
  return out.slice(-MAX_FACTS);
}

const VERBOSITY_LEVELS = ['Concise', 'Balanced', 'Detailed'] as const;
const TONES = ['Professional', 'Friendly / Supportive', 'Witty / Humorous', 'Academic'] as const;
const CONTEXT_WINDOWS = ['Last 5', 'Last 10', 'Full Context'] as const;
const THEMES = ['Light', 'Dark', 'System Default'] as const;
const LANGUAGES = ['en', 'ar', 'fr'] as const;
const FONT_SIZES = ['Small', 'Medium', 'Large'] as const;
const CODE_THEMES = ['Dracula', 'GitHub Dark', 'One Dark'] as const;

function sanitize(raw: Record<string, unknown>, current: UserPreferences): UserPreferences {
  return {
    theme: typeof raw.theme === 'string' ? cleanText(raw.theme, 50) : current.theme,
    language: oneOf(raw.language, LANGUAGES, current.language || 'en'),
    provider: typeof raw.provider === 'string' ? cleanText(raw.provider, 100) : current.provider,
    model: typeof raw.model === 'string' ? cleanText(raw.model, 200) : current.model,
    memoryFacts: sanitizeMemory(raw.memoryFacts),
    verbosity: oneOf(raw.verbosity, VERBOSITY_LEVELS, current.verbosity),
    tone: oneOf(raw.tone, TONES, current.tone),
    contextWindow: oneOf(raw.contextWindow, CONTEXT_WINDOWS, current.contextWindow),
    autoMemory: typeof raw.autoMemory === 'boolean' ? raw.autoMemory : current.autoMemory,
    fontSize: oneOf(raw.fontSize, FONT_SIZES, current.fontSize),
    codeTheme: oneOf(raw.codeTheme, CODE_THEMES, current.codeTheme),
    customSystemPrompt: typeof raw.customSystemPrompt === 'string' ? cleanText(raw.customSystemPrompt, 4000) : current.customSystemPrompt,
    systemPromptEnabled: typeof raw.systemPromptEnabled === 'boolean' ? raw.systemPromptEnabled : current.systemPromptEnabled,
    searchEnabled: typeof raw.searchEnabled === 'boolean' ? raw.searchEnabled : current.searchEnabled,
  };
}

export function loadPreferences(userId: string): UserPreferences {
  try {
    const path = prefPath(userId);
    if (existsSync(path)) {
      const raw = readFileSync(path, 'utf-8');
      if (raw.length > MAX_PREF_BYTES) return { ...DEFAULTS, memoryFacts: [] };
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return sanitize(parsed, DEFAULTS);
    }
  } catch {
    // fall through to defaults
  }
  return { ...DEFAULTS, memoryFacts: [] };
}

export function savePreferences(userId: string, prefs: Partial<UserPreferences>): UserPreferences {
  const current = loadPreferences(userId);
  const merged = sanitize({ ...current, ...(prefs as Record<string, unknown>) }, current);
  try {
    ensureDir();
    const path = prefPath(userId);
    const json = JSON.stringify(merged, null, 2);
    if (json.length > MAX_PREF_BYTES) throw new Error('Preferences too large');
    const tmp = path + '.tmp-' + process.pid + '-' + Date.now();
    writeFileSync(tmp, json, { encoding: 'utf-8', mode: 0o600 });
    renameSync(tmp, path);
    try { chmodSync(path, 0o600); } catch { /* noop */ }
  } catch {
    // non-fatal persistence error; return merged so UI still works in-memory
  }
  return merged;
}
