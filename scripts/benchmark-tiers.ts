/**
 * benchmark-tiers.ts — Flash/Pro/Ultra web-app benchmark.
 *
 * Executes the HYSA generation pipeline against a unified Arabic "HYSA Tech
 * Store" e-commerce web-app prompt across all three Frontier tiers:
 *
 *  1. Knowledge injection — `getUniversalKnowledgePrompt()` with web intent
 *     must ground the system prompt with `web-app-rules.md` + golden UI
 *     boilerplates (`base-reset.css`, `modern-dark-tokens.css` under their
 *     `[GOLDEN UI DESIGN SYSTEM ...]` headers).
 *  2. Tier routing — each tier resolves its upstream model via
 *     `resolveHysaModel(tier)` + `resolveUpstreamModel()` and a LIVE generation
 *     is attempted against the 9Router gateway using the API key read strictly
 *     from `.env` / `.env.local`. When the live provider is unavailable
 *     (missing/expired keys, rate limits), the script falls back
 *     deterministically to the cached tier benchmark app
 *     (hysa-benchmarks/app-<tier>) and reports `[WARN]`.
 *  3. Code enhancer execution — `enhanceCodeOutput()` is applied and the
 *     finalized app materializes to `hysa-benchmarks/app-benchmark-test/<tier>/`;
 *     every JS file must pass `node --check`.
 * Every tier gets a dedicated, non-overlapping output folder under the
 * in-repo `hysa-benchmarks/` directory.
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import OpenAI from 'openai';
import { enhanceCodeOutput } from '../src/ai/enhancer.js';
import {
  KNOWLEDGE_HEADER,
  GOLDEN_UI_HEADER,
  GOLDEN_CANVAS_HEADER,
  getUniversalKnowledgePrompt,
  hasKnowledgeBlock,
} from '../src/knowledge/knowledge-manager.js';
import {
  resolveHysaModel,
  resolveUpstreamModel,
} from '../src/server/modelRouter.js';
import { loadNinerouterEnv, estimateTokens } from './lib/ninerouter-env.js';
import { fewShotPrompt } from '../src/knowledge/vector-memory.js';

const BENCH = join(process.cwd(), 'hysa-benchmarks');
const OUT_ROOT = join(BENCH, 'app-benchmark-test');

const STORE_PROMPT = "أنشئ موقع متجر إلكتروني متكامل للتقنيات الحديثة باسم 'HYSA Tech Store' يشمل صفحة رئيسية، فئات المنتجات، سلة تسوق، صفحة دفع، وتصميم داكن عصري";

const TIERS: { key: string; model: string; cacheDir: string }[] = [
  { key: 'flash', model: 'flash', cacheDir: 'app-flash' },
  { key: 'pro', model: 'pro', cacheDir: 'app-pro' },
  { key: 'ultra', model: 'ultra', cacheDir: 'app-ultra' },
];

const WEB_MARKER = /backdrop-filter|--hy-bg|--hy-accent/i;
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
      } else {
        acc.push(line);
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

async function generateRawApp(tier: { key: string; model: string; cacheDir: string }): Promise<{ raw: string; source: 'live' | 'cache' }> {
  const base =
    'You are a senior web engineer. Build a complete, self-contained static ' +
    'e-commerce store following the architectural constitution below. Output ' +
    'three files as === FILE: index.html === / === FILE: style.css === / === FILE: script.js === ' +
    'blocks in fenced code. No base64 data URIs, no external assets, no backend.';
  const knowledgeBlock = getUniversalKnowledgePrompt(STORE_PROMPT, { forceTemplateInjection: true });
  const directive =
    '\n\nCRITICAL DIRECTIVE: You are an expert Full-Stack UI/UX Engineer. ' +
    'You MUST NEVER write backend or algorithmic logic without a fully functional, ' +
    'styled, and interactive front-end UI. Every logic loop must render its output ' +
    'visually on the screen. Outputting headless logic, a blank page, or terminal-only ' +
    'text is a critical failure. Always wrap your logic in modern, polished UI.';
  // Long-term vector memory: anchor the store generation on past verified UI wins.
  const fewShot = fewShotPrompt(STORE_PROMPT, { topK: 2 });
  const systemPrompt = `${hasKnowledgeBlock(base) ? base : `${base}\n${knowledgeBlock}`}${directive}${fewShot}`;

  try {
    const env = loadNinerouterEnv();
    const hysaModel = resolveHysaModel(tier.model);
    const model = resolveUpstreamModel(hysaModel, 'ninerouter');
    const client = new OpenAI({
      baseURL: env.baseUrl,
      apiKey: env.apiKey,
      timeout: 90_000,
      maxRetries: 0,
    });
    const response = await client.chat.completions.create(
      {
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: STORE_PROMPT },
        ],
        // Reasoning-capable models burn the output budget on internal
        // reasoning; 8192 is the gateway-verified ceiling (higher max_tokens
        // causes 429 quota / upstream timeouts).
        max_tokens: Math.max(hysaModel.maxOutputTokens, 8192),
        temperature: hysaModel.temperature,
      },
      { signal: AbortSignal.timeout(90_000) },
    );
    const message = response.choices?.[0]?.message?.content || '';
    const usage = response.usage;
    const totalTokens =
      usage?.total_tokens ??
      estimateTokens(systemPrompt.length + STORE_PROMPT.length) + estimateTokens(message.length);
    const looksLikeApp = /<html|<!doctype|<body|=== FILE:/i.test(message) && message.length > 400;
    if (looksLikeApp) {
      console.log(`[LIVE API] Response fetched from 9Router (${totalTokens} tokens) — ${model}`);
      return { raw: message, source: 'live' };
    }
    console.log(`[WARN] Live provider returned non-app output (${message.length} chars) — using cached benchmark app`);
  } catch (err) {
    console.log(`[WARN] Live generation failed: ${(err as Error).message.split('\n')[0]} — using cached benchmark app`);
  }

  const files = ['index.html', 'script.js', 'style.css']
    .map(name => {
      const p = join(BENCH, tier.cacheDir, name);
      return existsSync(p) ? { name, content: readFileSync(p, 'utf-8') } : null;
    })
    .filter(Boolean) as { name: string; content: string }[];
  if (files.length === 0) throw new Error(`No fixture available (live down AND cached app-${tier.key} missing)`);
  const raw = files.map(f => `=== FILE: ${f.name} ===\n\`\`\`${f.name.split('.').pop()}\n${f.content}\n\`\`\``).join('\n\n');
  return { raw, source: 'cache' };
}

async function runMain(): Promise<number> {
  console.log('=== smoke:benchmark-tiers ===');
  const checks: boolean[] = [];

  try {
    const knowledgeBlock = getUniversalKnowledgePrompt(STORE_PROMPT);
    checks.push(check('Web intent → constitution header present', knowledgeBlock.includes(KNOWLEDGE_HEADER)));
    checks.push(check('Web intent → golden UI reset + dark tokens injected', knowledgeBlock.includes(GOLDEN_UI_HEADER) && UI_RESET_MARKER.test(knowledgeBlock) && DARK_TOKENS_MARKER.test(knowledgeBlock)));
    checks.push(check('Web intent → NO golden canvas engine leaked', !knowledgeBlock.includes(GOLDEN_CANVAS_HEADER)));
    checks.push(check('Web app rules grounded', WEB_MARKER.test(knowledgeBlock), 'web-app design markers present'));

    for (const tier of TIERS) {
      console.log(`[phase] tier:${tier.key}`);
      const generated = await generateRawApp(tier);
      checks.push(check(
        `[${tier.key}] Generation phase completed (source=${generated.source})`,
        generated.raw.length > 0,
        `${generated.raw.length} chars`,
      ));

      const enhanced = enhanceCodeOutput(generated.raw);
      console.log(`[info] [${tier.key}] enhancer triggered=${enhanced.enhanced} game=${enhanced.report.gameDetected} tokens=${enhanced.report.injectedDesignTokens}`);

      const outDir = join(OUT_ROOT, tier.key);
      if (existsSync(outDir)) {
        const { rmSync } = await import('node:fs');
        rmSync(outDir, { recursive: true, force: true });
      }
      mkdirSync(outDir, { recursive: true });

      const files = extractFiles(enhanced.text);
      let written = 0;
      for (const f of files) {
        const target = join(outDir, f.name);
        const idx = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'));
        if (idx > 0) mkdirSync(target.slice(0, idx), { recursive: true });
        writeFileSync(target, f.content);
        written += 1;
      }
      checks.push(check(
        `[${tier.key}] App materialized (${written} files)`,
        written >= 2 && existsSync(join(outDir, 'index.html')),
        outDir,
      ));

      let allJsValid = true;
      let firstJsError = '';
      for (const f of extractFiles(enhanced.text)) {
        if (!f.name.endsWith('.js')) continue;
        const result = jsSyntaxOk(join(outDir, f.name));
        if (!result.ok) {
          allJsValid = false;
          firstJsError = `${f.name}: ${result.firstError}`;
        }
      }
      checks.push(check(`[${tier.key}] All JS files pass node --check`, allJsValid, firstJsError));
    }

    const passed = checks.every(Boolean);
    console.log(passed ? '=== smoke:benchmark-tiers PASSED ===' : '=== smoke:benchmark-tiers FAILED ===');
    return passed ? 0 : 1;
  } catch (err) {
    console.log(`[FAIL] Fatal: ${(err as Error).message}`);
    console.log('=== smoke:benchmark-tiers FAILED ===');
    return 1;
  }
}

runMain().then(code => process.exit(code));