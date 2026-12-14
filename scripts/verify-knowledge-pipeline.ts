/**
 * verify-knowledge-pipeline.ts — end-to-end knowledge-pipeline benchmark.
 *
 * Executes the HYSA generation pipeline against an Arabic Cyberpunk game
 * prompt and proves, in order:
 *
 *  1. Knowledge injection — `getUniversalKnowledgePrompt()` detects the game
 *     intent and grounds the system prompt with `canvas-game-rules.md` +
 *     `clean-code-architecture.md` (idempotent `[UNIVERSAL ARCHITECTURAL
 *     CONSTITUTION ...]` block, same wiring the chat controller and cognitive
 *     pipelines use). Golden boilerplates — `canvas-engine-base.js`,
 *     `base-reset.css`, and `modern-dark-tokens.css` — are injected under
 *     their `[GOLDEN CANVAS STARTER CODE ...]` / `[GOLDEN UI DESIGN SYSTEM ...]`
 *     headers, and web intent is verified to produce the UI panel while game
 *     intent is verified not to.
 *  2. Pipeline execution — a live generation is attempted through
 *     `createClient()` with the knowledge-grounded prompt. When the live
 *     provider is unavailable (missing/expired keys, rate limits), the script
 *     falls back deterministically to the real flash-tier benchmark app
 *     (hysa-benchmarks/app-flash) and reports `[WARN]`.
 *  3. Code enhancer execution — `enhanceCodeOutput()` runs the multi-block
 *     output and must inject `--hy-*` design tokens, particle systems,
 *     overlays, screen shake, and a Web Audio API synthesizer.
 *  4. Materialization — the finalized app is saved to
 *     `hysa-benchmarks/app-knowledge-test/` and every JS file passes
 *     `node --check`.
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { enhanceCodeOutput } from '../src/ai/enhancer.js';
import {
  KNOWLEDGE_HEADER,
  GOLDEN_CANVAS_HEADER,
  GOLDEN_UI_HEADER,
  getUniversalKnowledgePrompt,
  hasKnowledgeBlock,
  loadCodeTemplates,
} from '../src/knowledge/knowledge-manager.js';
import { loadConfig } from '../src/config/keys.js';
import { createClient } from '../src/ai/client.js';

const BENCH = resolve('..', 'hysa-benchmarks');
const CACHE_DIR = join(BENCH, 'app-flash');
const OUT_DIR = join(BENCH, 'app-knowledge-test');

const GAME_PROMPT = 'أنشئ لعبة Cyberpunk Space Defender بأسلوب Synthwave مع نظام أعداء ومؤثرات صوتية';

const CANVAS_MARKER = /requestAnimationFrame|black-screen/i;
const CLEAN_MARKER = /unhandled exception|separation of concerns/i;
const WEB_MARKER = /backdrop-filter|--hy-bg/i;
const CANVAS_ENGINE_MARKER = /requestAnimFrame|boxCollides|resources\.load/i;
const UI_RESET_MARKER = /box-sizing: border-box|visually-hidden/i;
const DARK_TOKENS_MARKER = /--gray-12|--shadow-5/i;

function check(label: string, ok: boolean, detail = ''): boolean {
  console.log(`${ok ? '[OK]' : '[FAIL]'} ${label}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

function extractFiles(text: string): { name: string; content: string }[] {
  const files = new Map<string, string[]>();
  const lines = text.split(/\r?\n/);
  const FILE_MARKER = /^===\s*FILE\s*[:：]?\s*(.+?)\s*={3,}\s*$/i;
  const FENCE = /^```/;
  let current: string | null = null;
  let acc: string[] = [];
  let inFence = false;
  const flush = () => {
    if (current) {
      const content = acc.join('\n').replace(/\n+$/, '');
      if (content.trim()) files.set(current, content);
    }
    current = null;
    acc = [];
    inFence = false;
  };
  for (const line of lines) {
    const m = line.match(FILE_MARKER);
    if (m) {
      flush();
      current = m[1].trim().replace(/^[\\/]/, '');
      continue;
    }
    if (current) {
      if (inFence) {
        if (FENCE.test(line.trim())) inFence = false;
        else acc.push(line);
      } else if (FENCE.test(line.trim())) {
        inFence = true;
      }
    }
  }
  flush();
  return [...files.entries()].map(([name, content]) => ({ name, content }));
}

function jsSyntaxOk(filePath: string): { ok: boolean; firstError: string } {
  try {
    execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe' });
    return { ok: true, firstError: '' };
  } catch (err) {
    const stderr = (err as { stderr?: Buffer }).stderr?.toString() || '';
    return { ok: false, firstError: stderr.split('\n')[0] || (err as Error).message };
  }
}

function buildGroundedSystemPrompt(): { systemPrompt: string; knowledgeBlock: string } {
  const base =
    'You are a senior HTML5 game engineer. Build a complete, self-contained ' +
    'game following the architectural constitution below. Output three files ' +
    'as === FILE: index.html === / === FILE: style.css === / === FILE: script.js === ' +
    'blocks in fenced code. No base64 data URIs, no external assets.';
  const knowledgeBlock = getUniversalKnowledgePrompt(GAME_PROMPT);
  const systemPrompt = hasKnowledgeBlock(base) ? base : `${base}\n${knowledgeBlock}`;
  return { systemPrompt, knowledgeBlock };
}

async function generateRawApp(): Promise<{ raw: string; source: 'live' | 'cache' }> {
  const { systemPrompt } = buildGroundedSystemPrompt();
  const config = loadConfig();
  if (config) {
    try {
      const client = createClient(config);
      const response = await client.sendMessage(
        [{ role: 'user', content: GAME_PROMPT }],
        systemPrompt,
        AbortSignal.timeout(120_000),
      );
      const message = response?.message || '';
      const looksLikeApp = /<html|<!doctype|<canvas|=== FILE:/i.test(message) && message.length > 400;
      if (looksLikeApp) return { raw: message, source: 'live' };
      console.log(`[WARN] Live provider returned non-app output (${message.length} chars) — using cached benchmark app`);
    } catch (err) {
      console.log(`[WARN] Live generation failed: ${(err as Error).message.split('\n')[0]} — using cached benchmark app`);
    }
  } else {
    console.log('[WARN] No HYSA config loaded (missing API keys?) — using cached benchmark app');
  }
  const files = ['index.html', 'script.js', 'style.css']
    .map(name => {
      const p = join(CACHE_DIR, name);
      return existsSync(p) ? { name, content: readFileSync(p, 'utf-8') } : null;
    })
    .filter(Boolean) as { name: string; content: string }[];
  if (files.length === 0) throw new Error('No source fixture available (live provider down AND cached app-flash missing)');
  const raw = files.map(f => `=== FILE: ${f.name} ===\n\`\`\`${f.name.split('.').pop()}\n${f.content}\n\`\`\``).join('\n\n');
  return { raw, source: 'cache' };
}

async function runMain(): Promise<number> {
  console.log('=== smoke:knowledge-pipeline ===');

  try {
    // ── 1. Knowledge engine: intent detection + injection ────────────────
    console.log('[phase] knowledge-injection');
    const checks: boolean[] = [];

    const knowledgeBlock = getUniversalKnowledgePrompt(GAME_PROMPT);
    checks.push(check('Constitution header present', knowledgeBlock.includes(KNOWLEDGE_HEADER)));
    checks.push(check(
      'canvas-game-rules.md injected for game intent',
      CANVAS_MARKER.test(knowledgeBlock),
      'requestAnimationFrame / black-screen rule detected',
    ));
    checks.push(check(
      'clean-code-architecture.md always injected',
      CLEAN_MARKER.test(knowledgeBlock),
      'unhandled-exception / SoC rules present',
    ));
    checks.push(check(
      'web-app-rules.md NOT leaked into a game request',
      !WEB_MARKER.test(knowledgeBlock),
    ));
    checks.push(check(
      'golden canvas starter code injected for game intent',
      knowledgeBlock.includes(GOLDEN_CANVAS_HEADER) && CANVAS_ENGINE_MARKER.test(knowledgeBlock),
      'BUILD ON TOP OF THIS ENGINE header + engine boilerplate',
    ));
    checks.push(check(
      'golden UI reset + dark tokens NOT leaked into a game request',
      !knowledgeBlock.includes(GOLDEN_UI_HEADER),
    ));
    checks.push(check(
      'golden boilerplates load deterministically',
      loadCodeTemplates().length >= 4,
      'canvas-engine-base.js / base-index.html / base-reset.css / modern-dark-tokens.css',
    ));
    checks.push(check(
      'web intent injects golden UI reset + dark tokens',
      (() => {
        const webPrompt = getUniversalKnowledgePrompt('Create a modern dashboard app UI');
        return (
          webPrompt.includes(GOLDEN_UI_HEADER) &&
          UI_RESET_MARKER.test(webPrompt) &&
          DARK_TOKENS_MARKER.test(webPrompt) &&
          !webPrompt.includes(GOLDEN_CANVAS_HEADER)
        );
      })(),
    ));

    const grounded = buildGroundedSystemPrompt();
    checks.push(check(
      'System prompt carries the idempotent knowledge block',
      hasKnowledgeBlock(grounded.systemPrompt),
    ));
    checks.push(check(
      'Intent detection is deterministic (repeatable)',
      getUniversalKnowledgePrompt(GAME_PROMPT) === knowledgeBlock,
    ));

    // ── 2. Pipeline execution (live attempt, deterministic fallback) ─────
    console.log('[phase] pipeline-execution');
    const generated = await generateRawApp();
    checks.push(check(
      `Raw generation phase completed (source=${generated.source})`,
      generated.raw.length > 0,
      `${generated.raw.length} chars`,
    ));

    // ── 3. Code enhancer execution ───────────────────────────────────────
    console.log('[phase] code-enhancer');
    const enhanced = enhanceCodeOutput(generated.raw);
    checks.push(check('Enhancer triggered on game output', enhanced.enhanced === true));
    checks.push(check('Game detected', enhanced.report.gameDetected === true));
    checks.push(check(
      'Modern design tokens injected (--hy-*)',
      enhanced.report.injectedDesignTokens && enhanced.text.includes('--hy-accent'),
    ));
    checks.push(check(
      'Particle system injected',
      enhanced.report.injectedParticles && /spawnBurst/.test(enhanced.text),
    ));
    checks.push(check(
      'Overlay state machine (Start / Game Over) injected',
      enhanced.report.injectedOverlays && enhanced.text.includes('hy-start-overlay') && enhanced.text.includes('hy-gameover-overlay'),
    ));
    checks.push(check(
      'Web Audio API synthesizer injected',
      enhanced.report.injectedAudio && /AudioContext/.test(enhanced.text) && /FX\.explosionSound/.test(enhanced.text),
    ));
    checks.push(check('Screen shake (FX.shake) injected', /FX\.shake/.test(enhanced.text)));

    // ── 4. Materialize finalized app ─────────────────────────────────────
    console.log('[phase] materialize');
    if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true, force: true });
    mkdirSync(OUT_DIR, { recursive: true });

    const files = extractFiles(enhanced.text);
    let written = 0;
    for (const f of files) {
      const target = join(OUT_DIR, f.name);
      const idx = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'));
      if (idx > 0) mkdirSync(target.slice(0, idx), { recursive: true });
      writeFileSync(target, f.content);
      written += 1;
      console.log(`[OK] Wrote ${f.name} (${f.content.length} chars)`);
    }
    checks.push(check(
      `Finalized app materialized (${written} files)`,
      written >= 3 && existsSync(join(OUT_DIR, 'index.html')),
      OUT_DIR,
    ));

    let allJsValid = true;
    let firstJsError = '';
    for (const f of extractFiles(enhanced.text)) {
      if (!f.name.endsWith('.js')) continue;
      const result = jsSyntaxOk(join(OUT_DIR, f.name));
      if (!result.ok) {
        allJsValid = false;
        firstJsError = `${f.name}: ${result.firstError}`;
      }
    }
    checks.push(check('All enhanced JS files pass node --check', allJsValid, firstJsError));

    const passed = checks.every(Boolean);
    console.log(passed ? '=== smoke:knowledge-pipeline PASSED ===' : '=== smoke:knowledge-pipeline FAILED ===');
    return passed ? 0 : 1;
  } catch (err) {
    console.log(`[FAIL] Fatal: ${(err as Error).message}`);
    console.log('=== smoke:knowledge-pipeline FAILED ===');
    return 1;
  }
}

runMain().then(code => process.exit(code));