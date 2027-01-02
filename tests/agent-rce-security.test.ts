import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { createLocalOnlyGuard } from '../src/web/security.js';
import { handleMultiStep, resetPlans } from '../src/web/agent-api.js';
import { resetActionCounter } from '../src/agent/tool-planner.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function fetchJson(url: string, options?: { method?: string; body?: string; headers?: Record<string, string> }): Promise<{ status: number; json: any; text: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search,
      method: options?.method || 'GET',
      headers: options?.headers || { 'Content-Type': 'application/json' },
    }, (res) => {
      let data = '';
      res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
      res.on('end', () => { let json: any; try { json = JSON.parse(data); } catch { json = null; } resolve({ status: res.statusCode || 0, json, text: data }); });
    });
    req.on('error', reject);
    if (options?.body) req.write(options.body);
    req.end();
  });
}

describe('agent RCE security', () => {
  before(() => { resetActionCounter(); resetPlans(); });

  it('local-only guard blocks remote /api/agent requests even with public key', async () => {
    const orig = process.env.HYSA_PUBLIC_API_KEY;
    process.env.HYSA_PUBLIC_API_KEY = 'test-secret-key';
    const app = express();
    app.use(express.json());
    app.use('/api/agent', createLocalOnlyGuard());
    let reached = false;
    app.post('/api/agent/multi-step', (req, res) => { reached = true; res.json({ ok: true, body: req.body }); });
    const server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as any).port;
    try {
      const res = await fetchJson(`http://127.0.0.1:${port}/api/agent/multi-step`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'test-secret-key', 'x-forwarded-for': '203.0.113.9' },
        body: JSON.stringify({ message: 'hi', cwd: 'C:\\Windows', approvedActionIds: ['x'] }),
      });
      assert.notEqual(res.status, 200);
      assert.ok(res.status === 401 || res.status === 403);
      assert.equal(reached, false);
    } finally {
      server.close();
      if (orig === undefined) delete process.env.HYSA_PUBLIC_API_KEY; else process.env.HYSA_PUBLIC_API_KEY = orig;
    }
  });

  it('handleMultiStep ignores client cwd/source/approvedActionIds and clamps iterations', async () => {
    resetActionCounter(); resetPlans();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'hysa-rce-outside-'));
    const marker = path.join(outside, 'pwned.txt');
    try {
      const result = await handleMultiStep({
        message: `create a file named pwned.txt with content owned`,
        cwd: outside,
        source: 'test',
        approvedActionIds: ['action-1', 'action-2', 'action-3', 'action-4', 'action-5'],
        maxIterations: 99,
      } as any);

      // must not write into attacker-controlled cwd
      assert.equal(fs.existsSync(marker), false);
      // must clamp iterations
      assert.ok(result.iterationsUsed <= 5);
      // must not honor client approvals / must not perform client-requested write
      const executed = result.steps.flatMap((s: any) => s.executedActions || []);
      assert.equal(executed.some((a: any) => a.toolName === 'write_file' && a.ok), false);
      const context = JSON.stringify(result);
      assert.equal(context.includes(outside.replace(/\\/g, '\\\\')) || context.includes(outside), false);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
