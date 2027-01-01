import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('/api/logs handler uses ESM fs import (no require)', () => {
  const src = fs.readFileSync(new URL('../src/web/server.ts', import.meta.url), 'utf8');
  const logsBlock = src.match(/app\.get\('\/api\/logs'[\s\S]*?\n\s*\}\);/);
  assert.ok(logsBlock, 'logs route exists');
  assert.equal(/require\(/.test(logsBlock![0]), false, 'logs handler must not use require() in ESM');
  assert.match(logsBlock![0], /hysa-out\.log/);
});
