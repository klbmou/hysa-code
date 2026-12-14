import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const CONFIG_DIR = join(homedir(), '.hysa');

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
    if (!existsSync(CONFIG_DIR)) mkdirSync(CONFIG_DIR, { recursive: true });
  } catch {
    // non-fatal
  }
}

function prefPath(userId: string): string {
  // Sanitize any path separators from the userId to avoid traversal
  const safeId = String(userId || 'default').replace(/[\\/]/g, '_');
  return join(CONFIG_DIR, `prefs_${safeId}.json`);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function sanitizeMemory(facts: unknown): MemoryFactShape[] {
  if (!Array.isArray(facts)) return [];
  const out: MemoryFactShape[] = [];
  for (const f of facts) {
    if (f && typeof f === 'object') {
      const rec = f as Record<string, unknown>;
      if (typeof rec.fact === 'string' && rec.fact.trim()) {
        out.push({
          fact: rec.fact.trim().slice(0, 2000),
          createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
        });
      }
    }
  }
  return out;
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
    theme: typeof raw.theme === 'string' ? raw.theme.slice(0, 50) : current.theme,
    language: oneOf(raw.language, LANGUAGES, current.language || 'en'),
    provider: typeof raw.provider === 'string' ? raw.provider.slice(0, 100) : current.provider,
    model: typeof raw.model === 'string' ? raw.model.slice(0, 200) : current.model,
    memoryFacts: sanitizeMemory(raw.memoryFacts),
    verbosity: oneOf(raw.verbosity, VERBOSITY_LEVELS, current.verbosity),
    tone: oneOf(raw.tone, TONES, current.tone),
    contextWindow: oneOf(raw.contextWindow, CONTEXT_WINDOWS, current.contextWindow),
    autoMemory: typeof raw.autoMemory === 'boolean' ? raw.autoMemory : current.autoMemory,
    fontSize: oneOf(raw.fontSize, FONT_SIZES, current.fontSize),
    codeTheme: oneOf(raw.codeTheme, CODE_THEMES, current.codeTheme),
    customSystemPrompt: typeof raw.customSystemPrompt === 'string' ? raw.customSystemPrompt.slice(0, 10000) : current.customSystemPrompt,
    systemPromptEnabled: typeof raw.systemPromptEnabled === 'boolean' ? raw.systemPromptEnabled : current.systemPromptEnabled,
    searchEnabled: typeof raw.searchEnabled === 'boolean' ? raw.searchEnabled : current.searchEnabled,
  };
}

export function loadPreferences(userId: string): UserPreferences {
  try {
    const path = prefPath(userId);
    if (existsSync(path)) {
      const raw = readFileSync(path, 'utf-8');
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
  const merged = sanitize({ ...current, ...prefs }, current);
  try {
    ensureDir();
    writeFileSync(prefPath(userId), JSON.stringify(merged, null, 2), 'utf-8');
  } catch (err) {
    // non-fatal persistence error; return merged so UI still works in-memory
    console.warn(`[prefs] failed to persist for ${userId}:`, (err as Error).message);
  }
  return merged;
}
