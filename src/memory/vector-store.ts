/**
 * vector-store.ts — Local vector memory (RAG) for HYSA.
 *
 * A dependency-free, deterministic local vector store that indexes successful
 * HIL plans alongside the code they produced, and recalls them as few-shot
 * references before a new plan is generated. Storage is a plain JSON file on
 * disk; "embeddings" are feature-hashed term vectors (no network, no model).
 *
 * Retrieval flow:
 *   task prompt → embed() → cosine() over stored vectors → topK records →
 *   hilRagContext() renders them as a few-shot block for the HIL engine.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const RAG_EMBED_DIM = 256;
export const RAG_HEADER = '[RAG — PAST SUCCESSFUL HIL PLANS]';
export const RAG_DB_NAME = 'hysa-hil-vector-store.json';

/** Serializable snapshot of a validated HIL plan (kept small on purpose). */
export interface HilSnapshot {
  version: string;
  intent: string;
  goal: string;
  components: string[];
  safety: string[];
  steps: string[];
}

export type MemoryKind = 'hil-plan' | 'code-snippet';

export interface MemoryRecord {
  id: string;
  kind: MemoryKind;
  /** The original task prompt / query. */
  prompt: string;
  /** One-line summary of what was built. */
  summary: string;
  source?: string;
  tags?: string[];
  /** The validated HIL plan (null for non-plan records). */
  plan: HilSnapshot | null;
  /** Concatenated code text, included in the embedding for retrieval. */
  codeText: string;
  createdAt: number;
  /** Stored normalized embedding (deterministic). */
  vector: number[];
}

export interface MemoryResult {
  record: MemoryRecord;
  score: number;
}

export interface VectorStoreOptions {
  filePath?: string;
  dim?: number;
}

export interface AddHilSuccessInput {
  prompt: string;
  plan: UnknownPlan;
  files: Array<{ name: string; content: string }>;
  summary?: string;
  source?: string;
  tags?: string[];
}

/** Minimal structural surface we read off a HIL plan (schema-agnostic). */
interface UnknownPlan {
  version: string;
  intent: { summary: string; goal: string };
  blueprint: { components: Array<{ asset: string }> };
  safetyAndConstraints: Array<{ rule: string }>;
  executionPlan: Array<{ action: string }>;
}

// ── Vector primitives ─────────────────────────────────────────────────────

/** FNV-1a 32-bit hash → unsigned int (deterministic across platforms). */
export function hashToken(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Deterministic tokenizer: splits words, strips punctuation, keeps Arabic
 * tokens (len >= 2), and keeps CamelCase/snake_case code identifiers as tokens.
 * Unicode-cased length filtering makes Arabic "الفيزياء" one token while
 * dropping noise like "a"/"the".
 */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const m of text.matchAll(/[A-Za-z\u0600-\u06FF][A-Za-z0-9_\u0600-\u06FF]*/g)) {
    const tok = m[0];
    if (tok.length >= 2 && !/^(ok|no|yes|in|on|at)$/i.test(tok)) {
      tokens.push(tok.toLowerCase());
    }
  }
  return tokens;
}

/** Feature-hashed bag-of-tokens vector, L2-normalized. */
export function embed(text: string, dim: number = RAG_EMBED_DIM): number[] {
  const vec = new Array<number>(dim).fill(0);
  for (const tok of new Set(tokenize(text))) {
    const idx = hashToken('i:' + tok) % dim;
    const sign = (hashToken('s:' + tok) & 1) === 0 ? 1 : -1;
    vec[idx] += sign;
  }
  // L2 normalize (in place, deterministic order).
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm > 1e-12) {
    for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  }
  return vec;
}

/** Cosine similarity between two equal-length embeddings. */
export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

// ── Persistence ───────────────────────────────────────────────────────────

interface PersistedStore {
  schemaVersion: number;
  dim: number;
  records: Array<Omit<MemoryRecord, 'vector'> & { vector?: number[] }>;
}

function defaultFilePath(root: string): string {
  return existsSync(root) ? `${root}/${RAG_DB_NAME}` : RAG_DB_NAME;
}

// ── Store API ─────────────────────────────────────────────────────────────

export interface VectorStore {
  readonly filePath: string | null;
  readonly dim: number;
  readonly size: number;
  add(input: {
    kind: MemoryKind;
    prompt: string;
    summary: string;
    codeText: string;
    plan?: HilSnapshot | null;
    source?: string;
    tags?: string[];
  }): MemoryRecord;
  addHilSuccess(input: AddHilSuccessInput): MemoryRecord;
  search(query: string, opts?: { topK?: number; minScore?: number; kinds?: MemoryKind[] }): MemoryResult[];
  get(id: string): MemoryRecord | undefined;
  remove(id: string): boolean;
  clear(): void;
  load(): void;
  save(): void;
  toJSON(): PersistedStore;
}

export function createVectorStore(options?: VectorStoreOptions): VectorStore {
  const filePath = options?.filePath ?? null;
  const dim = options?.dim ?? RAG_EMBED_DIM;
  let records: MemoryRecord[] = [];
  let sequence = 0;

  const readPersisted = (): PersistedStore | null => {
    if (!filePath || !existsSync(filePath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as PersistedStore;
      if (parsed.schemaVersion !== 1) return null;
      if (!Array.isArray(parsed.records)) return null;
      return parsed;
    } catch {
      return null;
    }
  };

  const makeRecord = (input: {
    kind: MemoryKind;
    prompt: string;
    summary: string;
    codeText: string;
    plan?: HilSnapshot | null;
    source?: string;
    tags?: string[];
  }): MemoryRecord => {
    sequence += 1;
    const id = `${input.kind}-${Date.now().toString(36)}-${sequence}`;
    return {
      id,
      kind: input.kind,
      prompt: input.prompt,
      summary: input.summary,
      source: input.source,
      tags: input.tags,
      plan: input.plan ?? null,
      codeText: input.codeText,
      createdAt: Date.now(),
      vector: embed(`${input.prompt}\n${input.summary}\n${input.codeText}`, dim),
    };
  };

  return {
    get filePath() {
      return filePath;
    },
    get dim() {
      return dim;
    },
    get size() {
      return records.length;
    },
    add(input) {
      const rec = makeRecord(input);
      records.push(rec);
      return rec;
    },
    addHilSuccess(input) {
      const codeText = (input.files || [])
        .map(f => `=== ${f.name} ===\n${f.content}`)
        .join('\n');
      const plan: HilSnapshot | null = input.plan
        ? {
            version: input.plan.version,
            intent: input.plan.intent?.summary ?? '',
            goal: input.plan.intent?.goal ?? '',
            components: (input.plan.blueprint?.components ?? []).map(c => c.asset),
            safety: (input.plan.safetyAndConstraints ?? []).map(s => s.rule),
            steps: (input.plan.executionPlan ?? []).map(s => s.action),
          }
        : null;
      return this.add({
        kind: 'hil-plan',
        prompt: input.prompt,
        summary: input.summary ?? input.plan?.intent?.summary ?? input.prompt,
        source: input.source,
        tags: input.tags,
        codeText,
        plan,
      });
    },
    search(query, opts = {}) {
      const topK = opts.topK ?? 5;
      const minScore = opts.minScore ?? 0;
      const kinds = opts.kinds;
      const qv = embed(query, dim);
      return records
        .filter(r => !kinds || kinds.includes(r.kind))
        .map(r => ({ record: r, score: cosine(qv, r.vector) }))
        .filter(r => r.score >= minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
    },
    get(id) {
      return records.find(r => r.id === id);
    },
    remove(id) {
      const before = records.length;
      records = records.filter(r => r.id !== id);
      return records.length < before;
    },
    clear() {
      records = [];
      sequence = 0;
    },
    load() {
      const persisted = readPersisted();
      if (!persisted) return;
      try {
        records = persisted.records
          .filter(
            (r): r is Omit<MemoryRecord, 'vector'> & { vector: number[] } =>
              Array.isArray(r.vector) && r.vector.length === dim,
          )
          .map((r, i) => ({ ...r, id: r.id || `restored-${i}` }));
      } catch {
        // Fail-open: never let a corrupt persisted file break the store.
        records = [];
      }
    },
    save() {
      if (!filePath) return;
      try {
        mkdirSync(dirname(filePath), { recursive: true });
        writeFileSync(filePath, JSON.stringify(this.toJSON(), null, 2), 'utf8');
      } catch {
        // Fail-open: persist failure must never crash the caller.
      }
    },
    toJSON(): PersistedStore {
      return { schemaVersion: 1, dim, records };
    },
  };
}

// ── RAG context builder ───────────────────────────────────────────────────

export interface RagContextOptions {
  topK?: number;
  minScore?: number;
  maxChars?: number;
}

/**
 * Queries the store for semantically similar past successful tasks and renders
 * them as a few-shot block for the HIL engine. Returns '' when no hit clears
 * the similarity floor, so the caller can omit the block from the prompt.
 */
export function hilRagContext(
  store: VectorStore,
  query: string,
  opts: RagContextOptions = {},
): string {
  const topK = opts.topK ?? 2;
  const minScore = opts.minScore ?? 0.02;
  const maxChars = opts.maxChars ?? 6000;

  const hits = store.search(query, { topK, minScore });
  if (hits.length === 0) return '';

  const blocks: string[] = [];
  let budget = maxChars;
  for (const { record: r, score } of hits) {
    const block = renderRecordBlock(r, score);
    if (budget - block.length < 0) break;
    budget -= block.length + 2;
    blocks.push(block);
    if (budget < 800) break;
  }
  if (blocks.length === 0) return '';
  return `${RAG_HEADER}\n${blocks.join('\n')}\n[END RAG]`;
}

function renderRecordBlock(r: MemoryRecord, score: number): string {
  const planLines: string[] = [];
  if (r.plan) {
    planLines.push(`  intent: ${r.plan.intent}`);
    planLines.push(`  goal: ${r.plan.goal}`);
    planLines.push(`  components: ${r.plan.components.join(', ')}`);
    if (r.plan.safety.length > 0) planLines.push(`  safety: ${r.plan.safety.join(' | ')}`);
    if (r.plan.steps.length > 0) planLines.push(`  steps: ${r.plan.steps.join(' → ')}`);
  }
  const code = r.codeText
    .split('\n')
    .slice(0, 40)
    .join('\n');
  return (
    `TASK: ${r.prompt}\n` +
    `SUMMARY: ${r.summary}\n` +
    `SIMILARITY: ${score.toFixed(3)}\n` +
    (planLines.length > 0 ? `HIL PLAN:\n${planLines.join('\n')}\n` : '') +
    `CODE SNIPPET:\n${code}`
  );
}

/**
 * Convenience: builds a store rooted at a benchmark/data directory and loads
 * any existing persisted store from `<root>/hysa-hil-vector-store.json`.
 */
export function openVectorStore(rootDir?: string): VectorStore {
  const store = createVectorStore({ filePath: rootDir ? defaultFilePath(rootDir) : undefined });
  store.load();
  return store;
}