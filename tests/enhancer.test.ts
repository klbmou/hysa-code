import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { enhanceCodeOutput, detectGame } from '../src/ai/enhancer.js';

const SAMPLE_GAME_HTML = `<html>
<head>
<style>
body { font-family: monospace; background: black; }
#c { border: 1px solid #fff; }
</style>
</head>
<body>
<canvas id="c" width="600" height="400"></canvas>
<script>
const c = document.getElementById('c');
const ctx = c.getContext('2d');
let score = 0;
function loop() {
  ctx.clearRect(0, 0, 600, 400);
  ctx.fillStyle = '#0f0';
  ctx.fillRect(Math.random() * 100, 0, 10, 10);
  requestAnimationFrame(loop);
}
loop();
</script>
</body>
</html>`;

describe('enhancer: detection', () => {
  it('detects canvas/game code', () => {
    assert.equal(detectGame(SAMPLE_GAME_HTML), true);
  });

  it('does not flag plain prose', () => {
    assert.equal(detectGame('What is the capital of France?'), false);
  });
});

describe('enhancer: pass 1 structure / styling', () => {
  it('injects modern fonts and design tokens into HTML', () => {
    const out = enhanceCodeOutput('```html\n' + SAMPLE_GAME_HTML + '\n```');
    assert.equal(out.enhanced, true);
    assert.ok(out.text.includes('fonts.googleapis.com'), 'Google Fonts link injected');
    assert.ok(out.text.includes('Press+Start+2P'), 'retro game font requested');
    assert.ok(out.text.includes('--hy-accent'), 'design tokens present');
    assert.ok(out.text.includes('id="hysa-enhancer-theme"'), 'theme style block tagged');
    assert.ok(out.text.includes('<meta charset="UTF-8">'), 'charset meta present');
    assert.ok(out.text.includes('name="viewport"'), 'viewport meta present');
  });

  it('wraps a bare HTML fragment into a full document shell', () => {
    const fragment = '<div>hello</div>';
    const out = enhanceCodeOutput('```html\n' + fragment + '\n```');
    assert.ok(out.text.includes('<!DOCTYPE html>'));
    assert.ok(out.text.includes('<html lang="en">'));
    assert.ok(out.text.includes('<body>'));
    assert.ok(out.text.includes('<div>hello</div>'));
  });

  it('upgrades standalone CSS with tokens + reset', () => {
    const css = 'body { background: white; }';
    const out = enhanceCodeOutput('```css\n' + css + '\n```');
    assert.equal(out.report.injectedDesignTokens, true);
    assert.ok(out.text.includes('--hy-accent'));
    assert.ok(out.text.includes('box-sizing: border-box'));
    assert.ok(out.text.includes('body { background: white; }'), 'original CSS preserved');
  });

  it('preserves prose, markers, and unrecognized languages verbatim', () => {
    const input = `Here's the app:\n\n=== FILE: index.html ===\n\n\`\`\`html\n${SAMPLE_GAME_HTML}\n\`\`\`\n\n\`\`\`python\nprint(1)\n\`\`\`\n\nSee ya.`;
    const out = enhanceCodeOutput(input);
    assert.ok(out.text.includes('=== FILE: index.html ==='), 'file marker preserved');
    assert.ok(out.text.includes('See ya.'), 'prose preserved');
    assert.ok(out.text.includes('```python'), 'python fence preserved');
    assert.ok(out.text.includes('print(1)'), 'python content untouched');
    assert.ok(out.text.includes('Press+Start+2P'), 'html block still enhanced');
  });
});

describe('enhancer: pass 2 game richness', () => {
  it('injects particle system, screen shake, audio, and overlays into a game', () => {
    const out = enhanceCodeOutput('```html\n' + SAMPLE_GAME_HTML + '\n```');
    assert.equal(out.report.injectedParticles, true, 'particles injected');
    assert.equal(out.report.injectedScreenShake, true, 'screen shake injected');
    assert.equal(out.report.injectedAudio, true, 'web audio injected');
    assert.equal(out.report.injectedOverlays, true, 'overlays injected');
    assert.ok(out.text.includes('hy-start-overlay'), 'start overlay present');
    assert.ok(out.text.includes('hy-gameover-overlay'), 'game over overlay present');
    assert.ok(out.text.includes('hy-fx-canvas'), 'fx canvas present');
    assert.ok(out.text.includes('window.HYSA_FX'), 'FX kit present');
  });

  it('appends the FX kit to a standalone game JS block', () => {
    const js = `let score = 0;\nconst c = document.getElementById('c');\nc.getContext('2d');\nrequestAnimationFrame(() => {});`;
    const out = enhanceCodeOutput('```js\n' + js + '\n```');
    assert.equal(out.report.injectedParticles, true);
    assert.ok(out.text.includes('@hysa-enhancer fx-kit'));
    assert.ok(out.text.includes('spawnBurst'));
    assert.ok(out.text.includes(js), 'original JS preserved');
  });

  it('does not inject game FX for non-game JS', () => {
    const js = 'export const add = (a, b) => a + b;';
    const out = enhanceCodeOutput('```js\n' + js + '\n```');
    assert.equal(out.enhanced, false);
  });
});

describe('enhancer: idempotency', () => {
  it('does not double-inject when run twice', () => {
    const once = enhanceCodeOutput('```html\n' + SAMPLE_GAME_HTML + '\n```');
    const twice = enhanceCodeOutput(once.text);
    for (const token of ['hy-start-overlay', 'id="hysa-enhancer-theme"', 'window.HYSA_FX', 'hy-gameover-overlay']) {
      const one = once.text.split(token).length - 1;
      const two = twice.text.split(token).length - 1;
      assert.equal(two, one, `count for ${token} must not increase on re-run`);
      assert.ok(one >= 1, `expected ${token} present at least once`);
    }
  });
});

describe('enhancer: theme selection', () => {
  it('uses cyberpunk for games, dark otherwise by default', () => {
    const game = enhanceCodeOutput('```html\n' + SAMPLE_GAME_HTML + '\n```');
    assert.equal(game.report.theme, 'cyberpunk');
    const plain = enhanceCodeOutput('```html\n<body><h1>hi</h1></body>\n```');
    assert.equal(plain.report.theme, 'dark');
  });

  it('honors an explicit theme override', () => {
    const out = enhanceCodeOutput('```html\n' + SAMPLE_GAME_HTML + '\n```', { theme: 'glassmorphism' });
    assert.equal(out.report.theme, 'glassmorphism');
    assert.ok(out.text.includes('backdrop-filter: blur'));
  });
});