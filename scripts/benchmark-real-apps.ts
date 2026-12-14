/**
 * HYSA Cognitive Pipeline — Real-World Multi-Tier App Generation Benchmark
 *
 * Run:  node ./node_modules/tsx/dist/cli.mjs scripts/benchmark-real-apps.ts
 *
 * Triggers all 3 cognitive modes (flash / pro / ultra) to each build a complete
 * interactive Space Invaders game into an isolated external workspace:
 *
 *   <repo>/../hysa-benchmarks/app-flash/
 *   <repo>/../hysa-benchmarks/app-pro/
 *   <repo>/../hysa-benchmarks/app-ultra/
 *
 * The pipelines are pure text orchestrators (pro = query extract + web search +
 * synthesis; ultra = plan/draft + critic/refine; flash = single direct pass),
 * so the harness instructs every mode to emit files in an explicit
 * `=== FILE: name ===` + fenced-block format and materializes them on disk.
 *
 * After generation it asks all 3 modes a shared analytical follow-up question
 * grounded in the code each mode actually wrote, then prints a comparison
 * matrix (latency, files/lines, own-metric, follow-up quality score).
 *
 * Live providers are REQUIRED (deterministic test provider yields no real app).
 * Upstream keys are loaded from the repository .env file automatically.
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve, dirname, sep } from 'node:path';
import { loadConfig } from '../src/config/keys.js';
import type { HysaConfig } from '../src/config/keys.js';
import { resolveHysaModel, applyModelDirective } from '../src/server/modelRouter.js';
import {
  createPipelineClient,
  runProPipeline,
  runUltraPipeline,
  COGNITIVE_MODE_LABELS,
} from '../src/ai/router.js';
import type { CognitivePipelineResult, CognitivePipelineOptions } from '../src/ai/router.js';
import type { Message } from '../src/ai/types.js';
import { evaluateAnswerQuality } from '../src/ai/answer-quality.js';
import { hydrateNinerouterConfig } from '../src/ai/ninerouter.js';

// ── Shared task definitions ────────────────────────────────────────────────
const GENERATION_TASK =
  'Build a complete interactive Browser-Based Space Invaders / Retro Shooter game in plain HTML5, CSS3, and JavaScript. ' +
  'The application must feature score tracking, sound effects (using Web Audio API), multiple enemy waves, responsive controls, and clean modular code.';

const FOLLOW_UP_QUESTION =
  'Explain how your code handles canvas frame animations, edge-case collision detection, and wave scaling.';

const FILE_FORMAT_INSTRUCTION = `Output the complete application as SEPARATE FILES so a harness can materialize them into the project directory. Use the exact format below, one entry per file:

=== FILE: index.html ===
\`\`\`html
<!DOCTYPE html>
<your markup>
\`\`\`

=== FILE: style.css ===
\`\`\`css
your styles
\`\`\`

=== FILE: script.js ===
\`\`\`javascript
your game logic
\`\`\`

Rules:
- Provide at least index.html, style.css and script.js with SEPARATE concerns (markup / styles / logic).
- Put the matching extension in the fence language tag directly after each FILE marker.
- One fenced code block directly under each marker. Do not put explanations inside code.
- index.html must reference style.css and script.js and must be openable directly from disk (file://).
- COMPLETE CODE REQUIRED: the final answer must reproduce the ENTIRE source of every file, with nothing elided, abbreviated, or referenced externally. When a draft is being reviewed, the polished final answer must STILL contain the full code of all files. Never write "...", "etc.", or "unchanged".
- QUALITY GUARDRAILS: never embed base64 or data: URIs; synthesize all sound effects procedurally with the Web Audio API (oscillators/noise), roughly under 25 lines. Keep lines under 200 characters. Every file must be complete and syntactically valid — prefer simple obviously-correct constructs. The game must use requestAnimationFrame for its loop, include bounding-box collision detection, score tracking, and at least 3 escalating enemy waves.`;

const BASE_SYSTEM = 'You are HYSA, a direct sovereign technical assistant. Answer concisely and precisely.';

const BENCH_ROOT = resolve(process.cwd(), '..', 'hysa-benchmarks');
const RESULTS_JSON = join(BENCH_ROOT, 'real-apps-results.json');

type TMode = 'flash' | 'pro' | 'ultra';

interface TierMetrics {
  generationLatencyMs: number;
  outputChars: number;
  filesCreated: number;
  codeLines: number;
  blankLines: number;
  fallbackOnly: boolean;
  syntaxOk?: boolean;
  syntaxError?: string;
  searchHits?: number;
  searchError?: string;
  sources?: { title: string; url: string; snippet: string; rank: number }[];
  pipeline?: CognitivePipelineResult;
  selfCorrection?: { drafts: number; refinedFrom: number; refinedTo: number };
  genError?: string;
  followUp?: {
    latencyMs: number;
    chars: number;
    words: number;
    qualityScore: number;
    qualityIssues: number;
    answerSnippet: string;
  };
}

interface ParsedFile {
  name: string;
  content: string;
}

const MODES: TMode[] = ['flash', 'pro', 'ultra'];

const ONLY_MODE = (process.argv[2] || '').toLowerCase();
function activeModes(): TMode[] {
  if (ONLY_MODE && (MODES as string[]).includes(ONLY_MODE)) {
    return [ONLY_MODE as TMode];
  }
  return MODES;
}

// ── Env bootstrap: load provider keys from the repository .env ─────────────
function loadEnvFromRepoDotEnv(): void {
  const envPath = join(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, 'utf-8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    const [, key, value] = m;
    const cleaned = value.replace(/^['"]|['"]$/g, '').trim();
    if (cleaned.length > 0 && process.env[key] === undefined) {
      process.env[key] = cleaned;
    }
  }
  // The local openai_router provider ports through the same 9Router gateway:
  // alias the gateway key so config.apiKeys.openai_router is populated too.
  if (process.env.HYSA_OPENAI_ROUTER_API_KEY === undefined && process.env.NINEROUTER_API_KEY) {
    process.env.HYSA_OPENAI_ROUTER_API_KEY = process.env.NINEROUTER_API_KEY;
  }
}

// ── Small output helpers ───────────────────────────────────────────────────
function pad(s: string, width: number): string {
  const str = String(s);
  return str.length >= width ? str : str + ' '.repeat(width - str.length);
}

function padStart(s: string, width: number): string {
  const str = String(s);
  return str.length >= width ? str : ' '.repeat(width - str.length) + str;
}

function ms(n: number): string {
  if (n >= 60_000) return `${(n / 1000).toFixed(1)}s`;
  return `${n} ms`;
}

function collectWriter(): { write: (e: string) => void; events: string[] } {
  const events: string[] = [];
  return { write: (e: string) => events.push(e), events };
}

// ── File parsing / materialization ─────────────────────────────────────────
function sanitizeAppPath(name: string): string | null {
  const cleaned = name.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!cleaned) return null;
  const parts = cleaned.split('/').filter(p => p.length > 0 && p !== '.' && p !== '..');
  if (parts.length === 0) return null;
  if (parts.some(p => p.includes(':') || /^[a-zA-Z]:/.test(p))) return null;
  return parts.join(sep);
}

function extractFiles(text: string): ParsedFile[] {
  const files = new Map<string, string[]>();
  const lines = text.split(/\r?\n/);
  const FILE_MARKER = /^===\s*FILE\s*[:：]?\s*(.+?)\s*={3,}\s*$/i;
  const FENCE_LANG = /^```(?:[a-zA-Z0-9+#_-]*)\s*$/;
  const FENCE_CLOSE = /^```\s*$/;

  let current: string | null = null;
  let acc: string[] = [];
  let inFence = false;
  let sawFenceForCurrent = false;

  const flush = () => {
    if (current) {
      const existing = files.get(current) || [];
      const content = acc.join('\n').replace(/\n+$/, '');
      if (content.trim().length > 0) existing.push(content);
      files.set(current, existing);
    }
    current = null;
    acc = [];
    inFence = false;
    sawFenceForCurrent = false;
  };

  for (const line of lines) {
    const fileMatch = line.match(FILE_MARKER);
    if (fileMatch) {
      flush();
      const safe = sanitizeAppPath(fileMatch[1]);
      if (safe) {
        current = safe;
        acc = [];
        sawFenceForCurrent = false;
      }
      continue;
    }
    if (inFence) {
      if (FENCE_CLOSE.test(line.trim())) {
        inFence = false;
        sawFenceForCurrent = true;
      } else {
        acc.push(line);
      }
      continue;
    }
    if (current && FENCE_LANG.test(line.trim())) {
      inFence = true;
      sawFenceForCurrent = true;
      continue;
    }
    if (current && !sawFenceForCurrent && line.trim().length > 0) {
      acc.push(line);
    }
  }
  flush();

  const out: ParsedFile[] = [];
  for (const [name, blocks] of files.entries()) {
    const content = blocks.join('\n').trimEnd();
    if (content.trim().length > 0) out.push({ name, content });
  }

  if (out.length === 0 && /<!DOCTYPE\s*html/i.test(text)) {
    out.push({ name: 'index.html', content: text.trim() });
  }
  return out;
}

function writeAppFiles(dir: string, files: ParsedFile[]): { written: number; fallbackOnly: boolean } {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let written = 0;
  let hasHtml = false;
  for (const f of files) {
    const target = join(dir, f.name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, f.content, 'utf-8');
    written += 1;
    if (f.name === 'index.html') hasHtml = true;
  }
  if (written === 0) {
    writeFileSync(
      join(dir, 'README.md'),
      '# Generation fallback\n\nNo parseable `FILE:` structure was produced.\n\n```\n(see agent output below)\n```\n',
      'utf-8',
    );
    return { written: 0, fallbackOnly: true };
  }
  if (!hasHtml) {
    writeFileSync(
      join(dir, 'index.html'),
      `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Generated App</title></head><body><h1>Generated without index.html</h1><p>See sibling files.</p></body></html>`,
      'utf-8',
    );
  }
  return { written: written + (hasHtml ? 0 : 1), fallbackOnly: written === 0 };
}

function codeStats(dir: string): { files: number; codeLines: number; blankLines: number } {
  let files = 0;
  let codeLines = 0;
  let blankLines = 0;
  if (!existsSync(dir)) return { files: 0, codeLines: 0, blankLines: 0 };
  const walk = (d: string) => {
    for (const entry of readdirSync(d)) {
      const full = join(d, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        files += 1;
        const raw = readFileSync(full, 'utf-8');
        for (const ln of raw.split(/\r?\n/)) {
          if (ln.trim().length === 0) blankLines += 1;
          else codeLines += 1;
        }
      }
    }
  };
  walk(dir);
  return { files, codeLines, blankLines };
}

function checkJsSyntax(dir: string): { ok: boolean; filesChecked: number; error?: string } {
  let filesChecked = 0;
  let bad: string | null = null;
  let msg = '';
  const walk = (d: string) => {
    for (const entry of readdirSync(d)) {
      const full = join(d, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.endsWith('.js')) continue;
      filesChecked += 1;
      try {
        execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
      } catch (err) {
        const stderr = (err as { stderr?: Buffer }).stderr?.toString?.() || '';
        bad = full;
        msg = (stderr.split('\n')[0] || (err as Error).message).trim();
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return { ok: bad === null, filesChecked, error: bad ? `SyntaxError: ${msg}` : undefined };
}

function buildCodeContext(dir: string, maxChars = 40_000): string {
  const parts: string[] = [];
  if (!existsSync(dir)) return '';
  const walk = (d: string, prefix: string) => {
    for (const entry of readdirSync(d)) {
      const full = join(d, entry);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      if (statSync(full).isDirectory()) walk(full, rel);
      else {
        try {
          const content = readFileSync(full, 'utf-8');
          parts.push(`--- ${rel} ---\n${content.length > 6000 ? content.slice(0, 6000) + '\n... (truncated)' : content}`);
        } catch {
          // skip unreadable
        }
      }
    }
  };
  walk(dir, '');
  let joined = parts.join('\n\n');
  if (joined.length > maxChars) joined = joined.slice(0, maxChars) + '\n... (truncated)';
  return joined;
}

// ── Tier runners ───────────────────────────────────────────────────────────
async function runGeneration(
  mode: TMode,
  config: HysaConfig,
  systemPrompt: string,
): Promise<{ answer: string; latencyMs: number; pipeline?: CognitivePipelineResult }> {
  const messages: Message[] = [{ role: 'user', content: GENERATION_TASK }];
  const started = performance.now();

  if (mode === 'flash') {
    const client = createPipelineClient(config);
    // Non-stream send: a rate limit surfaces as a clean error (handled by the
    // retry wrapper + smart-router fallback) instead of a truncated stream.
    const r = await client.sendMessage(messages, systemPrompt);
    return { answer: r.message || '', latencyMs: Math.round(performance.now() - started) };
  }

  const writer = collectWriter();
  const opts: CognitivePipelineOptions = { config, messages, systemPrompt, writeEvent: writer.write };
  if (mode === 'pro') {
    const pipeline = await runProPipeline(opts);
    return { answer: pipeline.message, latencyMs: Math.round(performance.now() - started), pipeline };
  }
  const pipeline = await runUltraPipeline(opts);
  return { answer: pipeline.message, latencyMs: Math.round(performance.now() - started), pipeline };
}

/**
 * Runs the generation with a single retry after a backoff to ride through
 * transient 9Router / upstream rate-limit pauses. Latency covers total wall time.
 */
async function runGenerationWithRetry(
  mode: TMode,
  config: HysaConfig,
  systemPrompt: string,
): Promise<{ answer: string; latencyMs: number; pipeline?: CognitivePipelineResult }> {
  const started = performance.now();
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await runGeneration(mode, config, systemPrompt);
      r.latencyMs = Math.round(performance.now() - started);
      return r;
    } catch (err) {
      lastErr = err as Error;
      console.log(`  [WARN] Generation attempt ${attempt + 1} failed (${(err as Error).message.slice(0, 90)}); retrying in 25s ...`);
      await new Promise(res => setTimeout(res, 25_000));
    }
  }
  throw lastErr;
}

async function runFollowUp(
  mode: TMode,
  config: HysaConfig,
  systemPrompt: string,
  appDir: string,
): Promise<NonNullable<TierMetrics['followUp']>> {
  const context = buildCodeContext(appDir);
  const prompt = `${FOLLOW_UP_QUESTION}\n\nContext (code generated by this tier):\n${context || '(no files were generated)'}`;
  const messages: Message[] = [{ role: 'user', content: prompt }];
  const started = performance.now();
  const followSystem = `${systemPrompt}\n\nAnswer the analytical question directly. It is a technical explanation — do NOT emit file templates, code dumps, or FILE separators.`;

  let answer = '';
  if (mode === 'flash') {
    const client = createPipelineClient(config);
    if (client.sendMessageStream) {
      await client.sendMessageStream(messages, followSystem, e => {
        if (e.type === 'token') answer += e.text;
      });
    } else {
      const r = await client.sendMessage(messages, followSystem);
      answer = r.message || '';
    }
  } else {
    const writer = collectWriter();
    const opts: CognitivePipelineOptions = { config, messages, systemPrompt: followSystem, writeEvent: writer.write };
    const pipeline = mode === 'pro' ? await runProPipeline(opts) : await runUltraPipeline(opts);
    answer = pipeline.message;
  }

  const quality = evaluateAnswerQuality({
    answer,
    userText: FOLLOW_UP_QUESTION,
    taskKind: 'coding_qa',
    hasSearchResults: mode === 'pro',
    isOpenCodePrompt: false,
    isStreaming: false,
  });
  return {
    latencyMs: Math.round(performance.now() - started),
    chars: answer.length,
    words: answer.split(/\s+/).filter(w => w.length > 0).length,
    qualityScore: quality.score,
    qualityIssues: quality.issues.length,
    answerSnippet: answer.replace(/\s+/g, ' ').trim().slice(0, 140),
  };
}

// ── Matrix output ──────────────────────────────────────────────────────────
function printMatrix(metrics: Record<TMode, TierMetrics>): void {
  const safe = (t: TMode): TierMetrics | undefined => metrics[t];
  const cell = (t: TMode) => {
    const m = safe(t);
    if (!m) return '—';
    return m.genError
      ? `ERROR: ${m.genError.slice(0, 26)}`
      : `${ms(m.generationLatencyMs).padStart(7)} | ${String(m.filesCreated).padStart(2)} files | ${String(m.codeLines).padStart(4)} lines`;
  };
  const cell2 = (t: TMode) => {
    const m = safe(t);
    return m?.followUp
      ? `score ${m.followUp.qualityScore}/100 (${m.followUp.qualityIssues} issues) | ${m.followUp.words} words`
      : '—';
  };
  const searchCell = (t: TMode) => {
    const m = safe(t);
    if (t === 'pro' && m) {
      return `${m.searchHits ?? '-'} search hits${m.searchError ? ' (err)' : ''}`;
    }
    if (t === 'ultra' && m) {
      return m.selfCorrection ? `refine ${m.selfCorrection.refinedFrom}→${m.selfCorrection.refinedTo} ch` : '—';
    }
    return '';
  };
  const srcCell = (t: TMode) => {
    const m = safe(t);
    return t === 'pro' && m?.pipeline?.searchContext?.sources?.[0]
      ? `src: ${m.pipeline.searchContext.sources[0].title.slice(0, 34)}`
      : '';
  };
  const latencyCell = (t: TMode) => {
    const m = safe(t);
    return m?.followUp ? ms(m.followUp.latencyMs) : '—';
  };
  const outCell = (t: TMode) => {
    const m = safe(t);
    return m ? String(m.outputChars) : '—';
  };

  const w0 = 26;
  const w = 46;
  const hr = '─'.repeat(w0 + w * 3 + 4);
  console.log('\n' + hr);
  console.log(`${pad('Metric', w0)}| ${pad('FLASH', w)}| ${pad('PRO', w)}|  ${pad('ULTRA', w - 1)}`);
  console.log(hr);
  console.log(`${pad('Generation latency', w0)}| ${pad(cell('flash'), w)}| ${pad(cell('pro'), w)}|  ${padStart(cell('ultra'), w - 1)}`);
  console.log(`${pad('Output size (chars)', w0)}| ${pad(outCell('flash'), w)}| ${pad(outCell('pro'), w)}|  ${padStart(outCell('ultra'), w - 1)}`);
  console.log(`| ${pad('', w)}| ${pad(searchCell('pro'), w)}|  ${padStart(searchCell('ultra'), w - 1)}`);
  console.log(`| ${pad('', w)}| ${pad(srcCell('pro'), w)}|  ${padStart('', w - 1)}`);
  console.log(`| ${pad('', w)}| ${pad('', w)}|  ${padStart('', w - 1)}`);
  const syntaxCell = (t: TMode) => {
    const m = safe(t);
    if (m?.syntaxOk === undefined) return '—';
    return m.syntaxOk ? 'OK' : 'FAIL';
  };
  console.log(`${pad('JS syntax (node --check)', w0)}| ${pad(syntaxCell('flash'), w)}| ${pad(syntaxCell('pro'), w)}|  ${padStart(syntaxCell('ultra'), w - 1)}`);
  console.log(`${pad('Follow-up quality', w0)}| ${pad(cell2('flash'), w)}| ${pad(cell2('pro'), w)}|  ${padStart(cell2('ultra'), w - 1)}`);
  console.log(`${pad('Follow-up latency', w0)}| ${pad(latencyCell('flash'), w)}| ${pad(latencyCell('pro'), w)}|  ${padStart(latencyCell('ultra'), w - 1)}`);
  console.log(hr);
}

// ── Main ───────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  console.log('=== benchmark:real-apps ===');

  if (process.env.HYSA_E2E_TEST_PROVIDER === 'true') {
    console.log('[FAIL] HYSA_E2E_TEST_PROVIDER=true is active — deterministic test provider cannot generate real apps. Unset it and re-run.');
    console.log('=== benchmark:real-apps FAILED ===');
    process.exit(1);
  }

  loadEnvFromRepoDotEnv();

  const config = loadConfig();
  if (!config) {
    console.log('[FAIL] No HYSA configuration found (run `hysa config` first).');
    console.log('=== benchmark:real-apps FAILED ===');
    process.exit(1);
  }

  const hasLiveKey =
    !!config.apiKeys.openai_router || !!config.apiKeys.ninerouter || !!process.env.NINEROUTER_URL || !!config.apiKeys.openrouter;
  if (!hasLiveKey) {
    console.log('[FAIL] No live provider key found (.env must provide HYSA_OPENAI_ROUTER_API_KEY and/or NINEROUTER_API_KEY).');
    console.log('=== benchmark:real-apps FAILED ===');
    process.exit(1);
  }

  mkdirSync(BENCH_ROOT, { recursive: true });
  console.log(`[OK] Workspace root: ${BENCH_ROOT}`);
  console.log(`[OK] Provider: ${config.currentProvider} | upstream (flash pass): ${config.currentModel}`);
  console.log('[OK] Live mode. Running flash → pro → ultra. Sequential execution.\n');

  // Prime router discovery so the smart router can fall back to 9Router if the
  // primary upstream is momentarily rate-limited.
  try {
    await hydrateNinerouterConfig(config);
    console.log('[OK] 9Router discovery primed (fallback ready).');
  } catch (err) {
    console.log(`[WARN] 9Router discovery not available: ${(err as Error).message}`);
  }

  const flashModel = resolveHysaModel('hysa-3.5-flash');
  const baseSystem = applyModelDirective(BASE_SYSTEM, flashModel);
  const tierSystem: Record<TMode, string> = {
    flash: `${baseSystem}\n\n## App Generation Task\n${FILE_FORMAT_INSTRUCTION}`,
    pro: `${baseSystem}\n\n## App Generation Task\n${FILE_FORMAT_INSTRUCTION}`,
    ultra: `${baseSystem}\n\n## App Generation Task\n${FILE_FORMAT_INSTRUCTION}`,
  };

  const metrics = {} as Record<TMode, TierMetrics>;
  const failures: string[] = [];

  for (const mode of activeModes()) {
    const appDir = join(BENCH_ROOT, `app-${mode}`);
    console.log(`--- MODE ${COGNITIVE_MODE_LABELS[mode]} ---`);
    console.log(`  Generating app into ${appDir} ...`);
    const row: TierMetrics = {
      generationLatencyMs: -1,
      outputChars: 0,
      filesCreated: 0,
      codeLines: 0,
      blankLines: 0,
      fallbackOnly: false,
    };
    try {
      const gen = await runGenerationWithRetry(mode, config, tierSystem[mode]);
      row.generationLatencyMs = gen.latencyMs;
      row.outputChars = gen.answer.length;
      row.pipeline = gen.pipeline;
      if (mode === 'pro' && gen.pipeline?.searchContext) {
        row.searchHits = gen.pipeline.searchContext.resultCount;
        row.searchError = gen.pipeline.searchContext.error;
      }
      if (mode === 'ultra' && gen.pipeline?.selfCorrection) {
        row.selfCorrection = gen.pipeline.selfCorrection;
      }
      if (mode === 'pro' && gen.pipeline?.searchContext?.sources) {
        row.sources = gen.pipeline.searchContext.sources;
      }
      const files = extractFiles(gen.answer);
      const { written, fallbackOnly } = writeAppFiles(appDir, files);
      const stats = codeStats(appDir);
      const syntax = checkJsSyntax(appDir);
      row.filesCreated = stats.files;
      row.codeLines = stats.codeLines;
      row.blankLines = stats.blankLines;
      row.fallbackOnly = fallbackOnly;
      row.syntaxOk = syntax.filesChecked > 0 ? syntax.ok : undefined;
      row.syntaxError = syntax.error;
      if (row.syntaxError) console.log(`    [VERIFY] JS syntax check: ${row.syntaxError}`);
      const hasIndex = existsSync(join(appDir, 'index.html'));
      const flag = fallbackOnly
        ? ' [FALLBACK: no FILE structure parsed]'
        : hasIndex
          ? ''
          : ' [no index.html — synthesized]';
      console.log(`  [OK] ${stats.files} files, ${stats.codeLines} code lines in ${ms(row.generationLatencyMs)}${flag}`);
    } catch (err) {
      row.genError = (err as Error).message;
      console.log(`  [FAIL] Generation error: ${(err as Error).message}`);
      failures.push(`${mode}:generation`);
    }

    console.log(`  Follow-up analytical question (${COGNITIVE_MODE_LABELS[mode]}) ...`);
    try {
      row.followUp = await runFollowUp(mode, config, baseSystem, appDir);
      console.log(`  [OK] follow-up in ${ms(row.followUp.latencyMs)} — quality ${row.followUp.qualityScore}/100 (${row.followUp.qualityIssues} issues) - ${row.followUp.answerSnippet}`);
    } catch (err) {
      console.log(`  [FAIL] Follow-up error: ${(err as Error).message}`);
      failures.push(`${mode}:followup`);
    }
    metrics[mode] = row;
  }

  printMatrix(metrics);

  let dump: unknown = metrics;
  if (ONLY_MODE && existsSync(RESULTS_JSON)) {
    try {
      dump = { ...(JSON.parse(readFileSync(RESULTS_JSON, 'utf-8')) as object), ...metrics };
    } catch {
      dump = metrics;
    }
  }
  writeFileSync(RESULTS_JSON, JSON.stringify(dump, null, 2), 'utf-8');
  console.log(`\n[OK] Results written to ${RESULTS_JSON}`);

  console.log('\nOpen the generated apps in a browser:');
  for (const mode of activeModes()) {
    const index = join(BENCH_ROOT, `app-${mode}/index.html`);
    console.log(`  ${COGNITIVE_MODE_LABELS[mode].padEnd(6)} → ${index}`);
  }

  if (ONLY_MODE) {
    console.log(`\n[INFO] Partial run (--once ${ONLY_MODE}); earlier tiers retained on disk.`);
    console.log('=== benchmark:real-apps PASSED ===');
    process.exit(0);
  }

  const fatal = MODES.filter(m => metrics[m].genError || metrics[m].fallbackOnly);
  if (fatal.length > 0 || failures.length > 0) {
    console.log(`\n[WARN] Tiers with failures/fallback: ${[...new Set([...failures, ...fatal])].join(', ') || 'none'}`);
    console.log('=== benchmark:real-apps FAILED ===');
    process.exit(1);
  }

  console.log('\n=== benchmark:real-apps PASSED ===');
  process.exit(0);
}

void main();