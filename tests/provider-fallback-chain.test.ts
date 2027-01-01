import { afterEach, describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { createSingleClient } from '../src/ai/client-factory.js';
import { createSmartRouter } from '../src/ai/smart-router.js';
import { getCandidatesForTask } from '../src/ai/model-registry.js';
import { clearFallbackEvents, clearRequestSkips, getFallbackEvents, isProviderOnCooldown, markModelCooldown, markProviderCooldown, resetHealth } from '../src/ai/model-health.js';
import { clearNinerouterDiscoveryCache, hydrateNinerouterConfig } from '../src/ai/ninerouter.js';
import { getProviderPreferenceForTask, isProviderUsable, providerIsConfigured, providerModelHasActiveCredentials } from '../src/ai/provider-policy.js';
import type { HysaConfig } from '../src/config/keys.js';

function mockConfig(overrides: Partial<HysaConfig> = {}): HysaConfig {
  return {
    currentProvider: 'opencode_zen',
    currentModel: 'big-pickle',
    apiKeys: {
      opencode_zen: 'sk-zen',
      openrouter: 'sk-or-v1-test',
      groq: 'gsk-test',
      deepseek: 'sk-deepseek',
      gemini: 'gemini-test',
    },
    ollamaBaseUrl: 'http://localhost:11434',
    debug: false,
    lightMode: false,
    promptMode: 'auto',
    agentMode: 'chat',
    ...overrides,
  } as HysaConfig;
}

function healthChecker() {
  return {
    isOnCooldown: (provider: string, model: string) => {
      return provider === 'opencode_zen' && model === 'big-pickle';
    },
    isUnhealthy: () => false,
    isProviderOnCooldown: (provider: string) => provider === 'opencode_zen',
  };
}

const openChecker = {
  isOnCooldown: () => false,
  isUnhealthy: () => false,
  isProviderOnCooldown: () => false,
};

interface MockNinerouterOptions {
  models?: string[];
  visionModels?: string[];
  responses?: Record<string, { status: number; body: unknown }>;
}

async function startMockNinerouter(port = 0, options: MockNinerouterOptions = {}): Promise<{ server: Server; rootUrl: string; apiBaseUrl: string; chatModels: string[] }> {
  const chatModels: string[] = [];
  const models = options.models ?? [
    'gemini/gemini-3.1-flash-lite-preview',
    'gemini/gemini-2.0-flash-lite',
  ];
  const visionModels = options.visionModels ?? ['gemini/gemini-3.1-flash-lite-preview'];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url || '/', 'http://localhost').pathname;
    if (req.method === 'GET' && path === '/api/health') {
      return writeJson(res, 200, { ok: true });
    }
    if (req.method === 'GET' && path === '/v1/models') {
      return writeJson(res, 200, {
        data: models.map(id => ({ id })),
      });
    }
    if (req.method === 'GET' && path === '/v1/models/image-to-text') {
      return writeJson(res, 200, {
        data: visionModels.map(id => ({ id })),
      });
    }
    if (req.method === 'POST' && path === '/v1/chat/completions') {
      const body = await readBody(req);
      const parsed = JSON.parse(body || '{}') as { model?: string };
      if (parsed.model) chatModels.push(parsed.model);
      const configured = parsed.model ? options.responses?.[parsed.model] : undefined;
      if (configured) return writeJson(res, configured.status, configured.body);
      return writeJson(res, 200, {
        choices: [{ message: { content: 'ninerouter ok' } }],
      });
    }
    return writeJson(res, 404, { error: 'not found' });
  });
  await listen(server, port);
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  return {
    server,
    rootUrl: `http://127.0.0.1:${actualPort}`,
    apiBaseUrl: `http://127.0.0.1:${actualPort}/v1`,
    chatModels,
  };
}

async function startRateLimitedRouter(): Promise<{ server: Server; apiBaseUrl: string }> {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url || '/', 'http://localhost').pathname;
    if (req.method === 'GET' && path === '/v1/models') {
      return writeJson(res, 200, { data: [{ id: 'gemini/gemini-3.1-flash-lite-preview' }] });
    }
    if (req.method === 'POST' && path === '/v1/chat/completions') {
      return writeJson(res, 429, { error: { message: '429 FreeUsageLimitError' } });
    }
    return writeJson(res, 404, { error: 'not found' });
  });
  await listen(server, 0);
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : 0;
  return { server, apiBaseUrl: `http://127.0.0.1:${actualPort}/v1` };
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()));
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

describe('provider fallback chain', () => {
  afterEach(() => {
    delete process.env.HYSA_ENABLE_LOCAL_FALLBACK;
    delete process.env.NINEROUTER_URL;
    delete process.env.HYSA_9ROUTER_CHAT_MODEL;
    delete process.env.HYSA_MODEL_MAX_ATTEMPTS;
    delete process.env.HYSA_9ROUTER_MAX_MODEL_ATTEMPTS;
    delete process.env.HYSA_CHAT_TIMEOUT_MS;
    clearNinerouterDiscoveryCache();
    resetHealth();
  });

  it('excludes a provider and model immediately after a 429 cooldown', () => {
    const config = mockConfig();

    markModelCooldown('opencode_zen', 'big-pickle', '429 FreeUsageLimitError', 120, 'rate_limit');
    markProviderCooldown('opencode_zen', '429 FreeUsageLimitError', 120, 'rate_limit');

    const candidates = getCandidatesForTask('coding_qa', config, healthChecker());

    assert.ok(candidates.length > 0, 'fallback candidates should remain available');
    assert.equal(candidates.some(c => c.provider === 'opencode_zen'), false);
    assert.equal(candidates.some(c => c.provider === 'openrouter'), true);
  });

  it('skips 9Router auto when there are zero active OpenAI credentials', () => {
    const config = mockConfig({
      apiKeys: {},
      ninerouterBaseUrl: 'http://localhost:20128/v1',
    });

    const candidates = getCandidatesForTask('coding_qa', config, openChecker);

    assert.equal(candidates.some(c => c.provider === 'ninerouter' && c.model === 'auto'), false);
    assert.equal(candidates.some(c => c.provider === 'ninerouter' && c.model.startsWith('openai/')), false);
    assert.equal(candidates.some(c => c.provider === 'ninerouter' && c.model === 'gemini/gemini-3.1-flash-lite-preview'), true);
  });

  it('orders fallback as direct free providers, then 9Router, then configured online providers, then local', () => {
    const config = mockConfig({
      currentProvider: 'opencode_zen',
      openaiRouterBaseUrl: 'http://localhost:20128/v1',
      ninerouterBaseUrl: 'http://localhost:20128/v1',
      apiKeys: {
        opencode_zen: 'sk-zen',
        openrouter: 'sk-or-v1-test',
        groq: 'gsk-test',
        deepseek: 'sk-deepseek',
        gemini: 'gemini-test',
        openai_router: 'router-key',
      },
    });

    process.env.HYSA_ENABLE_LOCAL_FALLBACK = 'true';
    const order = getProviderPreferenceForTask('code_edit', config);

    assert.equal(order[0], 'opencode_zen');
    assert.ok(order.indexOf('openrouter') > -1 && order.indexOf('openrouter') < order.indexOf('ninerouter'));
    assert.ok(order.indexOf('groq') > -1 && order.indexOf('groq') < order.indexOf('ninerouter'));
    assert.ok(order.indexOf('ninerouter') < order.indexOf('openai_router'));
    assert.ok(order.indexOf('openai_router') < order.indexOf('ollama'));
  });

  it('openai_router: empty key + reachable router = usable (local keyless 9Router)', () => {
    const config = mockConfig({
      currentProvider: 'openai_router',
      currentModel: 'qw/qwen3-coder-plus',
      apiKeys: {}, // no router key
      openaiRouterBaseUrl: 'http://localhost:20128/v1',
    });
    assert.equal(providerIsConfigured('openai_router', config), true);
    assert.equal(providerModelHasActiveCredentials('openai_router', 'qw/qwen3-coder-plus', config), true);
    assert.equal(isProviderUsable('openai_router', config), true);
  });

  it('openai_router: invalid key causes provider cooldown on 401/403 (no churn)', async () => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const path = new URL(req.url || '/', 'http://localhost').pathname;
      if (req.method === 'POST' && path === '/v1/chat/completions') {
        return writeJson(res, 401, { error: { message: 'invalid key' } });
      }
      if (req.method === 'GET' && path === '/v1/models') {
        return writeJson(res, 200, { data: [{ id: 'qw/qwen3-coder-plus' }] });
      }
      return writeJson(res, 404, { error: 'not found' });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    try {
      const config = mockConfig({
        currentProvider: 'openai_router',
        currentModel: 'qw/qwen3-coder-plus',
        apiKeys: { openai_router: 'bad-key' },
        openaiRouterBaseUrl: `http://127.0.0.1:${port}/v1`,
      });
      const router = createSmartRouter(config);
      await assert.rejects(() => router.sendMessage([{ role: 'user', content: 'hi' }], 'system'));
      assert.ok(isProviderOnCooldown('openai_router'), 'provider should be on cooldown after invalid key');
    } finally {
      await close(server);
    }
  });

  it('prevents invalid openai/auto routing without OpenAI credentials', () => {
    const config = mockConfig({
      currentProvider: 'ninerouter',
      currentModel: 'openai/auto',
      apiKeys: {},
      ninerouterBaseUrl: 'http://localhost:20128/v1',
      openaiRouterBaseUrl: 'http://localhost:20128/v1',
    });

    assert.equal(providerModelHasActiveCredentials('ninerouter', 'openai/auto', config), false);
    assert.equal(providerModelHasActiveCredentials('ninerouter', 'auto', config), false);
    // openai_router key is optional when a base URL exists (local/keyless 9Router is valid);
    // invalid/missing key is detected at request time (401/403) and triggers provider cooldown.
    assert.equal(providerModelHasActiveCredentials('openai_router', 'openai/gpt-4o-mini', config), true);

    assert.throws(
      () => createSingleClient('ninerouter', 'auto', config.apiKeys, config.ollamaBaseUrl, undefined, undefined, config),
      /no active credentials/i,
    );
    // Keyless openai_router client is allowed when base URL is configured.
    assert.doesNotThrow(
      () => createSingleClient('openai_router', 'openai/auto', config.apiKeys, config.ollamaBaseUrl, undefined, undefined, config),
    );

    const candidates = getCandidatesForTask('coding_qa', config, openChecker);
    assert.equal(candidates.some(c => c.provider === 'ninerouter' && (c.model === 'auto' || c.model.startsWith('openai/'))), false);
    // openai_router may appear when base URL exists (key optional); no specific auto-model assertion.
  });

  it('discovers 9Router from localhost without a manual provider setting', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'http://localhost:20128/api/health') {
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === 'http://localhost:20128/v1/models') {
        return new Response(JSON.stringify({ data: [{ id: 'gemini/gemini-3.1-flash-lite-preview' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return originalFetch(input, init);
    }) as typeof fetch;
    try {
      const config = mockConfig({
        currentProvider: 'openai_router',
        currentModel: 'qw/qwen3-coder-plus',
        apiKeys: {},
        openaiRouterBaseUrl: 'http://127.0.0.1:1/v1',
        ninerouterBaseUrl: undefined,
        ninerouterModel: 'gemini/gemini-3.1-flash-lite-preview',
      });

      const discovery = await hydrateNinerouterConfig(config, { force: true });

      assert.equal(discovery?.available, true);
      assert.equal(config.currentProvider, 'openai_router', 'HYSA_PROVIDER=ninerouter should not be required');
      assert.equal(config.ninerouterBaseUrl, 'http://localhost:20128/v1');
      assert.equal(config.ninerouterModel, 'gemini/gemini-3.1-flash-lite-preview');
      assert.ok(config.ninerouterModels?.includes('gemini/gemini-3.1-flash-lite-preview'));
      assert.equal(process.env.HYSA_PROVIDER, undefined);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('openai_router rate limit triggers automatic 9Router fallback using HYSA_9ROUTER_CHAT_MODEL', async () => {
    const routerServer = await startRateLimitedRouter();
    const nr = await startMockNinerouter();
    process.env.NINEROUTER_URL = nr.rootUrl;
    process.env.HYSA_9ROUTER_CHAT_MODEL = 'gemini/gemini-3.1-flash-lite-preview';
    process.env.HYSA_MODEL_MAX_ATTEMPTS = '8';

    try {
      const config = mockConfig({
        currentProvider: 'openai_router',
        currentModel: 'qw/qwen3-coder-plus',
        apiKeys: {},
        openaiRouterBaseUrl: routerServer.apiBaseUrl,
        ninerouterBaseUrl: undefined,
        debug: true,
      });
      const router = createSmartRouter(config);

      const result = await router.sendMessage([{ role: 'user', content: 'hello' }], 'system');

      assert.equal(result.message, 'ninerouter ok');
      assert.equal(result.provider, '9Router');
      assert.equal(result.model, 'gemini/gemini-3.1-flash-lite-preview');
      assert.deepEqual(nr.chatModels, ['gemini/gemini-3.1-flash-lite-preview']);
      assert.equal(config.currentProvider, 'openai_router', 'manual HYSA_PROVIDER=ninerouter should not be required');
      assert.ok(getFallbackEvents().some(e => e.reason === 'Fallback: 9Router / gemini/gemini-3.1-flash-lite-preview'));
    } finally {
      await close(routerServer.server);
      await close(nr.server);
    }
  });

  it('9Router primary model rate limit triggers Gemini model fallback from discovered models without a manual env var', async () => {
    const routerServer = await startRateLimitedRouter();
    const nr = await startMockNinerouter(0, {
      models: [
        'gemini/gemini-3.1-flash-lite-preview',
        'gemini/gemini-2.0-flash-lite',
        'nvidia/z-ai/glm4.7',
      ],
      responses: {
        'gemini/gemini-3.1-flash-lite-preview': {
          status: 429,
          body: { error: { type: 'FreeUsageLimitError', message: 'free usage limit reached', provider: 'opencode' } },
        },
      },
    });
    process.env.NINEROUTER_URL = nr.rootUrl;
    delete process.env.HYSA_9ROUTER_CHAT_MODEL;
    process.env.HYSA_9ROUTER_MAX_MODEL_ATTEMPTS = '8';

    try {
      const config = mockConfig({
        currentProvider: 'openai_router',
        currentModel: 'qw/qwen3-coder-plus',
        apiKeys: {},
        openaiRouterBaseUrl: routerServer.apiBaseUrl,
        ninerouterBaseUrl: undefined,
        debug: true,
      });
      const router = createSmartRouter(config);

      const result = await router.sendMessage([{ role: 'user', content: 'hello' }], 'system');

      assert.equal(result.provider, '9Router');
      assert.equal(result.model, 'gemini/gemini-2.0-flash-lite');
      assert.deepEqual(nr.chatModels, [
        'gemini/gemini-3.1-flash-lite-preview',
        'gemini/gemini-2.0-flash-lite',
      ]);
      assert.ok(config.ninerouterModels?.includes('gemini/gemini-3.1-flash-lite-preview'), 'discovered /v1/models should populate fallback models');
      assert.equal(process.env.HYSA_PROVIDER, undefined, 'manual HYSA_PROVIDER=ninerouter should not be required');
      assert.ok(getFallbackEvents().some(e => e.reason.includes('selected 9Router fallback model: gemini/gemini-2.0-flash-lite')));
    } finally {
      await close(routerServer.server);
      await close(nr.server);
    }
  });

  it('skips a cooling 9Router model and tries the recommended next discovered model', async () => {
    const routerServer = await startRateLimitedRouter();
    const nr = await startMockNinerouter(0, {
      models: [
        'gemini/gemini-3.1-flash-lite-preview',
        'gemini/gemini-3-flash-preview',
        'nvidia/z-ai/glm4.7',
      ],
    });
    process.env.NINEROUTER_URL = nr.rootUrl;
    process.env.HYSA_9ROUTER_MAX_MODEL_ATTEMPTS = '8';
    markModelCooldown('ninerouter', 'gemini/gemini-3.1-flash-lite-preview', '429 FreeUsageLimitError', 120, 'rate_limit');

    try {
      const config = mockConfig({
        currentProvider: 'openai_router',
        currentModel: 'qw/qwen3-coder-plus',
        apiKeys: {},
        openaiRouterBaseUrl: routerServer.apiBaseUrl,
        ninerouterBaseUrl: undefined,
        debug: true,
      });
      const router = createSmartRouter(config);

      const result = await router.sendMessage([{ role: 'user', content: 'hello' }], 'system');

      assert.equal(result.provider, '9Router');
      assert.equal(result.model, 'gemini/gemini-3-flash-preview');
      assert.deepEqual(nr.chatModels, ['gemini/gemini-3-flash-preview']);
    } finally {
      await close(routerServer.server);
      await close(nr.server);
    }
  });

  it('reports unavailable only after all discovered 9Router chat models fail', async () => {
    const routerServer = await startRateLimitedRouter();
    const models = [
      'gemini/gemini-3.1-flash-lite-preview',
      'gemini/gemini-2.0-flash-lite',
      'nvidia/z-ai/glm4.7',
    ];
    const nr = await startMockNinerouter(0, {
      models,
      responses: Object.fromEntries(models.map(model => [
        model,
        { status: 429, body: { error: { type: 'FreeUsageLimitError', message: `${model} limited` } } },
      ])),
    });
    process.env.NINEROUTER_URL = nr.rootUrl;
    process.env.HYSA_9ROUTER_MAX_MODEL_ATTEMPTS = '8';

    try {
      const config = mockConfig({
        currentProvider: 'openai_router',
        currentModel: 'qw/qwen3-coder-plus',
        apiKeys: {},
        openaiRouterBaseUrl: routerServer.apiBaseUrl,
        ninerouterBaseUrl: undefined,
        debug: true,
      });
      const router = createSmartRouter(config);

      await assert.rejects(
        () => router.sendMessage([{ role: 'user', content: 'hello' }], 'system'),
        /All currently configured providers are temporarily unavailable or rate-limited/,
      );
      assert.deepEqual(nr.chatModels, models);
    } finally {
      await close(routerServer.server);
      await close(nr.server);
    }
  });

  it('local fallback remains disabled unless explicitly enabled', () => {
    delete process.env.HYSA_ENABLE_LOCAL_FALLBACK;
    const config = mockConfig({
      currentProvider: 'openai_router',
      currentModel: 'qw/qwen3-coder-plus',
      apiKeys: {},
      openaiRouterBaseUrl: 'http://127.0.0.1:1/v1',
      ninerouterBaseUrl: 'http://localhost:20128/v1',
    });

    const order = getProviderPreferenceForTask('code_edit', config);

    assert.equal(order.includes('ollama'), false);
    assert.equal(order.includes('local_openai'), false);
    assert.equal(order.includes('hysa_ai'), false);
  });

  it('first provider timeout triggers automatic 9Router fallback without premature error', async () => {
    // Create a server that hangs on POST (simulating timeout) for openai_router
    const timeoutRouter = await startTimeoutRouter();
    // Create a healthy 9Router server for fallback
    const nr = await startMockNinerouter();
    process.env.NINEROUTER_URL = nr.rootUrl;
    process.env.HYSA_9ROUTER_CHAT_MODEL = 'gemini/gemini-3.1-flash-lite-preview';
    process.env.HYSA_CHAT_TIMEOUT_MS = '500';
    process.env.HYSA_MODEL_MAX_ATTEMPTS = '8';

    try {
      const config = mockConfig({
        currentProvider: 'openai_router',
        currentModel: 'qw/qwen3-coder-plus',
        apiKeys: {},
        openaiRouterBaseUrl: timeoutRouter.apiBaseUrl,
        ninerouterBaseUrl: undefined,
        debug: true,
      });
      const router = createSmartRouter(config);

      const result = await router.sendMessage([{ role: 'user', content: 'hello' }], 'system');

      // Must succeed via 9Router fallback
      assert.equal(result.message, 'ninerouter ok');
      assert.equal(result.provider, '9Router');
      assert.equal(result.model, 'gemini/gemini-3.1-flash-lite-preview');

      // Verify fallback events recorded the timeout and switch
      const events = getFallbackEvents();
      const eventReasons = events.map(e => e.reason);
      assert.ok(eventReasons.some(r => r.includes('timeout')), 'should record timeout event');
      assert.ok(eventReasons.some(r => r.includes('Fallback: 9Router')), 'should record fallback to 9Router');

      // Verify no error was thrown (the await above would throw if all providers failed)
      assert.ok(result.message.length > 0, 'result should have non-empty message');
    } finally {
      await close(timeoutRouter.server);
      await close(nr.server);
    }
  });

  it('all providers timeout â€” final error shown only after every fallback fails', async () => {
    // Both openai_router and 9Router servers hang on POST (both timeout)
    const router1 = await startTimeoutRouter();
    const nrHanging = await startTimeoutRouter();
    process.env.NINEROUTER_URL = nrHanging.rootUrl;
    process.env.HYSA_9ROUTER_CHAT_MODEL = 'gemini/gemini-3.1-flash-lite-preview';
    process.env.HYSA_CHAT_TIMEOUT_MS = '500';
    process.env.HYSA_MODEL_MAX_ATTEMPTS = '8';

    try {
      const config = mockConfig({
        currentProvider: 'openai_router',
        currentModel: 'qw/qwen3-coder-plus',
        apiKeys: {},
        openaiRouterBaseUrl: router1.apiBaseUrl,
        ninerouterBaseUrl: undefined,
        debug: true,
      });
      const router = createSmartRouter(config);

      await assert.rejects(
        () => router.sendMessage([{ role: 'user', content: 'hello' }], 'system'),
        /All currently configured providers are temporarily unavailable or rate-limited/,
      );

      // Verify all attempts were exhausted
      const events = getFallbackEvents();
      const timeoutEvents = events.filter(e => e.reason.includes('timeout'));
      assert.ok(timeoutEvents.length >= 1, 'should have at least one timeout event');

      // Should NOT have a success or fallback-success event
      const successEvents = events.filter(e => e.reason.includes('ok') || e.reason.includes('succeeded'));
      assert.equal(successEvents.length, 0, 'no success events when all providers fail');
    } finally {
      await close(router1.server);
      await close(nrHanging.server);
    }
  });
});

async function startTimeoutRouter(): Promise<{ server: Server; apiBaseUrl: string }> {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url || '/', 'http://localhost').pathname;
    if (req.method === 'GET' && path === '/v1/models') {
      return writeJson(res, 200, { data: [{ id: 'gemini/gemini-3.1-flash-lite-preview' }] });
    }
    if (req.method === 'POST' && path === '/v1/chat/completions') {
      // Never respond â€” simulate timeout
      return;
    }
    return writeJson(res, 404, { error: 'not found' });
  });
  await listen(server, 0);
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : 0;
  return { server, apiBaseUrl: `http://127.0.0.1:${actualPort}/v1` };
}





