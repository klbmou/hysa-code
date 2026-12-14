import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isGhostContent, scrubBracketArtifacts } from '../web/src/lib/ghost-content.js';

// Data main's ghost-message fix targeted (App.tsx + MessageBubble.tsx).
const GHOSTS = ['', '   ', '<', '>', '<>', '< >', '<\n>', '&lt;', '&gt;', '&lt;&gt;', '&lt; &gt;', '\u200B', '\u3008\u3009'];

describe('ghost content kill-switch (main behavior preserved)', () => {
  it('detects every empty-container artifact', () => {
    for (const g of GHOSTS) {
      assert.equal(isGhostContent(g), true, `expected ghost: ${JSON.stringify(g)}`);
    }
  });

  it('does not flag real content', () => {
    for (const real of ['hello', 'if (a < b) {}', '> quoted note', 'السلام عليكم', '<div>hi</div>']) {
      assert.equal(isGhostContent(real), false, `expected real: ${JSON.stringify(real)}`);
    }
  });

  it('scrubs bracket tokens while streaming', () => {
    assert.equal(scrubBracketArtifacts('hello <tool_call> world'), 'hello  world');
    assert.equal(scrubBracketArtifacts('<>\nreal line\n'), 'real line\n');
    assert.equal(scrubBracketArtifacts('< >'), '');
  });

  it('protects the incomplete trailing line while streaming', () => {
    // The final line may be a partial token: it is kept during streaming.
    const out = scrubBracketArtifacts('done\n<');
    assert.ok(out.endsWith('<'));
    // With allLines the final line is scrubbed too.
    assert.equal(scrubBracketArtifacts('done\n<>', { allLines: true }).trim(), 'done');
  });

  it('MessageBubble keeps the render-level kill-switch', () => {
    const source = readFileSync(join(process.cwd(), 'web', 'src', 'components', 'MessageBubble.tsx'), 'utf-8');
    assert.ok(source.includes('HARD KILL-SWITCH FOR GHOST ARTIFACT'));
    assert.ok(/if \(isGhostContent\([^)]*\)\) \{\s*return null;/.test(source), 'must return null for ghost content');
  });

  it('App.tsx drops ghosts at load, switch, stream and done', () => {
    const source = readFileSync(join(process.cwd(), 'web', 'src', 'App.tsx'), 'utf-8');
    assert.ok(source.includes('isGhostContent'), 'must use the shared ghost detector');
    assert.ok(source.includes('scrubBracketArtifacts'), 'must scrub streamed text');
    assert.ok(/isGhost\s*\?/.test(source), 'must remove a finished ghost assistant message');
  });

  it('Nagham companion renders the friendly error message, not a raw code', () => {
    const source = readFileSync(join(process.cwd(), 'web', 'src', 'components', 'NaghamCompanion.tsx'), 'utf-8');
    assert.ok(/err instanceof Error \? err\.message/.test(source), 'must render err.message');
    assert.ok(!/err\.stack/.test(source), 'must never render a stack trace');
  });
});
