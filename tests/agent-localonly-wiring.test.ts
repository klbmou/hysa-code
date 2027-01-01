import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('server protects /api/agent as local-only', () => {
  const src = fs.readFileSync(new URL('../src/web/server.ts', import.meta.url), 'utf8');
  assert.match(src, /LOCAL_ONLY_PATHS\s*=\s*\[[\s\S]*?'\/api\/agent'/, 'LOCAL_ONLY_PATHS must include /api/agent');
});
