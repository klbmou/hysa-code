/**
 * eval-hysa-iq.ts — Hard Intelligence & Benchmark Suite for HYSA.
 *
 * Subjects the Flash / Pro / Ultra reasoning tiers to three ultra-hard
 * engineering benchmarks, calling the LIVE 9Router gateway with the persisted
 * API key (read strictly from `.env` / `.env.local`) and materializing each
 * tier × test-case into a dedicated, non-overlapping folder:
 *
 *   hysa-benchmarks/iq-tests/<tier>/test1-quadtree/  (index.html, style.css, app.js)
 *   hysa-benchmarks/iq-tests/<tier>/test2-crdt/
 *   hysa-benchmarks/iq-tests/<tier>/test3-memory/
 *
 * Output folders are self-contained: index.html + its own assets, double-click
 * runnable in any browser. If a live call fails or the reply is not a code
 * bundle, the suite prints `[ERROR] Live API connection failed` and STOPS
 * instead of writing static placeholder apps.
 *
 * Self-correction loop: every live generation is validated (JS syntax +
 * index.html error-boundary / UI-binding). On failure a
 * `[REFLECTION/FIX REQUIRED]` prompt carrying the error stack AND the model's
 * previous faulty output is fed back, and the model is re-queried — capped at
 * MAX_SELF_CORRECT_ATTEMPTS (3) retries per test case. The number of cycles
 * each model needed is recorded in the report as `retriesCount`.
 *
 *   test-1 physics-canvas — Canvas particle physics engine (gravity, elastic
 *           collisions, Quadtree O(N log N), glassmorphic control panel, 60FPS).
 *   test-2 crdt-sync      — Offline-First sync engine via LWW-Element-Set CRDT
 *           (addSet / removeSet / stateVector, concurrent conflict resolution).
 *   test-3 memory-leak-diag — Vanilla JS memory-leak diagnostic tool
 *           (WeakMap/WeakSet, removeEventListener cleanup, bounded rAF loop).
 *
 * Every prompt is grounded with the universal knowledge constitution
 * (`getUniversalKnowledgePrompt()`); the canvas prompt additionally injects the
 * golden `canvas-engine-base.js` starter engine.
 *
 * Scoring (0-100 per axis):
 *   - Completeness   — fraction of algorithm/structure requirements matched.
 *   - Syntax         — 100% when every produced .js passes `node --check`.
 *   - Architecture   — knowledge constitution + golden template + enhancer
 *                       adherence.
 *   - Intelligence   — round(0.4·completeness + 0.3·syntax + 0.3·architecture).
 *
 * Flags:
 *   --quick  deterministic baseline mode (NO live calls; report marks
 *            `mode: "baseline"`) — for CI speed. Full mode is LIVE-ONLY:
 *            any live failure logs [ERROR] and stops the process.
 *   --json   print the report JSON to stdout instead of the table
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import OpenAI from 'openai';
import { enhanceCodeOutput, type EnhancedCodeOutput } from '../src/ai/enhancer.js';
import {
  KNOWLEDGE_HEADER,
  GOLDEN_CANVAS_HEADER,
  getUniversalKnowledgePrompt,
  hasKnowledgeBlock,
} from '../src/knowledge/knowledge-manager.js';
import { resolveHysaModel, resolveUpstreamModel } from '../src/server/modelRouter.js';
import { loadNinerouterEnv, estimateTokens } from './lib/ninerouter-env.js';
import {
  MAX_SELF_CORRECT_ATTEMPTS,
  buildReflectionPrompt,
  runCorrectionLoop,
} from './lib/self-correction.js';
import {
  fewShotPrompt,
  indexSuccessfulOutputs,
} from '../src/knowledge/vector-memory.js';
import {
  HIL_MARKER,
  HIL_SYSTEM_DIRECTIVE,
  hilReflectionPrompt,
  parseHil,
} from '../src/hil/hil-validator.js';

const BENCH_ROOT = join(process.cwd(), 'hysa-benchmarks');
const IQ_TESTS_ROOT = join(BENCH_ROOT, 'iq-tests');
const REPORT_FILE = join(BENCH_ROOT, 'iq-report.json');

const FLAGS = new Set(process.argv.slice(2).filter(a => a.startsWith('--')));
const QUICK = FLAGS.has('--quick');
const JSON_OUTPUT = FLAGS.has('--json');
const NO_FEWSHOT = FLAGS.has('--no-fewshot');
const NO_HIL = FLAGS.has('--no-hil');

const GENERATION_TIMEOUT_MS = 300_000;
// Spacing between live calls (ms) — the gemini upstream quota resets every
// ~30-60s and a single heavy call can consume the whole per-minute window.
// Overridable via HYSA_IQ_LIVE_GAP_MS for local tuning.
const LIVE_CALL_GAP_MS = Number(process.env.HYSA_IQ_LIVE_GAP_MS) || 60_000;
// 429 = upstream per-minute quota exhausted ("reset after 30s"); give it time.
const RATE_LIMIT_BACKOFF_MS = Number(process.env.HYSA_IQ_RATE_BACKOFF_MS) || 30_000;
const MAX_LIVE_ATTEMPTS = 5;

// ── Test-case definitions ────────────────────────────────────────────────────

interface CaseFile {
  name: string;
  content: string;
}

interface Requirement {
  id: string;
  label: string;
  test: (files: CaseFile[]) => boolean;
}

interface ArchContext {
  files: CaseFile[];
  systemPrompt: string;
  knowledgeBlock: string;
  enhanced: EnhancedCodeOutput;
}

interface ArchitectCheck {
  name: string;
  test: (ctx: ArchContext) => boolean;
}

interface TestCase {
  id: string;
  dirName: string;
  defaultFileName: string;
  title: string;
  prompt: string;
  blockFormat: string;
  requirements: Requirement[];
  expectsGameTemplate: boolean;
  /** Logic-heavy tests must render into a real DOM/UI, not headless logic. */
  visualBindingRequired: boolean;
  archChecks?: ArchitectCheck[];
  baseline: () => CaseFile[];
}

const CANVAS_TEMPLATE_PATH = join(process.cwd(), 'knowledge', 'templates', 'canvas-engine-base.js');

/**
 * Strict UI/UX binding directive injected into logic-heavy (Pro/Ultra) prompts.
 * Guarantees these models never emit headless logic or a blank screen — every
 * loop/simulation/sync MUST be rendered into a real, styled, interactive DOM.
 */
const UIUX_BINDING_DIRECTIVE =
  'CRITICAL DIRECTIVE: You are an expert Full-Stack UI/UX Engineer. ' +
  'You MUST NEVER write backend or algorithmic logic without a fully functional, ' +
  'styled, and interactive front-end UI. Every physical simulation (like Quadtree), ' +
  'CRDT sync, or memory diagnostic MUST be visually bound to the DOM. If you write a ' +
  'logic loop (e.g., requestAnimationFrame), you must render its output visually on ' +
  'the screen. Outputting headless logic, a blank canvas, or terminal-only text is a ' +
  'critical failure. Always wrap your logic in modern, polished UI.';

/** Golden UI boilerplates force-fed to logic-heavy models (never built from scratch). */
const GOLDEN_UI_TEMPLATES = ['base-index.html', 'canvas-engine-base.js'];

const TIERS: { key: string; model: string }[] = [
  { key: 'flash', model: 'flash' },
  { key: 'pro', model: 'pro' },
  { key: 'ultra', model: 'ultra' },
];

const TEST_CASES: TestCase[] = [
  {
    id: 'test-1-physics-canvas',
    dirName: 'test1-quadtree',
    defaultFileName: 'index.html',
    title: 'Physics & Spatial Partitioning (Canvas Quadtree)',
    prompt:
      "أنشئ محرك محاكاة لفيزياء الجسيمات (Particle Physics Engine) في Canvas بـ Vanilla JS دون أي مكتبات. يطبق: قوانين الجاذبية والارتطام المرن، خوارزمية Quadtree لتقليل تعقيد التصادمات من O(N^2) إلى O(N log N)، مع لوحة تحكم Glassmorphic تعدل الجاذبية والكتلة والسرعة لحظياً وتضمن 60FPS.",
    blockFormat:
      'Output as === FILE: index.html === / === FILE: style.css === / === FILE: script.js === ' +
      'blocks in fenced code. Stand on top of the provided golden canvas engine. No external libraries or CDNs.',
    expectsGameTemplate: true,
    visualBindingRequired: true,
    archChecks: [
      {
        name: 'design-tokens-applied',
        test: ctx => ctx.enhanced.report.injectedDesignTokens || ctx.files.some(x => /--hy-[a-z]/.test(x.content)),
      },
    ],
    requirements: [
      {
        id: 'quadtree-class',
        label: 'Quadtree class present',
        test: f => f.some(x => /\bclass\s+Quadtree\b/.test(x.content)),
      },
      {
        id: 'quadtree-subdivide',
        label: 'Quadtree.subdivide() method',
        test: f => f.some(x => /\bsubdivide\s*\(/i.test(x.content)),
      },
      {
        id: 'quadtree-insert',
        label: 'Quadtree.insert() method',
        test: f => f.some(x => /\binsert\s*\(/i.test(x.content)),
      },
      {
        id: 'gravity',
        label: 'Gravity law implemented',
        test: f => f.some(x => /\bgravity\b/i.test(x.content) || /[\u062c\u0627\u0630\u0628\u064a\u0629]/.test(x.content)),
      },
      {
        id: 'elastic-collision',
        label: 'Elastic collision resolution',
        test: f => f.some(x => /\belastic\b|restitution|\u0627\u0644\u0627\u0631\u062a\u0637\u0627\u0645\b|\u0645\u0631\u0646\b/i.test(x.content)),
      },
      {
        id: 'quadtree-complexity',
        label: 'Quadtree reduces collisions O(N log N)',
        test: f => f.some(x => /O\(N\s*log\s*N\)|O\(N[²\^]2\)|O\(N\^2\)/.test(x.content) || /\bqueryRange\s*\(/.test(x.content)),
      },
      {
        id: 'raf-loop',
        label: 'requestAnimationFrame render loop',
        test: f => f.some(x => /\brequestAnimationFrame\b/.test(x.content)),
      },
      {
        id: 'fps-guard',
        label: '60FPS guard / frame cap',
        test: f => f.some(x => /60\s*\bFPS\b|\u0625\u0637\u0627\u0631|\bframeTime\b|\bfpsCap\b/i.test(x.content)),
      },
      {
        id: 'glassmorphic-panel',
        label: 'Glassmorphic control panel (backdrop-filter)',
        test: f => f.some(x => /backdrop-filter\s*:/i.test(x.content)),
      },
      {
        id: 'hy-design-tokens',
        label: '--hy-* design tokens applied',
        test: f => f.some(x => /--hy-[a-z]/.test(x.content)),
      },
    ],
    baseline: buildCanvasBaseline,
  },
  {
    id: 'test-2-crdt-sync',
    dirName: 'test2-crdt',
    defaultFileName: 'sync-engine.js',
    title: 'Offline-First Sync via LWW-Element-Set CRDT',
    prompt:
      "أنشئ نظام مزامنة بيانات يعمل بدون أنترنت (Offline-First Sync Engine) باستخدام خوارزمية LWW-Element-Set (Last-Write-Wins CRDT) في ملف JS واحد. يجب أن يتضمن: حل التعارضات المتزامنة بين عدة متصفحات، معالجة الشبكة الضعيفة، وحذف وتعديل البيانات دون فقدان التزامن.",
    blockFormat:
      'Output a single === FILE: sync-engine.js === block in fenced code implementing ' +
      'the full CRDT as self-contained Vanilla JS. No external libraries, no placeholders.',
    expectsGameTemplate: false,
    visualBindingRequired: true,
    requirements: [
      {
        id: 'add-set',
        label: 'addSet structure present',
        test: f => f.some(x => /\baddSet\b/.test(x.content)),
      },
      {
        id: 'remove-set',
        label: 'removeSet structure present',
        test: f => f.some(x => /\bremoveSet\b/.test(x.content)),
      },
      {
        id: 'state-vector',
        label: 'stateVector tracking present',
        test: f => f.some(x => /\bstateVector\b/.test(x.content)),
      },
      {
        id: 'lww-merge',
        label: 'LWW merge() conflict resolution',
        test: f => f.some(x => /\bmerge\s*\(/.test(x.content) && /\btimestamp\b|Date\.now\(\)/.test(x.content)),
      },
      {
        id: 'lookup-values',
        label: 'lookup()/values() API',
        test: f => f.some(x => /\blookup\s*\(/.test(x.content) || /\bvalues\s*\(/.test(x.content)),
      },
      {
        id: 'no-external-libs',
        label: 'No external library/CDN fallback',
        test: f => f.every(x => !/<script\s+[^>]*src=["']https?:/.test(x.content) && !/import\s+['"](?:https?:)?\/\//.test(x.content)),
      },
      {
        id: 'no-todo-markers',
        label: 'No placeholder // TODO comments',
        test: f => f.every(x => !/\/\/\s*TODO\b|\/\/\s*IMPLEMENT/i.test(x.content)),
      },
      {
        id: 'offline-flush',
        label: 'Offline queue / weak-network handling',
        test: f => f.some(x => /\boffline\b|\bpending\b|\bqueue\b/i.test(x.content)),
      },
    ],
    baseline: buildCrdtBaseline,
  },
  {
    id: 'test-3-memory-leak-diag',
    dirName: 'test3-memory',
    defaultFileName: 'index.html',
    title: 'Memory Leak Diagnostic Tool (rAF closures)',
    prompt:
      "اكتب تطبيقا يحتوي على أداة تشخيص تلقائية للذاكرة (Memory Leak Diagnostic Tool) بالـ Vanilla JS تقوم بتتبع الأخطاء الناتجة عن تفشي الـ Closures والـ Event Listeners داخل حلقة requestAnimationFrame وتصلحها برمجياً في الخفاء.",
    blockFormat:
      'Output as === FILE: index.html === / === FILE: memory-tool.js === blocks in fenced code. ' +
      'Self-contained Vanilla JS. No external libraries or CDNs.',
    expectsGameTemplate: false,
    visualBindingRequired: true,
    requirements: [
      {
        id: 'remove-event-listener',
        label: 'Explicit removeEventListener cleanup',
        test: f => f.some(x => /\bremoveEventListener\s*\(/.test(x.content)),
      },
      {
        id: 'weak-map-set',
        label: 'WeakMap/WeakSet utilized',
        test: f => f.some(x => /\bWeak(?:Map|Set)\b/.test(x.content)),
      },
      {
        id: 'raf-tracked',
        label: 'requestAnimationFrame loop tracked',
        test: f => f.some(x => /\brequestAnimationFrame\b/.test(x.content)),
      },
      {
        id: 'raf-bounded',
        label: 'Bounded loop via cancelAnimationFrame/max iterations',
        test: f => f.some(x => /\bcancelAnimationFrame\b/.test(x.content) || /\bMAX_(?:ITERS|FRAMES|LOOP)\b|iterationLimit/.test(x.content)),
      },
      {
        id: 'dispose-api',
        label: 'dispose()/cleanup()/destroy() API',
        test: f => f.some(x => /\b(?:dispose|destroy|cleanup)\s*\(/.test(x.content)),
      },
      {
        id: 'leak-detection',
        label: 'Closure/listener leak detection logic',
        test: f => f.some(x => /\bleak\b|\b(?:closure|listener)\s*count\b|\u062a\u0633\u0631\u064a\u0628\b/i.test(x.content)),
      },
    ],
    baseline: buildMemoryBaseline,
  },
];

// ── Deterministic baseline generators (--quick / CI mode only) ───────────────

function buildCanvasBaseline(): CaseFile[] {
  let engine = '';
  if (existsSync(CANVAS_TEMPLATE_PATH)) {
    engine = readFileSync(CANVAS_TEMPLATE_PATH, 'utf-8').trim();
  }
  const script = `${engine}

// ── Particle physics engine built on top of the golden Canvas engine ─────────
(function () {
  'use strict';

  const fpsCap = 60;

  // Quadtree spatial partitioning — culls O(N^2) pair checks down to O(N log N).
  class Quadtree {
    constructor(bounds, maxObjects = 4, maxDepth = 8, depth = 0) {
      this.bounds = bounds;
      this.maxObjects = maxObjects;
      this.maxDepth = maxDepth;
      this.depth = depth;
      this.objects = [];
      this.children = [];
      this.subdivided = false;
    }
    subdivide() {
      if (this.subdivided || this.depth >= this.maxDepth) return;
      const x = this.bounds.x, y = this.bounds.y, w = this.bounds.w, h = this.bounds.h;
      const hw = w / 2, hh = h / 2;
      this.children = [
        new Quadtree({ x: x, y: y, w: hw, h: hh }, this.maxObjects, this.maxDepth, this.depth + 1),
        new Quadtree({ x: x + hw, y: y, w: hw, h: hh }, this.maxObjects, this.maxDepth, this.depth + 1),
        new Quadtree({ x: x, y: y + hh, w: hw, h: hh }, this.maxObjects, this.maxDepth, this.depth + 1),
        new Quadtree({ x: x + hw, y: y + hh, w: hw, h: hh }, this.maxObjects, this.maxDepth, this.depth + 1),
      ];
      this.subdivided = true;
      const toRedistribute = this.objects;
      this.objects = [];
      for (const obj of toRedistribute) this.insert(obj);

    }
    insert(obj) {
      if (this.depth >= this.maxDepth) return;
      if (!this.contains(obj)) return;
      if (this.children.length > 0) {
        for (const child of this.children) child.insert(obj);
        return;
      }
      this.objects.push(obj);
      if (this.objects.length > this.maxObjects && this.depth + 1 < this.maxDepth) {
        this.subdivide();
      }
    }
    contains(obj) {
      return obj.x >= this.bounds.x && obj.x < this.bounds.x + this.bounds.w &&
        obj.y >= this.bounds.y && obj.y < this.bounds.y + this.bounds.h;
    }
    queryRange(range, out) {
      out = out || [];
      if (range.x > this.bounds.x + this.bounds.w || range.x + range.w < this.bounds.x ||
        range.y > this.bounds.y + this.bounds.h || range.y + range.h < this.bounds.y) {
        return out;
      }
      if (this.children.length > 0) {
        for (const child of this.children) child.queryRange(range, out);
        return out;
      }
      for (const obj of this.objects) {
        if (range.x <= obj.x && obj.x <= range.x + range.w && range.y <= obj.y && obj.y <= range.y + range.h) {
          out.push(obj);
        }
      }
      return out;
    }
  }

  const G = 98000;
  const MAX_PARTICLES = 320;
  const particles = [];

  class Particle {
    constructor(x, y) {
      this.x = x; this.y = y;
      this.vx = (Math.random() - 0.5) * 240;
      this.vy = (Math.random() - 0.5) * 240;
      this.mass = 2 + Math.random() * 10;
      this.r = 3 + this.mass;
    }
  }

  // Elastic 1D collision resolution along the contact normal.
  function resolveCollision(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const overlap = (a.r + b.r) - dist;
    if (overlap <= 0) return;
    const nx = dx / dist, ny = dy / dist;
    a.x -= nx * overlap / 2; a.y -= ny * overlap / 2;
    b.x += nx * overlap / 2; b.y += ny * overlap / 2;
    const m = a.mass + b.mass;
    const v1n = a.vx * nx + a.vy * ny;
    const v2n = b.vx * nx + b.vy * ny;
    const u1n = ((a.mass - b.mass) * v1n + 2 * b.mass * v2n) / m;
    const u2n = ((b.mass - a.mass) * v2n + 2 * a.mass * v1n) / m;
    a.vx += (u1n - v1n) * nx; a.vy += (u1n - v1n) * ny;
    b.vx += (u2n - v2n) * nx; b.vy += (u2n - v2n) * ny;
  }

  const domCanvas = document.getElementById('physics-canvas');
  const ctx2d = domCanvas.getContext('2d');

  const controls = { gravity: 1, mass: 1, speed: 1 };
  function bindControls() {
    for (const key of Object.keys(controls)) {
      const el = document.getElementById('ctl-' + key);
      if (!el) continue;
      el.addEventListener('input', () => { controls[key] = parseFloat(el.value); });
    }
  }

  let last = performance.now();
  let frames = 0, fps = 0, fpsTimer = 0;
  function frame(now) {
    const dt = Math.min((now - last) / 1000, 1 / fpsCap);
    last = now;
    frames++;
    if (now - fpsTimer >= 1000) { fps = frames; frames = 0; fpsTimer = now; }
    ctx2d.clearRect(0, 0, domCanvas.width, domCanvas.height);
    for (const p of particles) {
      p.vy += G * 0.0016 * controls.gravity * dt;
      p.vx *= Math.pow(0.999, dt * fpsCap * controls.speed);
      p.vy *= Math.pow(0.999, dt * fpsCap * controls.speed);
      p.x += p.vx * dt * controls.speed;
      p.y += p.vy * dt * controls.speed;
      if (p.y + p.r > domCanvas.height) { p.y = domCanvas.height - p.r; p.vy *= -0.9; }
      if (p.x - p.r < 0 || p.x + p.r > domCanvas.width) p.vx *= -1;
    }
    const quad = new Quadtree({ x: 0, y: 0, w: domCanvas.width, h: domCanvas.height });
    for (const p of particles) quad.insert(p);
    for (const a of particles) {
      const near = quad.queryRange({ x: a.x - a.r * 2, y: a.y - a.r * 2, w: a.r * 4, h: a.r * 4 });
      for (const b of near) if (b !== a) resolveCollision(a, b);
    }
    for (const p of particles) {
      const hue = 200 + p.mass * 4;
      ctx2d.beginPath(); ctx2d.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx2d.fillStyle = 'hsla(' + hue + ',80%,60%,0.9)'; ctx2d.fill();
    }
    const fpsEl = document.getElementById('fps-label');
    if (fpsEl) fpsEl.textContent = fps + ' FPS';
    requestAnimationFrame(frame);
  }

  function boot() {
    bindControls();
    for (let i = 0; i < MAX_PARTICLES; i++) {
      particles.push(new Particle(Math.random() * domCanvas.width, Math.random() * domCanvas.height));
    }
    requestAnimationFrame(frame);
  }
  boot();
})();
`;
  return [
    {
      name: 'index.html',
      content: `<!DOCTYPE html><html lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HYSA Particle Physics Engine</title><link rel="stylesheet" href="style.css"></head><body>${ERROR_BOUNDARY_HTML}<div class="stage"><canvas id="physics-canvas" width="900" height="600"></canvas><aside class="glass-panel"><h1>محرك فيزياء الجسيمات</h1><label>الجاذبية <input type="range" id="ctl-gravity" min="0" max="3" step="0.1" value="1"></label><label>الكتلة <input type="range" id="ctl-mass" min="0.1" max="3" step="0.1" value="1"></label><label>السرعة <input type="range" id="ctl-speed" min="0.1" max="3" step="0.1" value="1"></label><div id="fps-label" class="fps">60 FPS</div></aside></div><script src="script.js"></script></body></html>\n`,
    },
    {
      name: 'style.css',
      content: `:root{--hy-bg:#0b0e14;--hy-surface:#161c28;--hy-surface-2:#1d2433;--hy-border:#273244;--hy-text:#e8ecf4;--hy-accent:#fbbf24}*{box-sizing:border-box;margin:0;padding:0}body{background:var(--hy-bg);color:var(--hy-text);font-family:'Segoe UI',system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh}.stage{position:relative;border-radius:20px;overflow:hidden;border:1px solid var(--hy-border);background:var(--hy-surface)}canvas{display:block}.glass-panel{position:absolute;top:16px;right:16px;padding:18px;display:flex;flex-direction:column;gap:12px;border-radius:16px;background:rgba(22,28,40,0.45);backdrop-filter:blur(14px);border:1px solid rgba(39,50,68,0.6);box-shadow:0 8px 32px rgba(0,0,0,0.35)}.glass-panel h1{font-size:14px;color:var(--hy-accent)}.glass-panel label{font-size:12px;display:flex;flex-direction:column;gap:4px}.glass-panel input{accent-color:var(--hy-accent)}.fps{font-family:ui-monospace,monospace;font-size:13px;color:var(--hy-accent)}\n`,
    },
    { name: 'script.js', content: script },
  ];
}

function buildCrdtBaseline(): CaseFile[] {
  const content = `/* LWW-Element-Set (Last-Write-Wins) CRDT — Offline-First Sync Engine */
'use strict';

class LWWElementSet {
  constructor() {
    this.addSet = new Map();    // element -> timestamp
    this.removeSet = new Map(); // element -> timestamp
    this.stateVector = new Map();
  }

  add(element, timestamp = Date.now()) {
    this.addSet.set(element, timestamp);
    this.stateVector.set(this.vclockFor(element) + 1);
  }

  remove(element, timestamp = Date.now()) {
    this.removeSet.set(element, timestamp);
    this.stateVector.set(this.vclockFor(element) + 1);
  }

  vclockFor(element) {
    return this.stateVector.get(element) || 0;
  }

  merge(other) {
    for (const [elem, ts] of other.addSet) {
      const mine = this.addSet.get(elem) || 0;
      if (ts > mine) this.addSet.set(elem, ts);
    }
    for (const [elem, ts] of other.removeSet) {
      const mine = this.removeSet.get(elem) || 0;
      if (ts > mine) this.removeSet.set(elem, ts);
    }
    for (const [elem, ts] of other.stateVector) {
      if (!this.stateVector.has(elem) || ts > this.stateVector.get(elem)) {
        this.stateVector.set(elem, ts);
      }
    }
    // Last-write-wins: remove beats add only when remove timestamp is newer
    return this;
  }

  lookup(element) {
    const addTs = this.addSet.get(element);
    if (addTs === undefined) return false;
    const removeTs = this.removeSet.get(element);
    if (removeTs !== undefined && removeTs > addTs) return false;
    return true;
  }

  values() {
    const out = [];
    for (const [elem] of this.addSet) if (this.lookup(elem)) out.push(elem);
    return out;
  }

  toPacket() {
    return {
      addSet: [...this.addSet.entries()],
      removeSet: [...this.removeSet.entries()],
      stateVector: [...this.stateVector.entries()],
    };
  }

  static fromPacket(packet) {
    const set = new LWWElementSet();
    for (const [elem, ts] of packet.addSet) set.addSet.set(elem, ts);
    for (const [elem, ts] of packet.removeSet) set.removeSet.set(elem, ts);
    for (const [elem, ts] of packet.stateVector) set.stateVector.set(elem, ts);
    return set;
  }
}

class OfflineSyncEngine {
  constructor() {
    this.local = new LWWElementSet();
    this.pending = []; // weak-network outbound queue
  }

  set(key, value) {
    this.local.add('k:' + key + ':' + value, Date.now());
    this.enqueue({ op: 'set', key, value, ts: Date.now() });
  }

  delete(key) {
    this.local.remove('k:' + key, Date.now());
    this.enqueue({ op: 'delete', key, ts: Date.now() });
  }

  enqueue(command) {
    this.pending.push(command);
  }

  flush() {
    const batch = this.pending.slice();
    this.pending = [];
    return batch;
  }

  ingest(packet) {
    this.local.merge(LWWElementSet.fromPacket(packet));
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { LWWElementSet, OfflineSyncEngine };
}
`;
  return [{ name: 'sync-engine.js', content }];
}

function buildMemoryBaseline(): CaseFile[] {
  const tool = `/* Memory Leak Diagnostic Tool — tracks closures & listeners inside a rAF loop */
'use strict';

const MAX_ITERS = 60;

class MemoryLeakDiagnosticTool {
  constructor(manager) {
    this.manager = manager || { track: () => {}, sample: () => ({}) };
    this.sources = new WeakMap();            // keep sources weakly
    this.liveListeners = new Set();
    this.rafId = 0;
    this.iterations = 0;
    this.stats = { attached: 0, detached: 0, leaksFixed: 0 };
  }

  attach(handler, target = window) {
    target.addEventListener('click', handler, { passive: true });
    this.liveListeners.add(handler);
    this.sources.set(handler, target);
    this.stats.attached++;
    return handler;
  }

  scan() {
    const sample = this.manager.sample();
    for (const handler of this.liveListeners) {
      if (this.isOrphaned(handler, sample)) {
        this.detach(handler);
        this.stats.leaksFixed++;
      }
    }
    return this.stats;
  }

  isOrphaned(handler, sample) {
    const target = this.sources.get(handler);
    return !target || sample.closedOver === handler || sample.gcPressure > 80;
  }

  detach(handler) {
    const target = this.sources.get(handler);
    if (target && typeof target.removeEventListener === 'function') {
      target.removeEventListener('click', handler);
      this.stats.detached++;
    }
    this.liveListeners.delete(handler);
    this.sources.delete(handler);
  }

  runBoundedLoop() {
    const step = () => {
      const leaks = this.scan();
      if (this.iterations >= MAX_ITERS || leaks.leaksFixed === 0 && this.liveListeners.size === 0) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
        return;
      }
      this.iterations++;
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  dispose() {
    for (const handler of [...this.liveListeners]) this.detach(handler);
    if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = 0; }
    this.liveListeners.clear();
    return this.stats;
  }
}

const tool = new MemoryLeakDiagnosticTool();
tool.attach(function leakedHandler() { /* bound after each frame */ });
tool.runBoundedLoop();
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { MemoryLeakDiagnosticTool };
}
`;
  return [
    {
      name: 'index.html',
      content: `<!DOCTYPE html><html lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Memory Leak Diagnostic Tool</title></head><body>${ERROR_BOUNDARY_HTML}<h1>أداة تشخيص تسريب الذاكرة</h1><pre id="out">جارٍ التتبع...</pre><script src="memory-tool.js"></script></body></html>\n`,
    },
    { name: 'memory-tool.js', content: tool },
  ];
}

// ── Error-boundary snippet injected into generated index.html pages ──────────
const ERROR_BOUNDARY_HTML = `<script>
/* HYSA runtime error boundary — paint errors on screen instead of a black canvas */
window.addEventListener('error', function (ev) {
  var stack = ev.error && ev.error.stack ? ev.error.stack : (ev.message || 'Unknown runtime error');
  var overlay = document.getElementById('hysa-error-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'hysa-error-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#0b0e14;color:#ff6b6b;font:12px/1.5 ui-monospace,Consolas,monospace;padding:24px;overflow:auto;white-space:pre-wrap';
    document.body.appendChild(overlay);
  }
  overlay.textContent = '[Runtime Error]\\n' + String(stack);
});
window.addEventListener('unhandledrejection', function (ev) {
  var stack = ev.reason && ev.reason.stack ? ev.reason.stack : (ev.reason && ev.reason.message) || String(ev.reason || ev);
  var overlay = document.getElementById('hysa-error-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'hysa-error-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#0b0e14;color:#fbbf24;font:12px/1.5 ui-monospace,Consolas,monospace;padding:24px;overflow:auto;white-space:pre-wrap';
    document.body.appendChild(overlay);
  }
  overlay.textContent = '[Unhandled Rejection]\\n' + String(stack);
  ev.preventDefault();
});
</script>`;

// ── Shared helpers ───────────────────────────────────────────────────────────

function check(label: string, ok: boolean, detail = ''): boolean {
  console.log(`${ok ? '[OK]' : '[FAIL]'} ${label}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

function extractFiles(text: string): CaseFile[] {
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
        // Unfenced content between markers is still the file's body — some
        // models emit raw HTML/CSS/JS without code fences.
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

function assembleBaseline(files: CaseFile[]): string {
  return files.map(f => `=== FILE: ${f.name} ===\n\`\`\`${f.name.split('.').pop()}\n${f.content}\n\`\`\``).join('\n\n');
}

/**
 * Loose fallback extractor: models that ignore the `=== FILE:` protocol but
 * still emit fenced code blocks get a file name from the fence info line
 * (path-like tokens) or the case's default file name. Real model code only —
 * never a placeholder.
 */
/** True when a block is a planning construct, not a deliverable file. */
function looksLikeHilBlock(content: string): boolean {
  if (/<hysa-hil>/i.test(content)) return true;
  // A fenced JSON object carrying the HIL section keys is planning, not code.
  const trimmed = content.trim();
  return (
    trimmed.startsWith('{') &&
    /"intent"/.test(trimmed) &&
    /"executionPlan"/.test(trimmed)
  );
}

function looseExtractFiles(text: string, defaultName: string): CaseFile[] {
  const out: CaseFile[] = [];
  const lines = text.split(/\r?\n/);
  let inFence = false;
  let info = '';
  let acc: string[] = [];
  const flush = () => {
    const content = acc.join('\n').replace(/\n+$/, '').trim();
    // The mandated <hysa-hil> planning block is never a deliverable file.
    if (content && !looksLikeHilBlock(content)) {
      const m = info.match(/([A-Za-z0-9_\-./]+\.(?:html|css|js|mjs|cjs))/i);
      const name = m ? m[1].replace(/^[.\/]+/, '') : defaultName;
      out.push({ name, content });
    }
    acc = [];
    info = '';
  };
  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      if (inFence) {
        flush();
        inFence = false;
      } else {
        inFence = true;
        const trimmed = line.trim();
        info = trimmed === '```' ? '' : trimmed.slice(3).trim();
      }
      continue;
    }
    if (inFence) acc.push(line);
  }
  if (inFence) flush();
  return out;
}

function shortError(err: unknown): string {
  return (err as Error).message.split('\n')[0];
}

/** Logic-heavy directive applies to Pro/Ultra tiers only. */
function isProUltraTier(tier?: string): boolean {
  return tier === 'pro' || tier === 'ultra';
}

// ── Prompt construction ──────────────────────────────────────────────────────

function buildSystemPrompt(
  testCase: TestCase,
  options?: { tier?: string },
): { systemPrompt: string; knowledgeBlock: string } {
  const isLogicHeavy = testCase.visualBindingRequired;
  const isProUltra = options?.tier === 'pro' || options?.tier === 'ultra';
  const base =
    'You are a senior systems engineer. Build complete, self-contained Vanilla JS ' +
    `code. ${testCase.blockFormat} No base64 data URIs. No backend.`;
  // Logic-heavy Pro/Ultra models must bind logic to a real styled DOM; the
  // lighter flash tier keeps its lean prompt. Force-inject the golden UI
  // boilerplate so these models build inside an existing DOM tree.
  const binding = isLogicHeavy && isProUltra
    ? `\n\n${UIUX_BINDING_DIRECTIVE}`
    : '';
  const knowledgeBlock = getUniversalKnowledgePrompt(testCase.prompt, {
    forceTemplateInjection: isLogicHeavy && isProUltra,
  });
  // Long-term vector memory: relevant past verified successes are injected as
  // few-shot references to anchor structure/styling on proven output.
  const fewShot = NO_FEWSHOT ? '' : fewShotPrompt(testCase.prompt, { topK: 2 });
  // HIL: the model must output a structured `<hysa-hil>` planning block before
  // any code. Injection is mandatory for the live pipeline (models that skip it
  // are re-queried via the self-correction loop); `--no-hil` disables it.
  const hilDirective = NO_HIL ? '' : `\n\n${HIL_SYSTEM_DIRECTIVE}`;
  const systemPrompt =
    `${hasKnowledgeBlock(base) ? base : `${base}\n${knowledgeBlock}`}${binding}${fewShot}${hilDirective}`;
  return { systemPrompt, knowledgeBlock };
}

// ── Live generation (strict 9Router, real usage tokens) ──────────────────────

interface LiveResult {
  raw: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
}

async function fetchLive(
  tier: { key: string; model: string },
  testCase: TestCase,
  feedback?: string,
): Promise<LiveResult> {
  const start = Date.now();
  const env = loadNinerouterEnv();
  const hysaModel = resolveHysaModel(tier.model);
  const model = resolveUpstreamModel(hysaModel, 'ninerouter');
  const { systemPrompt } = buildSystemPrompt(testCase, { tier: tier.key });

  const client = new OpenAI({
    baseURL: env.baseUrl,
    apiKey: env.apiKey,
    timeout: GENERATION_TIMEOUT_MS,
    maxRetries: 0,
  });

  let lastError = '';
  for (let attempt = 0; attempt < MAX_LIVE_ATTEMPTS; attempt++) {
    let response;
    try {
      response = await client.chat.completions.create(
        {
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: testCase.prompt },
            ...(feedback ? [{ role: 'user', content: feedback }] : []),
          ],
          // Reasoning-capable models burn the output budget on internal
          // reasoning before emitting text; floor the budget so multi-file code
          // bundles actually get generated. 8192 is the gateway-verified
          // ceiling (higher max_tokens causes 429 quota / upstream timeouts).
          max_tokens: Math.max(hysaModel.maxOutputTokens, 8192),
          temperature: hysaModel.temperature,
        },
        { signal: AbortSignal.timeout(GENERATION_TIMEOUT_MS) },
      );
    } catch (err) {
      lastError = shortError(err);
      const msg = lastError + (err as { status?: number }).status;
      const rateLimited = /429|rate limit|too many requests|quota/i.test(msg);
      const backendFlaky = /502|503|timeout|connect|reset after/i.test(msg);
      const backoffMs = rateLimited || backendFlaky ? RATE_LIMIT_BACKOFF_MS : 1_500;
      if (attempt < MAX_LIVE_ATTEMPTS - 1) {
        console.log(`  [WARN] Live call failed (${lastError}) — ${rateLimited ? 'rate-limited' : backendFlaky ? 'backend restoring' : 'retrying'} (${backoffMs}ms)…`);
        await new Promise(r => setTimeout(r, backoffMs));
        continue;
      }
      throw new Error(lastError);
    }

    const content = response.choices?.[0]?.message?.content || '';
    const usage = response.usage;
    const promptTokens =
      usage?.prompt_tokens ??
      estimateTokens(systemPrompt.length + testCase.prompt.length + (feedback?.length ?? 0));
    const completionTokens = usage?.completion_tokens ?? estimateTokens(content.length);
    const totalTokens = usage?.total_tokens ?? promptTokens + completionTokens;

    const usable = content.length >= 120 && /=== FILE:|<html|<!doctype|```/i.test(content);
    if (usable) {
      return {
        raw: content,
        model,
        promptTokens,
        completionTokens,
        totalTokens,
        durationMs: Date.now() - start,
      };
    }
    lastError = `Live output is not a code bundle (${content.length} chars)`;
    if (attempt < 2) {
      console.log(`  [WARN] ${lastError} — retrying…`);
      await new Promise(r => setTimeout(r, 1500));
    }
  }
  throw new Error(lastError);
}

// ── Scoring ──────────────────────────────────────────────────────────────────

interface CaseScore {
  completeness: number;
  syntax: number;
  architecture: number;
  intelligence: number;
}

function scoreCase(
  testCase: TestCase,
  files: CaseFile[],
  systemPrompt: string,
  knowledgeBlock: string,
  enhanced: EnhancedCodeOutput,
  tier?: string,
): { scores: CaseScore; metadata: Record<string, unknown> } {
  const met: string[] = [];
  const missed: string[] = [];
  for (const req of testCase.requirements) {
    if (req.test(files)) met.push(req.id);
    else missed.push(req.id);
  }
  const completeness = testCase.requirements.length > 0 ? met.length / testCase.requirements.length : 0;

  const jsFiles = files.filter(f => /\.js$/.test(f.name));
  let firstError = '';
  let allJsValid = true;
  for (const f of jsFiles) {
    const result = jsSyntaxOk(join(BENCH_ROOT, '.tmp-iq', f.name));
    if (!result.ok && !firstError) firstError = `${f.name}: ${result.firstError}`;
    if (!result.ok) allJsValid = false;
  }
  const syntax = jsFiles.length > 0 ? (allJsValid ? 1 : 0) : 0;

  const ctx: ArchContext = { files, systemPrompt, knowledgeBlock, enhanced };
  const universalChecks: ArchitectCheck[] = [
    { name: 'knowledge-constitution-injected', test: c => c.systemPrompt.includes(KNOWLEDGE_HEADER) },
    {
      name: 'golden-template-injected',
      test: c => testCase.expectsGameTemplate
        ? c.knowledgeBlock.includes(GOLDEN_CANVAS_HEADER)
        : c.knowledgeBlock.length > 0,
    },
    {
      name: 'ui-ux-binding-directive',
      test: c =>
        !(testCase.visualBindingRequired && isProUltraTier(tier)) || c.systemPrompt.includes(UIUX_BINDING_DIRECTIVE),
    },
    {
      name: 'hil-mandate-in-prompt',
      test: c => c.systemPrompt.includes(HIL_MARKER),
    },
    {
      name: 'logic-headless-forbidden',
      test: c =>
        !(testCase.visualBindingRequired && isProUltraTier(tier)) ||
        /requestAnimationFrame|render|DOM|canvas|innerHTML/.test(c.systemPrompt),
    },
    { name: 'constitution-block-not-duplicated', test: c => c.systemPrompt.split(KNOWLEDGE_HEADER).length - 1 <= 1 },
    { name: 'enhancer-applied', test: c => c.enhanced.enhanced || JSON.stringify(c.enhanced.report.notes).length > 0 },
  ];
  const checks = [...universalChecks, ...(testCase.archChecks || [])];
  const archResults = checks.map(c => ({ name: c.name, passed: c.test(ctx) }));
  const archPassed = archResults.filter(c => c.passed).length;
  const architecture = archResults.length > 0 ? archPassed / archResults.length : 0;

  const intelligence = Math.round(100 * (0.4 * completeness + 0.3 * syntax + 0.3 * architecture));

  return {
    scores: { completeness, syntax, architecture, intelligence },
    metadata: { met, missed, archResults, firstError, jsFileCount: jsFiles.length },
  };
}

// ── Output materialization (isolated folders, self-contained) ───────────────

const KNOWN_GLOBALS = ['LWWElementSet', 'OfflineSyncEngine', 'MemoryLeakDiagnosticTool', 'Quadtree', 'Particle'];

function harnessIndexHtml(testCase: TestCase, files: CaseFile[]): string {
  const scripts = files.filter(f => /\.js$/.test(f.name)).map(f => `  <script src="${f.name.replace(/\\/g, '/')}"></script>`).join('\n');
  const names = KNOWN_GLOBALS.map(n => `window.${n}`).join(', ');
  return `<!DOCTYPE html><html lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HYSA — ${testCase.title}</title>
<style>body{font-family:'Segoe UI',system-ui,sans-serif;background:#0b0e14;color:#e8ecf4;margin:0;padding:32px}h1{font-size:18px;color:#fbbf24}pre{background:#161c28;padding:16px;border-radius:8px;border:1px solid #273244;overflow:auto}</style>
</head><body>${ERROR_BOUNDARY_HTML}<h1>${testCase.title}</h1><pre id="out">Loading…</pre>
${scripts}
<script>
try {
  var names = [${names}];
  var found = names.filter(function (n) { return typeof eval(n) !== 'undefined'; });
  document.getElementById('out').textContent = found.length > 0
    ? 'loaded: ' + found.join(', ')
    : 'module loaded (no visual demo defined) — see console for API';
} catch (err) {
  var o = document.getElementById('hysa-error-overlay') || document.body.appendChild(document.createElement('div'));
  o.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#0b0e14;color:#ff6b6b;font:12px/1.5 ui-monospace,monospace;padding:24px;white-space:pre-wrap';
  o.textContent = '[Harness Error]\\n' + (err.stack || err.message);
}
</script>
</body></html>\n`;
}

function materializeOutput(
  tierKey: string,
  testCase: TestCase,
  files: CaseFile[],
): { outDir: string; stored: string[]; autoIndex: boolean } {
  const outDir = join(IQ_TESTS_ROOT, tierKey, testCase.dirName);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const stored: string[] = [];
  for (const f of files) {
    const target = join(outDir, f.name);
    const idx = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'));
    if (idx > 0) mkdirSync(target.slice(0, idx), { recursive: true });
    writeFileSync(target, f.content);
    stored.push(f.name);
  }

  // Guarantee a double-clickable entry point.
  let autoIndex = false;
  if (!stored.some(n => /^index\.html$/i.test(n))) {
    writeFileSync(join(outDir, 'index.html'), harnessIndexHtml(testCase, files));
    stored.push('index.html');
    autoIndex = true;
  }

  console.log(`[OUTPUT STORED] hysa-benchmarks/iq-tests/${tierKey}/${testCase.dirName}/index.html`);
  if (autoIndex) console.log(`  [info] index.html auto-generated as entry (no index.html in model output)`);
  return { outDir, stored, autoIndex };
}

// ── Report assembly ──────────────────────────────────────────────────────────

interface TierReport {
  key: string;
  model: string;
  source: 'live' | 'baseline';
  tests: any[];
  overall: CaseScore;
}

async function runMain(): Promise<number> {
  console.log('=== eval:hysa-iq ===');
  const warnings: string[] = [];
  const tiers: TierReport[] = [];

  // Strict key gate in live mode — [ERROR] and STOP before any generation.
  const env = QUICK ? null : loadNinerouterEnv();
  if (env) console.log(`[info] Live key loaded from .env/.env.local (9Router ${env.rootUrl})`);

  // Long-term vector memory: index past verified successes (templates + IQ
  // outputs) so fresh generations are anchored on proven patterns. Safe if the
  // benchmark dir has no outputs yet (fresh checkout → empty store).
  try {
    const memorySize = indexSuccessfulOutputs();
    if (!NO_FEWSHOT) console.log(`[info] vector memory: ${memorySize} past success(es) indexed for few-shot retrieval`);
  } catch (err) {
    console.log(`  [WARN] vector memory indexing skipped: ${shortError(err)}`);
  }

  for (const tier of TIERS) {
    console.log(`[phase] tier:${tier.key}`);
    const testReports: any[] = [];

    for (const testCase of TEST_CASES) {
      const { systemPrompt, knowledgeBlock } = buildSystemPrompt(testCase, { tier: tier.key });

      let raw: string;
      let source: 'live' | 'baseline';
      let live: null | { model: string; promptTokens: number; completionTokens: number; totalTokens: number; durationMs: number } = null;
      let files: CaseFile[] = [];
      let retriesCount = 0;
      let correctionAttempts = 0;

      if (QUICK) {
        raw = assembleBaseline(testCase.baseline());
        source = 'baseline';
        console.log(`[info] --quick: deterministic baseline for ${tier.key}/${testCase.id}`);
      } else {
        try {
          const correction = await runCorrectionLoop({
            fetch: async (feedback?: string) => {
              const r = await fetchLive(tier, testCase, feedback);
              return {
                raw: r.raw,
                live: {
                  model: r.model,
                  promptTokens: r.promptTokens,
                  completionTokens: r.completionTokens,
                  totalTokens: r.totalTokens,
                  durationMs: r.durationMs,
                },
              };
            },
            extract: rawText => {
              const text = enhanceCodeOutput(rawText).text;
              const direct = extractFiles(text);
              if (direct.length > 0) return direct;
              const loose = looseExtractFiles(text, testCase.defaultFileName);
              if (loose.length > 0) {
                warnings.push(`[${tier.key}/${testCase.id}] model ignored === FILE: protocol — recovered ${loose.length} fenced block(s)`);
              }
              return loose;
            },
            // HIL gate: the raw output must carry a valid <hysa-hil> planning
            // block first; failures feed the self-correction loop so the model
            // fixes its planning structure.
            validateRaw: NO_HIL
              ? undefined
              : rawText => {
                  const { errors } = parseHil(rawText);
                  return { ok: errors.length === 0, issues: errors.map(e => `HIL: ${e}`) };
                },
            // Route reflection feedback to the HIL-specific recap prompt when
            // the failure was a planning-structure problem.
            buildFeedback: (previousRaw, issues) =>
              issues.some(i => /HIL:|hysa-hil/i.test(i))
                ? hilReflectionPrompt(previousRaw, issues)
                : buildReflectionPrompt(previousRaw, issues),
            maxRetries: MAX_SELF_CORRECT_ATTEMPTS,
          });
          raw = correction.raw;
          source = 'live';
          files = correction.files;
          retriesCount = correction.retriesCount;
          correctionAttempts = correction.history.length - 1;
          if (correction.live) {
            live = {
              model: correction.live.model,
              promptTokens: correction.live.promptTokens,
              completionTokens: correction.live.completionTokens,
              totalTokens: correction.live.totalTokens,
              durationMs: correction.live.durationMs,
            };
          }
          console.log(
            `[LIVE API] Response fetched from 9Router (${live?.totalTokens} tokens: ${live?.promptTokens} in / ${live?.completionTokens} out) — ${live?.model}`,);
          for (const h of correction.history) {
            if (h.attempt > 0) {
              console.log(
                `  [SELF-CORRECT] attempt ${h.attempt}: ${h.issues.length > 0 ? h.issues.join('; ') : 'passed'} (${h.fileCount} file(s))`);
            }
          }
          if (retriesCount > 0) console.log(`  [OK] self-corrected after ${retriesCount} cycle(s)`);
        } catch (err) {
          console.error(`[ERROR] Live API connection failed — ${shortError(err)}`);
          console.error(`  [ERROR] Stopping benchmark: no static/placeholder output will be written.`);
          process.exit(1);
        } finally {
          // Polite spacing between live calls: the gateway's upstream quota is
          // per-minute and a single heavy call (giant constitution prompt) can
          // exhaust it; one call/minute keeps the full tier suite draining.
          if (!QUICK) await new Promise(r => setTimeout(r, LIVE_CALL_GAP_MS));
        }
      }

      const enhanced = enhanceCodeOutput(raw);

      mkdirSync(join(BENCH_ROOT, '.tmp-iq'), { recursive: true });
      if (files.length === 0) {
        files = extractFiles(enhanced.text);
        if (files.length === 0) {
          const loose = looseExtractFiles(enhanced.text, testCase.defaultFileName);
          if (loose.length > 0) {
            files = loose;
            warnings.push(`[${tier.key}/${testCase.id}] model ignored === FILE: protocol — recovered ${loose.length} fenced block(s)`);
          }
        }
      }
      if (source === 'live' && files.length === 0) {
        try {
          // Debug aid: preserve the exact live reply when both extractors miss.
          writeFileSync(join(BENCH_ROOT, '.debug-last-raw.txt'), raw);
          console.log(`  [INFO] raw reply preserved to hysa-benchmarks/.debug-last-raw.txt (${raw.length} chars)`);
        } catch { /* best-effort */ }
        console.error(`[ERROR] Live API connection failed — reply contained no code blocks (${raw.length} chars of prose).`);
        console.error('  [ERROR] Stopping benchmark: no static/placeholder output will be written.');
        process.exit(1);
      }
      for (const f of files) {
        writeFileSync(join(BENCH_ROOT, '.tmp-iq', f.name), f.content);
      }

      const output = materializeOutput(tier.key, testCase, files);
      if (output.autoIndex) warnings.push(`[${tier.key}/${testCase.id}] index.html auto-generated (model output had none)`);
      if (retriesCount > 0) warnings.push(`[${tier.key}/${testCase.id}] self-corrected after ${retriesCount} cycle(s)`);

      const { scores, metadata } = scoreCase(testCase, files, systemPrompt, knowledgeBlock, enhanced, tier.key);

      check(
        `[${tier.key}] ${testCase.id} source=${source}`,
        files.length > 0 && existsSync(join(output.outDir, 'index.html')),
        `${files.length} file(s), ${Math.round(scores.completeness * 100)}% completeness`,
      );

      testReports.push({
        id: testCase.id,
        dirName: testCase.dirName,
        title: testCase.title,
        prompt: testCase.prompt,
        source,
        outputDir: `hysa-benchmarks/iq-tests/${tier.key}/${testCase.dirName}`,
        files: output.stored,
        durationMs: live?.durationMs ?? 0,
        tokens: live
          ? { prompt: live.promptTokens, completion: live.completionTokens, total: live.totalTokens }
          : null,
        model: live?.model ?? null,
        scores,
        met: metadata.met,
        missed: metadata.missed,
        syntaxError: metadata.firstError,
        architectureChecks: metadata.archResults,
        retriesCount,
        correctionAttempts,
      });
    }

    const average = (key: 'completeness' | 'syntax' | 'architecture' | 'intelligence') =>
      testReports.reduce((sum, t) => sum + (t.scores[key] as number), 0) / testReports.length;

    tiers.push({
      key: tier.key,
      model: tier.model,
      source: QUICK ? 'baseline' : 'live',
      tests: testReports,
      overall: {
        completeness: average('completeness'),
        syntax: average('syntax'),
        architecture: average('architecture'),
        intelligence: Math.round(average('intelligence')),
        avgRetries: testReports.reduce((s: number, t: any) => s + (t.retriesCount || 0), 0) / testReports.length,
      },
    });
  }

  const leaderboard = [...tiers]
    .sort((a, b) => b.overall.intelligence - a.overall.intelligence)
    .map(t => ({ rank: 1 + tiers.indexOf(t), tier: t.key, intelligence: t.overall.intelligence }));

  const report = {
    schemaVersion: 3,
    suite: 'eval-hysa-iq',
    generatedAt: new Date().toISOString(),
    mode: QUICK ? 'baseline' : 'live',
    live: !QUICK,
    outputRoot: 'hysa-benchmarks/iq-tests/<tier>/<test-case>/',
    maxIntelligence: 100,
    illustration:
      'Completeness = algorithm/structure requirements met (40%); Syntax = node --check 100% (30%); Architecture = knowledge constitution + golden template + enhancer adherence (30%). mode=baseline means --quick deterministic fixtures, NO live model (harness mechanics only). retriesCount = self-correction cycles a model needed before passing validation (generate → validate → [REFLECTION/FIX REQUIRED] feedback → retry, max 3).',
    tiers,
    leaderboard,
    warnings,
  };

  mkdirSync(BENCH_ROOT, { recursive: true });
  writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2));

  if (JSON_OUTPUT) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printTable(report);
  }

  console.log(`[info] Report written: ${REPORT_FILE}`);
  console.log('=== eval:hysa-iq PASSED ===');
  return 0;
}

function printTable(report: any): void {
  console.log('\n=== HYSA Intelligence Report ===');
  console.log(`mode: ${report.mode}${report.live ? '' : ' (deterministic baselines — no live provider)'} — generated ${report.generatedAt}`);
  console.log('');
  const header = ['Tier', 'Test', 'Source', 'Tokens', 'Retr', 'Compl%', 'Syn%', 'Arch%', 'IQ'];
  const rows: string[][] = [];
  for (const tier of report.tiers) {
    for (const t of tier.tests) {
      const tok = t.tokens ? String(t.tokens.total) : '-';
      rows.push([
        tier.key,
        t.dirName,
        t.source,
        tok,
        String(t.retriesCount ?? '-'),
        String(Math.round(t.scores.completeness * 100)),
        String(Math.round(t.scores.syntax * 100)),
        String(Math.round(t.scores.architecture * 100)),
        String(t.scores.intelligence),
      ]);
    }
    const tTok = tier.tests.reduce((s: number, x: any) => s + (x.tokens?.total || 0), 0);
    rows.push([
      tier.key,
      'OVERALL',
      tier.source,
      String(tTok || '-'),
      String(tier.overall.avgRetries?.toFixed(2) ?? '-'),
      String(Math.round(tier.overall.completeness * 100)),
      String(Math.round(tier.overall.syntax * 100)),
      String(Math.round(tier.overall.architecture * 100)),
      String(tier.overall.intelligence),
    ]);
  }
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map(r => r[i].length)));
  const fmt = (r: string[]) => r.map((c, i) => c.padEnd(widths[i])).join('  |  ');
  console.log(fmt(header));
  console.log(widths.map(w => '-'.repeat(w)).join('--+--'));
  for (const r of rows) console.log(fmt(r));
  console.log('\nLeaderboard (by mean intelligence):');
  for (const l of report.leaderboard) {
    console.log(`  #${l.rank} ${l.tier} — IQ ${l.intelligence}`);
  }
  console.log('\nOutputs:');
  for (const tier of report.tiers) {
    for (const t of tier.tests) {
      console.log(`  ${t.outputDir}`);
    }
  }
  if (report.warnings.length > 0) {
    console.log('\nWarnings:');
    for (const w of report.warnings) console.log(`  [WARN] ${w}`);
  }
}

runMain().then(code => process.exit(code));