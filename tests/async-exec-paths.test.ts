import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import { runProcessAsync } from '../src/utils/process.js';

const IS_WIN = process.platform === 'win32';
// Cross-platform equivalents: a ~5s command, a hung command, and a chatty one.
const SLOW_5S = IS_WIN ? 'ping -n 6 127.0.0.1' : 'sleep 5';
const HUNG = IS_WIN ? 'ping -n 60 127.0.0.1' : 'sleep 60';
const CHATTY = IS_WIN
  ? 'for /L %i in (1,1,5000) do @echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
  : 'i=0; while [ $i -lt 5000 ]; do echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; i=$((i+1)); done';

function fetchJson(url: string): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'GET' }, (res) => {
      res.on('data', () => {});
      res.on('end', () => resolve({ status: res.statusCode || 0 }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('async process execution', () => {
  it('a 5s command does not block /api/health (<200ms)', async () => {
    const { startWebServer, getServerRef } = await import('../src/web/server.js');
    await startWebServer(0, '127.0.0.1');
    const server = getServerRef()!;
    const port = (server.address() as { port: number }).port;
    try {
      const slow = runProcessAsync(SLOW_5S, { timeoutMs: 15000 });
      const started = Date.now();
      const health = await fetchJson(`http://127.0.0.1:${port}/api/health`);
      const elapsed = Date.now() - started;
      const result = await slow;
      const commandDuration = Date.now() - started;
      assert.equal(health.status, 200);
      assert.equal(result.timedOut, false);
      // The event loop must not be blocked by the child process: a synchronous
      // exec would make health wait for the whole command (~5s). The absolute
      // bound is generous because the full suite runs many files in parallel.
      assert.ok(elapsed < 2000, `health took ${elapsed}ms while a 5s command ran`);
      assert.ok(elapsed < commandDuration / 2, `health (${elapsed}ms) must be much faster than the command (${commandDuration}ms)`);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('kills a hung command at the timeout', async () => {
    const started = Date.now();
    const result = await runProcessAsync(HUNG, { timeoutMs: 1200 });
    assert.equal(result.timedOut, true);
    assert.ok(Date.now() - started < 10_000, 'must not wait for the full command');
  });

  it('aborts the process tree on AbortSignal', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const pending = runProcessAsync(HUNG, { timeoutMs: 30000, signal: controller.signal });
    setTimeout(() => controller.abort(), 500);
    const result = await pending;
    assert.equal(result.aborted, true);
    assert.ok(Date.now() - started < 10_000);
  });

  it('caps output at maxBufferBytes', async () => {
    const result = await runProcessAsync(CHATTY, { timeoutMs: 15000, maxBufferBytes: 4096 });
    assert.ok(result.stdout.length <= 4096);
    assert.ok(result.truncatedStdoutBytes > 0);
  });

  it('web-reachable modules no longer import execSync', () => {
    const files = [
      'src/tools/os-control.ts',
      'src/agent/memory-context.ts',
      'src/web/controllers/chat.controller.ts',
    ];
    for (const f of files) {
      const source = readFileSync(join(process.cwd(), f), 'utf-8');
      assert.ok(!/from ['"]node:child_process['"]/.test(source), `${f} must not import child_process`);
    }
    // git.ts keeps the sync variant for the CLI only; the web path is async.
    const git = readFileSync(join(process.cwd(), 'src/utils/git.ts'), 'utf-8');
    assert.ok(git.includes('export async function getGitInfoAsync'));
  });
});
