import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
  createPublicHostGuard,
  resolvePublicBind,
  assertPublicStartupConfig,
} from '../src/web/public-server.js';
import { resolveListenHost } from '../src/web/server.js';

const SRC = join(process.cwd(), 'src');

/** Resolve a relative ESM import specifier to a real .ts file inside src/. */
function resolveImport(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), spec).replace(/\.js$/, '');
  for (const candidate of [`${base}.ts`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Transitive import graph (static imports and dynamic import() literals). */
function buildImportGraph(entry: string): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (graph.has(file)) continue;
    const source = readFileSync(file, 'utf-8');
    const specs = new Set<string>();
    for (const match of source.matchAll(/(?:import|export)\s[^;]*?from\s*['"]([^'"]+)['"]/g)) specs.add(match[1]);
    for (const match of source.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.add(match[1]);
    const deps = new Set<string>();
    for (const spec of specs) {
      const resolved = resolveImport(file, spec);
      if (resolved) {
        deps.add(resolved);
        queue.push(resolved);
      }
    }
    graph.set(file, deps);
  }
  return graph;
}

describe('public surface import graph', () => {
  const entry = join(SRC, 'web', 'public-server.ts');
  const graph = buildImportGraph(entry);
  const modules = [...graph.keys()].map((f) => relative(process.cwd(), f).replace(/\\/g, '/'));

  const DENIED = [
    'src/tools/run-command.ts',
    'src/tools/os-control.ts',
    'src/web/controllers/files.controller.ts',
    'src/web/controllers/chat.controller.ts',
    'src/web/agent-api.ts',
    'src/web/workspace.ts',
    'src/ai/planner.ts',
    'src/agent/tool-planner.ts',
    'src/agent/multi-step-agent.ts',
    'src/agent/execution-loop.ts',
  ];

  it('is a real, non-trivial graph', () => {
    assert.ok(modules.length > 5, `expected a real graph, got ${modules.length} modules`);
    assert.ok(modules.includes('src/ai/client.ts'), 'the LLM client layer is the intended shared dependency');
  });

  it('never transitively imports coding tools, files, planner, agent or workspace', () => {
    for (const denied of DENIED) {
      assert.ok(!modules.includes(denied), `public surface must not reach ${denied}`);
    }
  });

  it('the Nagham surface never references tool execution', () => {
    // ai/tools.ts and the task classifier are part of the shared client/router
    // layer, but the Nagham route and controller must never call into them.
    for (const file of [
      join(SRC, 'web', 'routes', 'nagham.routes.ts'),
      join(SRC, 'web', 'controllers', 'nagham.controller.ts'),
    ]) {
      const source = readFileSync(file, 'utf-8');
      assert.ok(!/executeToolCalls|runTool\(|executeWriteFile|executeReplaceBlock|executeGrepSearch|planToolActions/.test(source), `${file} must not reference tool execution`);
      assert.ok(!/toolCalls\b(?!.*ignore)/.test(source.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')), `${file} must not act on toolCalls`);
    }
  });

  it('never reaches a config write path', () => {
    // src/config/keys.ts is the read-only config loader; it is allowed
    // because loadConfig() may migrate a legacy file once. No other module in
    // the graph may write config.
    for (const file of graph.keys()) {
      const rel = relative(process.cwd(), file).replace(/\\/g, '/');
      const source = readFileSync(file, 'utf-8');
      if (/\b(saveConfig|updateConfig)\s*\(/.test(source)) {
        assert.equal(rel, 'src/config/keys.ts', `${rel} must not write config`);
      }
    }
  });

  it('reaches the personas and the LLM client only', () => {
    assert.ok(modules.includes('src/personas/nagham.ts'));
    assert.ok(modules.includes('src/personas/guard.ts'));
    assert.ok(!modules.some((m) => m.startsWith('src/tools/')));
    // Only pure types/constants from src/agent are reachable - no execution.
    const agentModules = modules.filter((m) => m.startsWith('src/agent/'));
    for (const m of agentModules) {
      assert.ok(['src/agent/types.ts', 'src/agent/modes.ts'].includes(m), `unexpected agent module reachable: ${m}`);
    }
  });
});

describe('public host guard', () => {
  function run(host: string | undefined, env: NodeJS.ProcessEnv = {}) {
    const req = { headers: host ? { host } : {} } as any;
    let status = 0;
    let nextCalled = false;
    const res = { status: (s: number) => { status = s; return res; }, json: () => res } as any;
    createPublicHostGuard(env)(req, res, () => { nextCalled = true; });
    return { status, nextCalled };
  }

  it('allows loopback hosts and IPs', () => {
    assert.ok(run('127.0.0.1:8788').nextCalled);
    assert.ok(run('localhost:8788').nextCalled);
    assert.ok(run('[::1]:8788').nextCalled);
  });

  it('rejects unknown hosts', () => {
    assert.equal(run('evil.example').status, 403);
    assert.equal(run('evil.example', { HYSA_ALLOWED_HOSTS: 'nagham.example.com' }).status, 403);
  });

  it('allows configured hosts and the HYSA_PUBLIC_URL hostname', () => {
    assert.ok(run('nagham.example.com', { HYSA_ALLOWED_HOSTS: 'nagham.example.com' }).nextCalled);
    assert.ok(run('nagham.example.com', { HYSA_PUBLIC_URL: 'https://nagham.example.com' }).nextCalled);
  });

  it('rejects a missing Host header', () => {
    assert.equal(run(undefined).status, 400);
  });
});

describe('public bind and startup config', () => {
  it('defaults to 127.0.0.1:8788', () => {
    assert.deepEqual(resolvePublicBind({}), { port: 8788, host: '127.0.0.1' });
  });

  it('reads HYSA_PUBLIC_PORT / HYSA_PUBLIC_HOST and rejects invalid ports', () => {
    assert.deepEqual(resolvePublicBind({ HYSA_PUBLIC_PORT: '9001', HYSA_PUBLIC_HOST: '0.0.0.0' }), { port: 9001, host: '0.0.0.0' });
    assert.deepEqual(resolvePublicBind({ HYSA_PUBLIC_PORT: 'nope' }), { port: 8788, host: '127.0.0.1' });
    assert.deepEqual(resolvePublicBind({ HYSA_PUBLIC_PORT: '70000' }), { port: 8788, host: '127.0.0.1' });
  });

  it('fails closed in tunnel mode without Nagham keys', () => {
    assert.throws(() => assertPublicStartupConfig({ NODE_ENV: 'production' }), /HYSA_NAGHAM_API_KEYS is required/);
    assert.throws(() => assertPublicStartupConfig({ HYSA_PUBLIC_URL: 'https://nagham.example.com' }), /HYSA_NAGHAM_API_KEYS is required/);
  });

  it('passes with keys, and outside tunnel mode', () => {
    assert.doesNotThrow(() => assertPublicStartupConfig({ NODE_ENV: 'production', HYSA_NAGHAM_API_KEYS: 'k'.repeat(32) }));
    assert.doesNotThrow(() => assertPublicStartupConfig({}));
  });

  it('rejects too-short keys in tunnel mode', () => {
    assert.throws(() => assertPublicStartupConfig({ NODE_ENV: 'production', HYSA_NAGHAM_API_KEYS: 'k1' }), /at least 32 characters/);
  });

  it('coding server binds loopback in production unless HYSA_HOST is set', () => {
    assert.equal(resolveListenHost(undefined, { NODE_ENV: 'production' }), '127.0.0.1');
    assert.equal(resolveListenHost(undefined, { NODE_ENV: 'production', HYSA_HOST: '0.0.0.0' }), '0.0.0.0');
    assert.equal(resolveListenHost(undefined, {}), undefined);
    assert.equal(resolveListenHost('127.0.0.1', { NODE_ENV: 'production' }), '127.0.0.1');
  });
});
