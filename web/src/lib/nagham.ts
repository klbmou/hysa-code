import { saveProfile } from './profile.js';
import { fetchPreferences, savePreferences } from './preferences.js';
import { MemoryManager } from '../utils/MemoryManager.js';
import { askNaghamEndpoint } from './nagham-endpoint.js';

export const COMPANION_USER_ID = 'local-user';

export interface CompanionProfile {
  name: string;
  age: string;
  preferences: string[];
  createdAt: number;
  updatedAt: number;
}

export interface PendingAction {
  actionId: string;
  tool: string;
  path: string;
  targetSnippet: string;
  replacementSnippet: string;
  status: string;
  createdAt: number;
}

export interface SystemStatus {
  provider: string;
  model: string;
  tier: string;
  git: { branch: string | null; hasChanges: boolean } | null;
}

export interface FallbackInfo {
  unhealthy: string[];
  lastError: { provider: string; model: string; reason: string; category: string } | null;
}

export type NaghamTone = 'violet' | 'amber' | 'sky' | 'pink' | 'neutral';

export interface NaghamEvent {
  id: string;
  kind: 'approval' | 'proactive' | 'system' | 'activity' | 'reply';
  title: string;
  body: string;
  time: number;
  badge: string;
  tone: NaghamTone;
  action?: PendingAction;
  dedupeKey?: string;
}

export interface ActivityRecord {
  id: string;
  text: string;
  time: number;
}

export const PREFERENCE_SUGGESTIONS = [
  'البرمجة',
  'القراءة',
  'الرياضة',
  'الموسيقى',
  'التصميم',
  'التقنية',
  'السفر',
  'الطعام',
] as const;

const PROFILE_KEY = 'hysa_companion_profile_v1';
const DRAFT_KEY = 'hysa_companion_draft_v1';
const ACTIVITY_KEY = 'hysa_companion_activity_v1';
const ACTIVITY_LIMIT = 20;
const FETCH_TIMEOUT_MS = 7000;
const CHAT_TIMEOUT_MS = 60000;

function readJSON<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable (private mode / quota) — companion keeps working in-memory
  }
}

function removeKey(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function loadCompanionProfile(): CompanionProfile | null {
  const parsed = readJSON<Partial<CompanionProfile>>(PROFILE_KEY);
  if (!parsed || typeof parsed.name !== 'string' || !parsed.name.trim()) return null;
  return {
    name: parsed.name.trim(),
    age: typeof parsed.age === 'string' ? parsed.age : '',
    preferences: Array.isArray(parsed.preferences)
      ? parsed.preferences.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [],
    createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
    updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
  };
}

export function saveCompanionProfile(profile: Omit<CompanionProfile, 'createdAt' | 'updatedAt'>): CompanionProfile {
  const existing = loadCompanionProfile();
  const now = Date.now();
  const full: CompanionProfile = {
    name: profile.name.trim(),
    age: profile.age.trim(),
    preferences: profile.preferences.map((p) => p.trim()).filter(Boolean),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  writeJSON(PROFILE_KEY, full);
  removeKey(DRAFT_KEY);
  return full;
}

export function loadCompanionDraft(): Partial<CompanionProfile> {
  const parsed = readJSON<Partial<CompanionProfile>>(DRAFT_KEY);
  if (!parsed || typeof parsed !== 'object') return {};
  const draft: Partial<CompanionProfile> = {};
  if (typeof parsed.name === 'string') draft.name = parsed.name;
  if (typeof parsed.age === 'string') draft.age = parsed.age;
  if (Array.isArray(parsed.preferences)) {
    draft.preferences = parsed.preferences.filter((p): p is string => typeof p === 'string');
  }
  return draft;
}

export function saveCompanionDraft(partial: Partial<CompanionProfile>): void {
  writeJSON(DRAFT_KEY, { ...loadCompanionDraft(), ...partial });
}

export function clearCompanionData(): void {
  removeKey(PROFILE_KEY);
  removeKey(DRAFT_KEY);
  removeKey(ACTIVITY_KEY);
}

// ── Haptics ────────────────────────────────────────────────────────
export type HapticKind = 'tap' | 'step' | 'success' | 'warn' | 'approve' | 'reject' | 'send';

const HAPTIC_PATTERNS: Record<HapticKind, number | number[]> = {
  tap: 12,
  step: [8, 20, 8],
  send: 10,
  approve: [14, 28, 14],
  reject: 26,
  warn: [30, 50, 30],
  success: [16, 40, 24],
};

export function haptic(kind: HapticKind = 'tap'): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(HAPTIC_PATTERNS[kind]);
    }
  } catch {
    // vibration unsupported (desktop / iOS) — silently ignore
  }
}

// ── Live agent data ────────────────────────────────────────────────
export async function fetchPendingActions(): Promise<PendingAction[]> {
  const res = await fetch('/api/agent/pending-actions', {
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`pending-actions failed (${res.status})`);
  const data = (await res.json()) as { actions?: PendingAction[] };
  return Array.isArray(data.actions) ? data.actions : [];
}

export async function resolvePendingAction(actionId: string, approved: boolean): Promise<boolean> {
  const res = await fetch('/api/agent/resolve-action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ actionId, approved }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) return false;
  const data = (await res.json()) as { ok?: boolean };
  return data.ok === true;
}

export async function fetchSystemStatus(): Promise<SystemStatus | null> {
  try {
    const res = await fetch('/api/status', { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      provider?: string;
      model?: string;
      tier?: string;
      git?: { branch?: string | null; hasChanges?: boolean } | null;
    };
    if (typeof data.provider !== 'string') return null;
    return {
      provider: data.provider,
      model: typeof data.model === 'string' ? data.model : '',
      tier: typeof data.tier === 'string' ? data.tier : '',
      git: data.git
        ? {
            branch: typeof data.git.branch === 'string' ? data.git.branch : null,
            hasChanges: data.git.hasChanges === true,
          }
        : null,
    };
  } catch {
    return null;
  }
}

export async function fetchFallbackStatus(): Promise<FallbackInfo | null> {
  try {
    const res = await fetch('/api/fallback', { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      unhealthy?: unknown;
      lastError?: FallbackInfo['lastError'];
    };
    const unhealthy = Array.isArray(data.unhealthy)
      ? data.unhealthy.filter((x): x is string => typeof x === 'string')
      : [];
    const lastError =
      data.lastError && typeof data.lastError === 'object' ? data.lastError : null;
    return { unhealthy, lastError };
  } catch {
    return null;
  }
}

export async function askNagham(message: string): Promise<string> {
  // Isolated Nagham surface only: no app field, no system prompt, no key.
  return askNaghamEndpoint(message, { timeoutMs: CHAT_TIMEOUT_MS });
}

// ── Activity log (real user/companion actions) ────────────────────
export function loadActivity(): ActivityRecord[] {
  const records = readJSON<ActivityRecord[]>(ACTIVITY_KEY);
  if (!Array.isArray(records)) return [];
  return records.filter(
    (r) => r && typeof r.text === 'string' && typeof r.time === 'number' && typeof r.id === 'string',
  );
}

export function recordActivity(text: string): ActivityRecord[] {
  const record: ActivityRecord = { id: newId('log'), text, time: Date.now() };
  const next = [record, ...loadActivity()].slice(0, ACTIVITY_LIMIT);
  writeJSON(ACTIVITY_KEY, next);
  return next;
}

// ── Memory bridge (local memory + server prefs) ────────────────────
export function pushProfileToMemory(profile: CompanionProfile): void {
  try {
    saveProfile(COMPANION_USER_ID, profile.name, profile.age, '');
  } catch {
    // profile storage best-effort
  }
  try {
    const memory = MemoryManager.bind(COMPANION_USER_ID);
    memory.addCustomFact(`User's name is ${profile.name}.`);
    if (profile.age) memory.addCustomFact(`User is ${profile.age} years old.`);
    for (const pref of profile.preferences) memory.addCustomFact(`User prefers ${pref}.`);
  } catch {
    // memory best-effort
  }
  void syncPreferencesToServer(profile).catch(() => undefined);
}

async function syncPreferencesToServer(profile: CompanionProfile): Promise<void> {
  const existing = await fetchPreferences(COMPANION_USER_ID);
  const merged = [...(existing?.memoryFacts ?? [])];
  const add = (fact: string) => {
    if (!merged.some((f) => f.fact.toLowerCase() === fact.toLowerCase())) {
      merged.push({ fact, createdAt: Date.now() });
    }
  };
  add(`User's name is ${profile.name}.`);
  if (profile.age) add(`User is ${profile.age} years old.`);
  for (const pref of profile.preferences) add(`User prefers ${pref}.`);
  await savePreferences(COMPANION_USER_ID, { memoryFacts: merged });
}

// ── Derived live state → feed events ───────────────────────────────
export function toolLabel(tool: string): string {
  if (tool === 'replace_block') return 'تعديل ملف';
  if (tool === 'write_file') return 'كتابة ملف';
  return tool;
}

export function actionToEvent(action: PendingAction): NaghamEvent {
  return {
    id: `approval-${action.actionId}`,
    kind: 'approval',
    title: `${toolLabel(action.tool)}: ${action.path}`,
    body: 'الوكيل يطلب إذنك قبل التنفيذ. راجع المقترح ثم اختر.',
    time: action.createdAt,
    badge: 'مطلوب إذن',
    tone: 'amber',
    action,
  };
}

export function activityToEvent(record: ActivityRecord): NaghamEvent {
  return {
    id: record.id,
    kind: 'activity',
    title: 'سجل نغم',
    body: record.text,
    time: record.time,
    badge: 'سجل',
    tone: 'neutral',
  };
}

export function deriveProactiveEvents(opts: {
  profile: CompanionProfile;
  pending: PendingAction[];
  status: SystemStatus | null;
  fallback: FallbackInfo | null;
  sessionStart: number;
  now: number;
}): NaghamEvent[] {
  const { profile, pending, status, fallback, sessionStart, now } = opts;
  const events: NaghamEvent[] = [];
  const name = profile.name || 'صديقي';

  const hour = new Date(sessionStart).getHours();
  const greeting = hour >= 5 && hour < 12 ? 'صباح الخير يا' : 'مساء الخير يا';
  const prefsNote =
    profile.preferences.length > 0
      ? `اهتماماتك محفوظة: ${profile.preferences.slice(0, 3).join('، ')}.`
      : 'أخبرني باهتماماتك من الإعدادات لأخصص ما تحتاجه.';
  const pendingNote =
    pending.length > 0
      ? `لديك ${pending.length === 1 ? 'طلب موافقة واحد' : `${pending.length} طلبات موافقة`} بانتظار قرارك.`
      : 'لا توجد طلبات معلّقة الآن.';
  events.push({
    id: `greet-${sessionStart}`,
    kind: 'proactive',
    title: `${greeting} ${name} ✨`,
    body: `${pendingNote} ${prefsNote}`,
    time: sessionStart,
    badge: 'استباقي',
    tone: 'violet',
    dedupeKey: `greet-${sessionStart}`,
  });

  const sessionMs = now - sessionStart;
  const breakEveryMs = 45 * 60 * 1000;
  if (sessionMs >= breakEveryMs) {
    const bucket = Math.floor(sessionMs / breakEveryMs);
    events.push({
      id: `break-${bucket}`,
      kind: 'proactive',
      title: 'وقت استراحة قصيرة؟ ☕',
      body: `أنت معي منذ ${Math.round(sessionMs / 60000)} دقيقة. خذ نفَساً عميقاً ومدّد ظهرك، وسأواصل المراقبة.`,
      time: sessionStart + bucket * breakEveryMs,
      badge: 'استباقي',
      tone: 'violet',
      dedupeKey: `break-${bucket}`,
    });
  }

  if (fallback && fallback.unhealthy.length > 0) {
    const list = fallback.unhealthy.join('، ');
    events.push({
      id: `prov-${fallback.unhealthy.join('|')}`,
      kind: 'system',
      title: 'تنبيه: مزود غير مستقر',
      body: `المزودون التالون بحالة غير صحية حالياً: ${list}. سأجرّب البدائل تلقائياً عند الحاجة.`,
      time: now,
      badge: 'حالة النظام',
      tone: 'amber',
      dedupeKey: `prov-${fallback.unhealthy.join('|')}`,
    });
  }

  if (status?.git && status.git.hasChanges && status.git.branch) {
    events.push({
      id: `git-${status.git.branch}`,
      kind: 'system',
      title: 'تغييرات غير مُرقّاة',
      body: `الفرع ${status.git.branch} يحتوي على تغييرات لم تُحفظ في commit بعد.`,
      time: now,
      badge: 'حالة النظام',
      tone: 'sky',
      dedupeKey: `git-${status.git.branch}`,
    });
  }

  return events;
}

export function formatRelativeTime(ts: number, now: number): string {
  const sec = Math.max(0, Math.floor((now - ts) / 1000));
  if (sec < 15) return 'الآن';
  if (sec < 60) return `منذ ${sec} ثانية`;
  const min = Math.floor(sec / 60);
  if (min < 60) {
    if (min === 1) return 'منذ دقيقة';
    if (min === 2) return 'منذ دقيقتين';
    if (min <= 10) return `منذ ${min} دقائق`;
    return `منذ ${min} دقيقة`;
  }
  const hr = Math.floor(min / 60);
  if (hr < 24) {
    if (hr === 1) return 'منذ ساعة';
    if (hr === 2) return 'منذ ساعتين';
    if (hr <= 10) return `منذ ${hr} ساعات`;
    return `منذ ${hr} ساعة`;
  }
  const day = Math.floor(hr / 24);
  if (day === 1) return 'منذ يوم';
  if (day === 2) return 'منذ يومين';
  if (day <= 10) return `منذ ${day} أيام`;
  return `منذ ${day} يوماً`;
}
