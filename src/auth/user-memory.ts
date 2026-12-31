import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export interface UserMemory {
  enabled: boolean;
  facts: string[];
  recentTopic: string | null;
  updatedAt: string;
}

function usersDir(): string {
  return process.env.HYSA_USERS_DIR || path.join(os.homedir(), '.hysa', 'users');
}
const MAX_FACTS = 20;
const MAX_FACT_LEN = 160;

function memoryFile(userId: string): string {
  const safe = userId.replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(usersDir(), safe, 'memory.json');
}

function defaultMemory(): UserMemory {
  return { enabled: true, facts: [], recentTopic: null, updatedAt: new Date().toISOString() };
}

function ensureDirFor(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
}

export function loadUserMemory(userId: string): UserMemory {
  const file = memoryFile(userId);
  try {
    if (!fs.existsSync(file)) return defaultMemory();
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<UserMemory>;
    return {
      enabled: raw.enabled !== false,
      facts: Array.isArray(raw.facts) ? raw.facts.filter((f): f is string => typeof f === 'string').slice(0, MAX_FACTS) : [],
      recentTopic: typeof raw.recentTopic === 'string' ? raw.recentTopic.slice(0, 200) : null,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    };
  } catch {
    return defaultMemory();
  }
}

export function saveUserMemory(userId: string, mem: UserMemory): UserMemory {
  const file = memoryFile(userId);
  ensureDirFor(file);
  const clean: UserMemory = {
    enabled: mem.enabled !== false,
    facts: (mem.facts || []).map(f => String(f).trim().slice(0, MAX_FACT_LEN)).filter(Boolean).slice(-MAX_FACTS),
    recentTopic: mem.recentTopic ? String(mem.recentTopic).trim().slice(0, 200) : null,
    updatedAt: new Date().toISOString(),
  };
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return clean;
}

export function clearUserMemory(userId: string): UserMemory {
  return saveUserMemory(userId, { ...defaultMemory(), enabled: loadUserMemory(userId).enabled });
}

export function setUserMemoryEnabled(userId: string, enabled: boolean): UserMemory {
  const mem = loadUserMemory(userId);
  mem.enabled = !!enabled;
  return saveUserMemory(userId, mem);
}

function normalizeFact(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function mergeUserMemoryFacts(userId: string, newFacts: string[], recentTopic?: string | null): UserMemory {
  const mem = loadUserMemory(userId);
  if (!mem.enabled) return mem;
  const seen = new Set(mem.facts.map(normalizeFact));
  for (const f of newFacts || []) {
    const clean = String(f || '').trim().replace(/\s+/g, ' ').slice(0, MAX_FACT_LEN);
    if (!clean) continue;
    const key = normalizeFact(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    mem.facts.push(clean);
  }
  if (mem.facts.length > MAX_FACTS) mem.facts = mem.facts.slice(-MAX_FACTS);
  if (recentTopic && String(recentTopic).trim()) {
    mem.recentTopic = String(recentTopic).trim().slice(0, 200);
  }
  return saveUserMemory(userId, mem);
}

export function buildMemorySystemNote(displayName: string | undefined, mem: UserMemory | null | undefined): string | undefined {
  if (!mem || mem.enabled === false) return undefined;
  const name = (displayName || '').trim();
  const facts = (mem.facts || []).filter(Boolean).slice(-8);
  const topic = (mem.recentTopic || '').trim();
  if (!name && facts.length === 0 && !topic) return undefined;
  const lines: string[] = ['[User memory — private to this user. Use naturally only when relevant; never force into unrelated answers.]'];
  if (name) lines.push('- Name: ' + name);
  if (facts.length) lines.push('- Known facts/interests: ' + facts.join(' | '));
  if (topic) lines.push('- Last topic: ' + topic);
  lines.push('- If relevant, you may gently pick up the thread like a friend; otherwise ignore.');
  return lines.join('\n');
}

export function extractMemoryFactsHeuristic(userMessage: string, assistantReply: string): { facts: string[]; recentTopic: string | null } {
  const text = (userMessage || '').trim();
  const facts: string[] = [];
  const patterns: RegExp[] = [
    /\bmy name is\s+([A-Za-z\u0600-\u06FF][^.,\n]{1,40})/i,
    /\bi am\s+([A-Za-z\u0600-\u06FF][^.,\n]{1,60})/i,
    /\bi'?m\s+([A-Za-z\u0600-\u06FF][^.,\n]{1,60})/i,
    /\bi like\s+([^.,\n]{2,80})/i,
    /\bi love\s+([^.,\n]{2,80})/i,
    /\bi prefer\s+([^.,\n]{2,80})/i,
    /\bi work (?:as|on)\s+([^.,\n]{2,80})/i,
    /\bi(?:'m| am) (?:learning|studying)\s+([^.,\n]{2,80})/i,
    /(?:اسمي|انا اسمي)\s+([^.,\n]{1,40})/u,
    /(?:انا|أنا)\s+([^.,\n]{2,60})/u,
    /(?:احب|أحب)\s+([^.,\n]{2,80})/u,
    /(?:أفضل|افضل)\s+([^.,\n]{2,80})/u,
    /(?:أتعلم|اتعلم|أدرس|ادرس)\s+([^.,\n]{2,80})/u,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m && m[1]) {
      const f = m[1].trim().replace(/\s+/g, ' ').slice(0, 120);
      if (f && f.split(/\s+/).length <= 12) facts.push(m[0].trim().slice(0, 140));
    }
    if (facts.length >= 2) break;
  }
  const topicSource = (text || assistantReply || '').trim().replace(/\s+/g, ' ');
  const recentTopic = topicSource ? topicSource.slice(0, 120) : null;
  return { facts: facts.slice(0, 2), recentTopic };
}

export function getUserMemoryFilePath(userId: string): string {
  return memoryFile(userId);
}
