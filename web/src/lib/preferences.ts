export interface MemoryFactRecord {
  fact: string;
  createdAt: number;
}

export type VerbosityLevel = 'Concise' | 'Balanced' | 'Detailed';
export type AiTone = 'Professional' | 'Friendly / Supportive' | 'Witty / Humorous' | 'Academic';
export type ContextWindow = 'Last 5' | 'Last 10' | 'Full Context';
export type ThemeChoice = 'Light' | 'Dark' | 'System Default';
export type LanguageChoice = 'en' | 'ar' | 'fr';
export type FontSize = 'Small' | 'Medium' | 'Large';
export type CodeTheme = 'Dracula' | 'GitHub Dark' | 'One Dark';

export interface UserPreferences {
  theme: string;
  language: LanguageChoice;
  memoryFacts: MemoryFactRecord[];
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

export const PREFERENCE_DEFAULTS: UserPreferences = {
  theme: 'dark',
  language: 'en',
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

export async function fetchPreferences(userId: string): Promise<UserPreferences | null> {
  try {
    const res = await fetch(`/api/preferences/${encodeURIComponent(userId)}`, {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    return await res.json() as UserPreferences;
  } catch {
    return null;
  }
}

export async function savePreferences(
  userId: string,
  prefs: Partial<UserPreferences>,
): Promise<UserPreferences | null> {
  try {
    const res = await fetch(`/api/preferences/${encodeURIComponent(userId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(prefs),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    return await res.json() as UserPreferences;
  } catch {
    return null;
  }
}
