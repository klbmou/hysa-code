/**
 * verify-code-enhancer.ts — end-to-end verification of the automatic code
 * quality & UI enhancer pipeline.
 *
 * 1. Loads a REAL model-generated app (the flash-tier Space Invaders output in
 *    ../hysa-benchmarks/app-flash) as the source fixture.
 * 2. Runs the enhancer's multi-block output through `enhanceCodeOutput` the
 *    exact same way Pro/Ultra pipelines do.
 * 3. Materializes the enhanced files into ../hysa-benchmarks/app-enhanced.
 * 4. Asserts modern design tokens, fonts, particle systems, Web Audio, screen
 *    shake, and Start/Game Over overlays are present in the output.
 * 5. Syntax-checks every enhanced .js file.
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { enhanceCodeOutput } from '../src/ai/enhancer.js';

const BENCH = resolve('..', 'hysa-benchmarks');
const SRC_DIR = join(BENCH, 'app-flash');
const OUT_DIR = join(BENCH, 'app-enhanced');

function check(label: string, ok: boolean, detail = ''): boolean {
  const line = `${ok ? '[OK]' : '[FAIL]'} ${label}${detail ? ` — ${detail}` : ''}`;
  console.log(ok ? line : line);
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

function main(): number {
  console.log('=== benchmark:code-enhancer ===');
  const files = existsSync(SRC_DIR)
    ? ['index.html', 'script.js', 'style.css']
        .map(name => {
          const p = join(SRC_DIR, name);
          return existsSync(p) ? { name, content: readFileSync(p, 'utf-8') } : null;
        })
        .filter(Boolean) as { name: string; content: string }[]
    : [];

  if (files.length === 0) {
    console.log('[FAIL] Source fixture not found (previous benchmark app-flash output is missing)');
    console.log('=== benchmark:code-enhancer FAILED ===');
    return 1;
  }

  const input = files
    .map(f => `=== FILE: ${f.name} ===\n\`\`\`${f.name.split('.').pop()}\n${f.content}\n\`\`\``)
    .join('\n\n');

  const enhanced = enhanceCodeOutput(input);
  const checks: boolean[] = [];

  console.log(`[OK] Enhanced ${enhanced.report.matchedBlocks.length} block(s) | theme=${enhanced.report.theme} | gameDetected=${enhanced.report.gameDetected}`);

  checks.push(check('Modern Google Fonts injected (Inter/Press Start 2P)', enhanced.text.includes('fonts.googleapis.com') && enhanced.text.includes('Press+Start+2P')));
  checks.push(check('Modern design tokens present (--hy-accent)', enhanced.text.includes('--hy-accent')));
  checks.push(check('CSS reset + responsive canvas wrapper present', enhanced.text.includes('box-sizing: border-box') && enhanced.text.includes('.hy-canvas-wrap')));
  checks.push(check('Particle explosion system injected', enhanced.text.includes('spawnBurst') && enhanced.text.includes('renderFx')));
  checks.push(check('Screen shake injected', enhanced.text.includes('FX.shake')));
  checks.push(check('Web Audio feedback injected', enhanced.text.includes('AudioContext') && enhanced.text.includes('FX.explosionSound')));
  checks.push(check('Start Menu overlay present', enhanced.text.includes('hy-start-overlay')));
  checks.push(check('Game Over overlay present', enhanced.text.includes('hy-gameover-overlay')));
  checks.push(check('Overlay state machine (HYSA_FX.layout) present', enhanced.text.includes('FX.layout') && enhanced.text.includes('showGameOver') && enhanced.text.includes('FX.sync')));

  if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });
  let written = 0;
  for (const f of extractFiles(enhanced.text)) {
    const target = join(OUT_DIR, f.name);
    const dir = target.slice(0, Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\')));
    if (dir) mkdirSync(dir, { recursive: true });
    writeFileSync(target, f.content);
    written += 1;
    console.log(`[OK] Wrote ${f.name} (${f.content.length} chars)`);
  }
  if (written === 0) {
    checks.push(check('Enhanced app files written to disk', false, 'no files extracted'));
  } else {
    checks.push(check(`Enhanced app materialized (${written} files)`, true, OUT_DIR));
  }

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
  checks.push(check('Enhanced JS files pass node --check', allJsValid, firstJsError));

  const passed = checks.every(Boolean);
  console.log(passed ? '=== benchmark:code-enhancer PASSED ===' : '=== benchmark:code-enhancer FAILED ===');
  return passed ? 0 : 1;
}

process.exit(main());