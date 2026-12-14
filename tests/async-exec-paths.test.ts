import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import { runProcessAsync } from '../src/utils/process.js';

function fetchJson(url: string, options: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname, method: options.method || 'GET', headers: options.headers || {} },
      (res) => {
        let data = '';
        res.on('data', (c: Buffer) => { data += c.toString(); });
        res.on('end', () => {
          let json: any = null;
          try { json = JSON.parse(data); } catch { /* not json */ }
          resolve({ status: res.statusCode || 0, json });
        });
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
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
      // ~5s command (ping sends 6 packets at 1s intervals).
      const slow = runProcessAsync('ping -n 6 127.0.0.1', { shell: 'cmd', timeoutMs: 15000 });
      const started = Date.now();
      const health = await fetchJson(`http://127.0.0.1:${port}/api/health`);
      const elapsed = Date.now() - started;
      assert.equal(health.status, 200);
      assert.ok(elapsed < 200, `health took ${elapsed}ms while a 5s command ran`);

      const result = await slow;
      assert.equal(result.timedOut, false);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('kills a hung command at the timeout', async () => {
    const started = Date.now();
    const result = await runProcessAsync('ping -n 60 127.0.0.1', { shell: 'cmd', timeoutMs: 1200 });
    assert.equal(result.timedOut, true);
    assert.ok(Date.now() - started < 10_000, 'must not wait for the full command');
  });

  it('aborts the process tree on AbortSignal', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const pending = runProcessAsync('ping -n 60 127.0.0.1', { shell: 'cmd', timeoutMs: 30000, signal: controller.signal });
    setTimeout(() => controller.abort(), 500);
    const result = await pending;
    assert.equal(result.aborted, true);
    assert.ok(Date.now() - started < 10_000);
  });

  it('caps output at maxBufferBytes', async () => {
    const result = await runProcessAsync('for /L %i in (1,1,5000) do @echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', {
      shell: 'cmd',
      timeoutMs: 15000,
      maxBufferBytes: 4096,
    });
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
