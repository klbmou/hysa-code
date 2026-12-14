/**
 * vector-memory.ts — Local long-term vector memory for successful code.
 *
 * HYSA stores, indexes, and retrieves verified past code snippets — successful
 * IQ benchmark outputs (`hysa-benchmarks/iq-tests/**`) and clean golden UI
 * templates (`knowledge/templates/**`) — so future generations can be grounded
 * in proven patterns instead of being rebuilt from scratch.
 *
 * Retrieval is a lightweight token-based cosine similarity over a deterministic
 * vocabulary (no external embeddings, no network). Each entry is vectorized as
 * the L2-normalized token counts of its title + tags + content; Arabic and
 * English tokens are both tokenized. Persistence is a JSON store
 * (`hysa-benchmarks/vector-memory.json`).
 *
 * The pipeline (`eval-hysa-iq.ts`, `benchmark-tiers.ts`) injects the top hits
 * as a `[FEW-SHOT REFERENCES]` block into the model context via
 * `fewShotPrompt(query)`.
 */
import { readFileSync, writeFileSync, mkdirSync, statSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// ── Configuration ─────────────────────────────────────────────────────────────

interface VectorMemoryConfig {
  storageFile: string;
  iqTestsRoot: string;
  templatesRoot: string;
}

/** Banner injected above retrieved few-shot references in prompts. */
export const FEW_SHOT_HEADER = '[FEW-SHOT REFERENCES — PAST VERIFIED SUCCESSES]';

const DEFAULT_CONFIG: VectorMemoryConfig = {
  storageFile: join(process.cwd(), 'hysa-benchmarks', 'vector-memory.json'),
  iqTestsRoot: join(process.cwd(), 'hysa-benchmarks', 'iq-tests'),
  templatesRoot: join(process.cwd(), 'knowledge', 'templates'),
};

let config: VectorMemoryConfig = { ...DEFAULT_CONFIG };
let storeCache: MemoryEntry[] | null = null;

/** Override storage/index roots (used by unit tests for sandboxing). */
export function configureVectorMemory(opts?: Partial<VectorMemoryConfig>): void {
  config = { ...config, ...(opts ?? {}) };
  storeCache = null;
}

/** Drop any cached store so the next load re-reads (or re-indexes) from disk. */
export function resetVectorMemory(): void {
  storeCache = null;
}

// ── Model ─────────────────────────────────────────────────────────────────────

export interface MemoryEntry {
  /** Stable unique id — the entry's origin path. */
  id: string;
  title: string;
  tags: string[];
  source: string;
  kind: 'component' | 'template' | 'app' | 'snippet';
  text: string;
  createdAt: string;
}

export interface MemoryMatch {
  entry: MemoryEntry;
  score: number;
}

// ── Tokenization & vectors (deterministic, no external deps) ─────────────────

/** English/general tokens (min length 3) plus Arabic tokens (any length). */
function tokenize(text: string): string[] {
  const out: string[] = [];
  const re = /[\p{L}\p{N}]+/gu;
  for (const m of text.matchAll(re)) {
    const tok = m[0].toLowerCase();
    if (/[\u0600-\u06FF]/.test(tok)) {
      if (tok.length >= 2) out.push(tok);
      continue;
    }
    if (tok.length >= 3) out.push(tok);
  }
  return out;
}

/** L2-normalized token→count map. */
function vector(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
  let sumSq = 0;
  for (const v of counts.values()) sumSq += v * v;
  const norm = Math.sqrt(sumSq) || 1;
  for (const [k, v] of counts) counts.set(k, v / norm);
  return counts;
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const [k, v] of small) {
    const other = big.get(k);
    if (other !== undefined) dot += v * other;
  }
  return dot;
}

// ── Persistence ───────────────────────────────────────────────────────────────

function readStore(): MemoryEntry[] {
  try {
    const raw = readFileSync(config.storageFile, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStore(entries: MemoryEntry[]): void {
  try {
    mkdirSync(join(config.storageFile, '..'), { recursive: true });
    writeFileSync(config.storageFile, JSON.stringify(entries, null, 2));
  } catch {
    // best-effort persistence — retrieval still works from the in-memory store.
  }
}

/** Loads the persisted store (empty array when missing/corrupt). */
export function loadMemory(): MemoryEntry[] {
  if (storeCache !== null) return storeCache;
  storeCache = readStore();
  return storeCache;
}

/** Persists and caches the given entries. */
export function saveMemory(entries: MemoryEntry[]): void {
  storeCache = entries;
  writeStore(entries);
}

/** Upserts (by id) an entry and persists the whole store. */
export function addEntry(entry: MemoryEntry, opts?: { persist?: boolean }): boolean {
  const store = loadMemory();
  const idx = store.findIndex(e => e.id === entry.id);
  if (idx >= 0) store[idx] = entry;
  else store.push(entry);
  if (opts?.persist !== false) writeStore(store);
  storeCache = store;
  return true;
}

// ── Indexing ──────────────────────────────────────────────────────────────────

const IQ_DIR_TAGS: Array<{ re: RegExp; tags: string[] }> = [
  { re: /quadtree|physics|particle|canvas/i, tags: ['physics', 'quadtree', 'canvas', 'game'] },
  { re: /crdt|sync|collaborative|conflict/i, tags: ['crdt', 'sync', 'offline', 'lww-element-set'] },
  { re: /memory|leak|diagnostic|weakmap/i, tags: ['memory', 'leak', 'diagnostic', 'performance'] },
  { re: /e-?commerce|store|shop/i, tags: ['ecommerce', 'store', 'ui'] },
];

function tagsForDirName(dirName: string, tier?: string): string[] {
  const tags = new Set<string>(['verified', 'iq-success']);
  for (const rule of IQ_DIR_TAGS) {
    if (rule.re.test(dirName)) for (const t of rule.tags) tags.add(t);
  }
  if (tier) tags.add(tier);
  tags.add('index.html');
  return [...tags];
}

/**
 * Reads bundled app outputs like `iq-tests/<tier>/<case>` (index.html + its
 * JS/CSS assets) into memory entries tagged by intent. Returns the entries.
 */
export function indexIqOutputs(root?: string): MemoryEntry[] {
  const iqRoot = root ?? config.iqTestsRoot;
  if (!existsSync(iqRoot)) return [];
  const created: MemoryEntry[] = [];
  const tierDirs = readdirSync(iqRoot, { withFileTypes: true }).filter(d => d.isDirectory());
  for (const tierDir of tierDirs) {
    const tierPath = join(iqRoot, tierDir.name);
    const caseDirs = readdirSync(tierPath, { withFileTypes: true }).filter(d => d.isDirectory());
    for (const caseDir of caseDirs) {
      const casePath = join(tierPath, caseDir.name);
      const htmlPath = join(casePath, 'index.html');
      if (!existsSync(htmlPath)) continue;
      const files = readdirSync(casePath).filter(f => /\.(html|js|css)$/i.test(f));
      const text = files
        .map(f => `\n===== ${f} =====\n${readFileSync(join(casePath, f), 'utf-8')}`)
        .join('\n');
      const source = `hysa-benchmarks/iq-tests/${tierDir.name}/${caseDir.name}/index.html`;
      created.push({
        id: source,
        title: caseDir.name.split('-').slice(1).join(' '),
        tags: tagsForDirName(caseDir.name, tierDir.name),
        source,
        kind: 'app',
        text,
        createdAt: new Date().toISOString(),
      });
    }
  }
  return created;
}

const TEMPLATE_TAGS: Array<{ re: RegExp; tags: string; kind: 'template' }> = [
  { re: /canvas-engine/, tags: 'canvas engine game boilerplate', kind: 'template' },
  { re: /base-index/, tags: 'html entry web template', kind: 'template' },
  { re: /base-reset/, tags: 'css reset web template', kind: 'template' },
  { re: /modern-dark-tokens/, tags: 'design tokens dark theme css', kind: 'template' },
];

/** Indexes the golden UI boilerplates from `knowledge/templates/**`. */
export function indexTemplates(root?: string): MemoryEntry[] {
  const templatesRoot = root ?? config.templatesRoot;
  if (!existsSync(templatesRoot)) return [];
  const created: MemoryEntry[] = [];
  for (const f of readdirSync(templatesRoot)) {
    const path = join(templatesRoot, f);
    if (!statSync(path).isFile()) continue;
    const rule = TEMPLATE_TAGS.find(r => r.re.test(f));
    if (!rule && !/\.(html|js|css)$/i.test(f)) continue;
    const content = readFileSync(path, 'utf-8');
    created.push({
      id: `knowledge/templates/${f}`,
      title: f.replace(/\.[^.]+$/, '').replace(/-/g, ' '),
      tags: `golden ${rule ? rule.tags : 'ui template'}`.split(' ').filter(Boolean),
      source: `knowledge/templates/${f}`,
      kind: 'template',
      text: content,
      createdAt: new Date().toISOString(),
    });
  }
  return created;
}

/**
 * Auto-indexes templates + IQ successes into the persistent store (upsert by
 * id). Returns the total store size after indexing. Safe on missing dirs.
 */
export function indexSuccessfulOutputs(opts?: { iqRoot?: string; templatesRoot?: string }): number {
  const store = loadMemory();
  const indexed = [
    ...indexTemplates(opts?.templatesRoot),
    ...indexIqOutputs(opts?.iqRoot),
  ];
  for (const entry of indexed) {
    const idx = store.findIndex(e => e.id === entry.id);
    if (idx >= 0) store[idx] = entry;
    else store.push(entry);
  }
  if (indexed.length > 0) writeStore(store);
  storeCache = store;
  return store.length;
}

/** Lazy-index when auto-index has never run (e.g. direct fewShotPrompt use). */
function ensureIndexedOnce(): MemoryEntry[] {
  const store = loadMemory();
  if (store.length === 0) {
    indexSuccessfulOutputs();
    return loadMemory();
  }
  return store;
}

// ── Retrieval ─────────────────────────────────────────────────────────────────

function scoreAgainst(queryVec: Map<string, number>, entry: MemoryEntry): number {
  const tokens = [
    ...tokenize(`${entry.title} ${entry.tags.join(' ')} ${entry.text}`).slice(0, 20_000),
  ];
  return cosine(queryVec, vector(tokens));
}

/**
 * Keyword/vector similarity search over the store. Deterministic: ties broken
 * by entry id. Returns at most `topK` matches, best first.
 */
export function searchMemory(query: string, opts?: { topK?: number }): MemoryMatch[] {
  const topK = opts?.topK ?? 3;
  if (!query.trim()) return [];
  const store = ensureIndexedOnce();
  if (store.length === 0) return [];
  const qVec = vector(tokenize(query));
  const scored = store
    .map(entry => ({ entry, score: scoreAgainst(qVec, entry) }))
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  return scored.slice(0, Math.max(0, topK));
}

/**
 * Builds the injectable "[FEW-SHOT REFERENCES]" prompt block from the top
 * matches, bounded to `maxChars` total (snippets truncated per-entry). Returns
 * an empty string when there is nothing relevant to inject.
 */
export function fewShotPrompt(query: string, opts?: { topK?: number; maxChars?: number }): string {
  const maxChars = opts?.maxChars ?? 6000;
  const matches = searchMemory(query, { topK: opts?.topK ?? 2 });
  if (matches.length === 0 || matches[0].score <= 0) return '';

  const blocks: string[] = [];
  for (const { entry } of matches) {
    const header = `### ${entry.title} [${entry.tags.join(', ')}] (${entry.source})`;
    const snippet = entry.text.length > 3000 ? entry.text.slice(0, 3000) + '\n…' : entry.text;
    blocks.push(`${header}\n\`\`\`\n${snippet}\n\`\`\``);
  }

  let body = blocks.join('\n\n');
  if (body.length > maxChars) body = body.slice(0, maxChars) + '\n…';
  return `\n\n${FEW_SHOT_HEADER}\nPast verified successes most similar to this task — reuse their structure, styling patterns, and proven techniques (adapt, don't copy blindly):\n${body}\n`;
}