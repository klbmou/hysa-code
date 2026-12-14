/**
 * HYSA Code Enhancer — deterministic post-processing layer.
 *
 * Intercepts agent/model-generated web/game/app code (markdown fenced HTML,
 * CSS, and JS blocks) before the final payload is handed to the user or
 * materialized to file, and upgrades it to modern visual + interaction
 * standards without any additional AI calls.
 *
 * Enhancement is fully deterministic and idempotent:
 *  - Pass 1 (Structure): complete document shell, viewport/charset meta,
 *    Google-hosted font injection, and a modern design-token CSS layer.
 *  - Pass 2 (Richness): for canvas/game projects, injects particle
 *    explosions, screen shake, Web Audio feedback, and Start / Game Over
 *    overlay state machines whenever the generated code lacks them.
 *
 * Injected markup/styles use a `hy-` / `HYSA_FX` namespace and are guarded at
 * runtime so repeated runs never duplicate features.
 */

export type EnhancementTheme = 'dark' | 'cyberpunk' | 'glassmorphism';
export type EnhancementPass = 'structure' | 'richness';

export interface EnhancementReport {
  passes: EnhancementPass[];
  theme: EnhancementTheme;
  gameDetected: boolean;
  matchedBlocks: { language: string; before: number; after: number }[];
  injectedFonts: string[];
  injectedDesignTokens: boolean;
  injectedCanvasResponsive: boolean;
  injectedParticles: boolean;
  injectedScreenShake: boolean;
  injectedAudio: boolean;
  injectedOverlays: boolean;
  structureNotes: string[];
  notes: string[];
}

export interface EnhanceOptions {
  theme?: EnhancementTheme | 'auto';
}

export interface EnhancedCodeOutput {
  text: string;
  enhanced: boolean;
  report: EnhancementReport;
}

interface ThemeDefinition {
  fonts: string[];
  tokens: string;
  extra: string;
}

const MARKER_THEME = '@hysa-enhancer';
const MARKER_FX = '@hysa-enhancer fx-kit';

export const THEMES: Record<EnhancementTheme, ThemeDefinition> = {
  dark: {
    fonts: ['Inter'],
    tokens: `
  --hy-bg: #0b0e14;
  --hy-bg-alt: #0f131c;
  --hy-surface: #161c28;
  --hy-surface-2: #1d2433;
  --hy-border: #273244;
  --hy-text: #e8ecf4;
  --hy-muted: #96a3b8;
  --hy-accent: #4f8cff;
  --hy-accent-2: #7c5cff;
  --hy-radius: 12px;
  --hy-glow: 0 0 18px rgba(79, 140, 255, 0.35);`,
    extra: '',
  },
  cyberpunk: {
    fonts: ['Inter', 'Press Start 2P'],
    tokens: `
  --hy-bg: #05060a;
  --hy-bg-alt: #0a0c13;
  --hy-surface: #0d1020;
  --hy-surface-2: #13172b;
  --hy-border: #23304d;
  --hy-text: #d9ffe6;
  --hy-muted: #7fd6a6;
  --hy-accent: #00ff9f;
  --hy-accent-2: #ff2bd6;
  --hy-radius: 10px;
  --hy-glow: 0 0 22px rgba(0, 255, 159, 0.45);
  --hy-glow-2: 0 0 26px rgba(255, 43, 214, 0.4);`,
    extra: '',
  },
  glassmorphism: {
    fonts: ['Inter'],
    tokens: `
  --hy-bg: radial-gradient(1200px 800px at 20% 10%, #1b2340 0%, #0a0d18 60%, #04060c 100%);
  --hy-surface: rgba(255, 255, 255, 0.08);
  --hy-surface-2: rgba(255, 255, 255, 0.05);
  --hy-border: rgba(255, 255, 255, 0.16);
  --hy-text: #f2f5ff;
  --hy-muted: #a9b6d9;
  --hy-accent: #7aa2ff;
  --hy-accent-2: #c8a4ff;
  --hy-radius: 16px;
  --hy-glow: 0 8px 32px rgba(122, 162, 255, 0.28);
  --hy-glow-2: 0 8px 40px rgba(200, 164, 255, 0.22);`,
    extra: '',
  },
};

const RESET_AND_LAYOUT_CSS = `
*,
*::before,
*::after {
  box-sizing: border-box;
}
html,
body {
  margin: 0;
  padding: 0;
  min-height: 100%;
}
body {
  background: var(--hy-bg);
  color: var(--hy-text);
  font-family: var(--hy-font-ui);
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
canvas {
  max-width: 100%;
  height: auto;
  display: block;
}
.hy-canvas-wrap {
  position: relative;
  width: min(100%, 1100px);
  margin: 0 auto;
  padding: 14px;
  display: flex;
  justify-content: center;
}
#hy-fx-canvas {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
  z-index: 9990;
}
.hy-hud {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 20px;
  font-family: var(--hy-font-game);
  font-size: 12px;
  letter-spacing: 1px;
  color: var(--hy-text);
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.55), transparent);
  z-index: 9991;
  pointer-events: none;
}
.hy-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  text-align: center;
  background: rgba(3, 5, 10, 0.72);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
}
.hy-overlay.hy-hidden {
  display: none;
}
.hy-title {
  font-family: var(--hy-font-game);
  font-size: clamp(22px, 6vw, 46px);
  letter-spacing: 3px;
  color: var(--hy-accent);
  text-shadow: var(--hy-glow);
  animation: hy-flicker 1.6s infinite;
}
.hy-sub {
  color: var(--hy-muted);
  font-size: 15px;
}
.hy-btn {
  cursor: pointer;
  border: 1px solid var(--hy-border);
  background: var(--hy-surface);
  color: var(--hy-text);
  padding: 12px 26px;
  border-radius: 999px;
  font-family: var(--hy-font-ui);
  font-weight: 700;
  font-size: 15px;
  letter-spacing: 1px;
  transition: transform 0.12s ease, box-shadow 0.12s ease, background 0.12s ease;
}
.hy-btn:hover {
  transform: translateY(-2px);
  box-shadow: var(--hy-glow);
  background: var(--hy-surface-2);
}
@keyframes hy-flicker {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.82;
  }
}
@media (prefers-reduced-motion: reduce) {
  * {
    animation: none !important;
    transition: none !important;
  }
}`;

const OVERLAY_HTML = `
<div id="hy-hud" class="hy-hud">
  <span id="hy-score">SCORE 000000</span>
  <span id="hy-level">LEVEL 1</span>
</div>
<div id="hy-start-overlay" class="hy-overlay">
  <div class="hy-title">GAME START</div>
  <p class="hy-sub">Ready Player One</p>
  <button class="hy-btn" id="hy-start-btn">&#9654; START</button>
</div>
<div id="hy-gameover-overlay" class="hy-overlay hy-hidden">
  <div class="hy-title">GAME OVER</div>
  <p class="hy-sub">Final Score: <span id="hy-final-score">0</span></p>
  <button class="hy-btn" id="hy-restart-btn">&#8635; RESTART</button>
</div>
<canvas id="hy-fx-canvas"></canvas>`;

const FX_JS = `/* ${MARKER_FX} */
(function () {
  if (typeof window === 'undefined' || window.HYSA_FX) {
    return;
  }
  var FX = (window.HYSA_FX = {});
  function $(id) {
    return document.getElementById(id);
  }

  var fxCanvas = null;
  var c2d = null;
  function initFxCanvas() {
    fxCanvas = $('hy-fx-canvas');
    if (!fxCanvas) {
      return;
    }
    c2d = fxCanvas.getContext('2d');
    fxCanvas.width = window.innerWidth;
    fxCanvas.height = window.innerHeight;
  }
  function resizeFx() {
    if (!fxCanvas) {
      return;
    }
    fxCanvas.width = window.innerWidth;
    fxCanvas.height = window.innerHeight;
  }
  if (window.addEventListener) {
    window.addEventListener('resize', resizeFx);
  }

  var particles = [];
  function spawnBurst(x, y, opts) {
    opts = opts || {};
    var count = opts.count || (opts.big ? 42 : 18);
    var colors = opts.colors || ['#00ff9f', '#ff2bd6', '#4f8cff', '#ffd166', '#ffffff'];
    var i, a, s;
    for (i = 0; i < count; i++) {
      a = Math.random() * Math.PI * 2;
      s = 1 + Math.random() * (opts.big ? 5.5 : 3.5);
      particles.push({
        x: x,
        y: y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: 1,
        decay: 0.015 + Math.random() * 0.035,
        size: (opts.big ? 2 : 1) + Math.random() * 2.5,
        color: colors[(Math.random() * colors.length) | 0],
      });
    }
    if (particles.length > 450) {
      particles.splice(0, particles.length - 450);
    }
  }
  function renderFx() {
    if (!c2d || !fxCanvas) {
      return;
    }
    c2d.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
    var i, p;
    for (i = particles.length - 1; i >= 0; i--) {
      p = particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.06;
      p.life -= p.decay;
      if (p.life <= 0) {
        particles.splice(i, 1);
        continue;
      }
      c2d.globalAlpha = Math.max(p.life, 0);
      c2d.fillStyle = p.color;
      c2d.beginPath();
      c2d.arc(p.x, p.y, Math.max(p.size * p.life, 0.4), 0, Math.PI * 2);
      c2d.fill();
    }
    c2d.globalAlpha = 1;
    if (window.requestAnimationFrame) {
      requestAnimationFrame(renderFx);
    }
  }

  FX.particles = spawnBurst;
  FX.explosion = function (x, y, colors) {
    spawnBurst(x, y, { count: 26, big: true, colors: colors });
  };

  var shakeAmount = 0;
  var shaking = false;
  function shakeTick() {
    if (shakeAmount <= 0) {
      shaking = false;
      return;
    }
    var target = document.querySelector('#gameCanvas, canvas, .hy-canvas-wrap, body');
    var dx = (Math.random() - 0.5) * shakeAmount;
    var dy = (Math.random() - 0.5) * shakeAmount;
    if (target) {
      target.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    }
    shakeAmount *= 0.85;
    if (shakeAmount < 0.4) {
      shakeAmount = 0;
      if (target) {
        target.style.transform = '';
      }
    }
    if (window.requestAnimationFrame) {
      requestAnimationFrame(shakeTick);
    }
  }
  FX.shake = function (amount) {
    shakeAmount = Math.max(shakeAmount, amount == null ? 8 : amount);
    if (!shaking) {
      shaking = true;
      shakeTick();
    }
  };

  var AC = typeof window.AudioContext !== 'undefined'
    ? new window.AudioContext()
    : typeof window.webkitAudioContext !== 'undefined'
      ? new window.webkitAudioContext()
      : null;
  function tone(freq, dur, type, vol, slideTo) {
    if (!AC) {
      return;
    }
    try {
      if (AC.state === 'suspended') {
        AC.resume();
      }
      var o = AC.createOscillator();
      var g = AC.createGain();
      o.type = type || 'square';
      var t0 = AC.currentTime;
      o.frequency.setValueAtTime(freq, t0);
      if (slideTo) {
        o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
      }
      g.gain.setValueAtTime(vol == null ? 0.07 : vol, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g);
      g.connect(AC.destination);
      o.start(t0);
      o.stop(t0 + dur + 0.02);
    } catch (err) {
      /* audio is best-effort */
    }
  }
  FX.shoot = function () {
    tone(230, 0.12, 'sawtooth', 0.05, 120);
  };
  FX.explosionSound = function () {
    tone(120, 0.3, 'square', 0.08, 30);
    tone(85, 0.45, 'sawtooth', 0.06, 18);
  };
  FX.click = function () {
    tone(760, 0.06, 'square', 0.04, 620);
  };

  function wireEnv() {
    var wrap = document.querySelector('.hy-canvas-wrap');
    var canvas = document.querySelector('canvas');
    if (canvas && wrap && !wrap.contains(canvas)) {
      wrap.appendChild(canvas);
    }
    if (canvas && !wrap) {
      var w = document.createElement('div');
      w.className = 'hy-canvas-wrap';
      canvas.parentNode.insertBefore(w, canvas);
      w.appendChild(canvas);
    }
    var startBtn = $('hy-start-btn');
    var restartBtn = $('hy-restart-btn');
    function begin() {
      var s = $('hy-start-overlay');
      if (s) {
        s.classList.add('hy-hidden');
      }
      var g = $('hy-gameover-overlay');
      if (g) {
        g.classList.add('hy-hidden');
      }
      if (FX.click) {
        FX.click();
      }
      if (FX.shoot) {
        FX.shoot();
      }
    }
    if (startBtn) {
      startBtn.addEventListener('click', begin);
    }
    if (restartBtn) {
      restartBtn.addEventListener('click', begin);
    }
    window.addEventListener('keydown', function () {
      var s = $('hy-start-overlay');
      if (s && !s.classList.contains('hy-hidden')) {
        begin();
      }
    });
    window.addEventListener('touchstart', function () {
      var s = $('hy-start-overlay');
      if (s && !s.classList.contains('hy-hidden')) {
        begin();
      }
    });
  }

  FX.layout = {
    showStart: function () {
      var g = $('hy-gameover-overlay');
      if (g) {
        g.classList.add('hy-hidden');
      }
      var s = $('hy-start-overlay');
      if (s) {
        s.classList.remove('hy-hidden');
      }
    },
    showGameOver: function (score) {
      var s = $('hy-start-overlay');
      if (s) {
        s.classList.add('hy-hidden');
      }
      var fin = $('hy-final-score');
      if (fin && typeof score === 'number') {
        fin.textContent = String(score);
      }
      var g = $('hy-gameover-overlay');
      if (g) {
        g.classList.remove('hy-hidden');
      }
    },
    hide: function () {
      var s = $('hy-start-overlay');
      if (s) {
        s.classList.add('hy-hidden');
      }
      var g = $('hy-gameover-overlay');
      if (g) {
        g.classList.add('hy-hidden');
      }
    },
    setScore: function (n) {
      var el = $('hy-score');
      if (el) {
        el.textContent = 'SCORE ' + String(n).padStart(6, '0');
      }
    },
    setLevel: function (n) {
      var el = $('hy-level');
      if (el) {
        el.textContent = 'LEVEL ' + String(n);
      }
    },
  };

  FX.sync = function (target, everyMs) {
    var t = target || window.game || window.player;
    if (!t) {
      return;
    }
    setInterval(function () {
      if (typeof t.score === 'number') {
        FX.layout.setScore(t.score);
      }
      if (typeof t.level === 'number') {
        FX.layout.setLevel(t.level);
      }
      if (t.over || t.gameOver || t.state === 'gameover') {
        FX.layout.showGameOver(t.score);
      }
    }, everyMs || 250);
  };
  FX.start = function () {
    if (window.requestAnimationFrame) {
      initFxCanvas();
      requestAnimationFrame(renderFx);
    }
    wireEnv();
    FX.layout.showStart();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      FX.start();
    });
  } else {
    FX.start();
  }
})();`;

function cssForTheme(theme: EnhancementTheme): string {
  const def = THEMES[theme];
  return `${MARKER_THEME}
:root {
${def.tokens}
  --hy-font-ui: 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif;
  --hy-font-game: 'Press Start 2P', 'Courier New', monospace;
}
${RESET_AND_LAYOUT_CSS}
${def.extra}`;
}

function buildFontLinks(game: boolean): string {
  const families = game ? 'Inter:wght@400;600;700&family=Press+Start+2P' : 'Inter:wght@400;600;700';
  return [
    '<link rel="preconnect" href="https://fonts.googleapis.com">',
    '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
    `<link href="https://fonts.googleapis.com/css2?${families}&display=swap" rel="stylesheet">`,
  ].join('\n');
}

/** Weak but robust signal that the generated code is a canvas/game app. */
export function detectGame(text: string): boolean {
  const codeSignal =
    /(<canvas\b|getContext\(\s*['"]2d|requestAnimationFrame\b)/i.test(text);
  const gameSignal =
    /\b(?:game|invader|enemy|player|score|level|boss|space\s*invaders|projectile|shoot)\b/i.test(text);
  return codeSignal && gameSignal;
}

export const FENCED_LANGUAGES: Record<string, 'html' | 'css' | 'js'> = {
  html: 'html',
  css: 'css',
  js: 'js',
  javascript: 'js',
};

type Part =
  | { type: 'text'; content: string }
  | { type: 'code'; lang: string; open: string; close: string; content: string };

function isOpenFence(line: string): boolean {
  return /^\s*```/.test(line);
}

function isCloseFence(line: string): boolean {
  return /^\s*```+$/.test(line.trimStart());
}

/** Splits markdown text into verbatim text segments and fenced code blocks. */
function splitFenced(text: string): Part[] {
  const parts: Part[] = [];
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isOpenFence(line)) {
      const lang = (line.match(/^```+([^\s`]*)/) || [])[1] || '';
      const open = line;
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !isCloseFence(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      let close = '';
      if (i < lines.length) {
        close = lines[i];
        i += 1;
      }
      parts.push({ type: 'code', lang, open, close, content: body.join('\n') });
      continue;
    }
    const textBuf: string[] = [line];
    i += 1;
    while (i < lines.length && !isOpenFence(lines[i])) {
      textBuf.push(lines[i]);
      i += 1;
    }
    parts.push({ type: 'text', content: textBuf.join('\n') });
  }
  return parts;
}

function hasMeta(doc: string, name: RegExp): boolean {
  return name.test(doc);
}

function enhanceHtml(
  html: string,
  opts: { gameDetected: boolean; theme: EnhancementTheme },
  report: EnhancementReport,
  notes: string[],
): string {
  // Idempotency: a previously enhanced document is skipped wholesale.
  if (html.includes(`id="hysa-enhancer-theme"`)) {
    notes.push('HTML already enhanced (idempotency guard)');
    return html;
  }

  const headAssets =
    `<meta charset="UTF-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `${buildFontLinks(opts.gameDetected)}\n` +
    `<style id="hysa-enhancer-theme">\n${cssForTheme(opts.theme)}\n</style>`;
  const headMeta =
    (!hasMeta(html, /<meta[^>]+charset/i) ? '<meta charset="UTF-8">\n' : '') +
    (!hasMeta(html, /name=["']viewport/i) ? '<meta name="viewport" content="width=device-width, initial-scale=1">\n' : '');

  let out = html;
  if (/<html[^>]*>/i.test(out)) {
    if (/<head[^>]*>/i.test(out)) {
      const headMatch = out.match(/<head[^>]*>/i)!;
      const idx = (headMatch.index ?? 0) + headMatch[0].length;
      out =
        out.slice(0, idx) +
        '\n' +
        headMeta +
        buildFontLinks(opts.gameDetected) +
        '\n' +
        `<style id="hysa-enhancer-theme">\n${cssForTheme(opts.theme)}\n</style>` +
        out.slice(idx);
      report.injectedFonts.push(...(opts.gameDetected ? ['Inter', 'Press Start 2P'] : ['Inter']));
      report.injectedDesignTokens = true;
    } else {
      const htmlTag = out.match(/<html[^>]*>/i)![0];
      const idx = out.indexOf(htmlTag) + htmlTag.length;
      out = out.slice(0, idx) + '\n<head>\n' + headAssets + '\n</head>' + out.slice(idx);
      report.injectedFonts.push(...(opts.gameDetected ? ['Inter', 'Press Start 2P'] : ['Inter']));
      report.injectedDesignTokens = true;
    }
  } else {
    // Bare fragment → wrap into a full document shell.
    out = `<!DOCTYPE html>\n<html lang="en">\n<head>\n${headAssets}\n</head>\n<body>\n${out}\n</body>\n</html>`;
    report.injectedFonts.push(...(opts.gameDetected ? ['Inter', 'Press Start 2P'] : ['Inter']));
    report.injectedDesignTokens = true;
    notes.push('Bare HTML fragment wrapped into a full document shell');
  }
  report.injectedCanvasResponsive = true;
  notes.push('Responsive canvas wrapper CSS injected');

  if (opts.gameDetected) {
    const richness = richnessSignals(out);
    if (!richness.overlays) {
      out = injectGameShell(out, opts.theme);
      report.injectedParticles = true;
      report.injectedScreenShake = true;
      report.injectedAudio = true;
      report.injectedOverlays = true;
      notes.push('Start menu / game-over overlay + HUD injected');
      notes.push('Particle + screen-shake + Web Audio FX kit injected');
    } else {
      notes.push('UI overlays already present — no overlay injection');
    }
  }
  return out;
}

/** Appends the overlay shell (HUD, start/game-over screens, FX canvas + kit). */
function injectGameShell(doc: string, theme: EnhancementTheme): string {
  const bodyClose = doc.match(/<\/body>/i);
  if (bodyClose) {
    const idx = (bodyClose.index ?? 0) + bodyClose[0].length;
    return doc.slice(0, idx) + OVERLAY_HTML + '\n<script>\n' + FX_JS + '\n</script>' + doc.slice(idx);
  }
  const htmlClose = doc.match(/<\/html>/i);
  if (htmlClose) {
    const idx = (htmlClose.index ?? 0) + htmlClose[0].length;
    return doc.slice(0, idx) + OVERLAY_HTML + '\n<script>\n' + FX_JS + '\n</script>' + doc.slice(idx);
  }
  return doc + OVERLAY_HTML + '\n<script>\n' + FX_JS + '\n</script>';
}

function enhanceCss(css: string, theme: EnhancementTheme): string {
  if (css.includes(MARKER_THEME)) return css;
  return `/* ${MARKER_THEME} */\n${cssForTheme(theme)}\n${css}`;
}

function enhanceJs(js: string, gameDetected: boolean): string {
  if (!gameDetected || js.includes(MARKER_FX)) return js;
  return `${js}\n\n${FX_JS}`;
}

function richnessSignals(combined: string): {
  particles: boolean;
  audio: boolean;
  shake: boolean;
  overlays: boolean;
} {
  return {
    particles: /\bparticles?\b|spawnBurst|HYSA_FX|\.burst|createParticles/i.test(combined),
    audio: /AudioContext|createOscillator|oscillator|playSound|Web Audio/i.test(combined),
    shake: /\bscreen.?shake\b|\bshake\b|indicator/i.test(combined),
    overlays: /(?:hy-start-overlay|hy-gameover-overlay|id="hy-|game\s*over|gameOver|gamerover)/i.test(combined),
  };
}

function resolveTheme(requested: EnhancementTheme | 'auto' | undefined, gameDetected: boolean): EnhancementTheme {
  if (requested && requested !== 'auto') return requested;
  return gameDetected ? 'cyberpunk' : 'dark';
}

function emptyReport(theme: EnhancementTheme, gameDetected: boolean): EnhancementReport {
  return {
    passes: ['structure', 'richness'],
    theme,
    gameDetected,
    matchedBlocks: [],
    injectedFonts: [],
    injectedDesignTokens: false,
    injectedCanvasResponsive: false,
    injectedParticles: false,
    injectedScreenShake: false,
    injectedAudio: false,
    injectedOverlays: false,
    structureNotes: [],
    notes: [],
  };
}

/**
 * Deterministically intercepts and upgrades web/game code inside a model
 * response. Non-code prose and unrecognized fenced languages are preserved
 * verbatim. Safe to call on arbitrary chat output — no-ops when no HTML/CSS/JS
 * blocks are found.
 */
export function enhanceCodeOutput(input: string, options?: EnhanceOptions): EnhancedCodeOutput {
  const gameDetected = detectGame(input);
  const theme = resolveTheme(options?.theme, gameDetected);
  const report = emptyReport(theme, gameDetected);

  const parts = splitFenced(input);
  let enhanced = false;
  let sawCss = false;
  let sawJs = false;

  const out = parts.map(part => {
    if (part.type !== 'code') return part.content;
    const kind = FENCED_LANGUAGES[part.lang.trim().toLowerCase()];
    if (!kind) return `${part.open}\n${part.content}\n${part.close}`.replace(/\n+$/, '\n');

    const before = part.content.length;
    let transformed = part.content;
    if (kind === 'html') {
      transformed = enhanceHtml(part.content, { gameDetected, theme }, report, report.notes);
    } else if (kind === 'css') {
      sawCss = true;
      transformed = enhanceCss(part.content, theme);
      if (transformed !== part.content) {
        report.injectedDesignTokens = true;
        report.injectedCanvasResponsive = true;
      }
    } else if (kind === 'js') {
      sawJs = true;
      transformed = enhanceJs(part.content, gameDetected);
      if (transformed !== part.content && gameDetected) {
        const is = richnessSignals(part.content);
        if (!is.particles) { report.injectedParticles = true; report.notes.push('JS: particle system injected'); }
        if (!is.audio) { report.injectedAudio = true; report.notes.push('JS: Web Audio feedback injected'); }
        if (!is.shake) { report.injectedScreenShake = true; report.notes.push('JS: screen shake injected'); }
      }
    }

    if (transformed !== part.content) {
      enhanced = true;
      report.matchedBlocks.push({ language: part.lang, before, after: transformed.length });
    }
    return `${part.open}\n${transformed}\n${part.close}`;
  }).join('\n');

  if (!sawCss) report.structureNotes.push('No standalone CSS block found');
  if (!sawJs) report.structureNotes.push('No standalone JS block found');
  if (!report.injectedCanvasResponsive && sawCss) {
    // standalone CSS enhanced, responsive wrapper rules are part of the CSS layer
    report.injectedCanvasResponsive = true;
  }

  return {
    text: out,
    enhanced,
    report,
  };
}