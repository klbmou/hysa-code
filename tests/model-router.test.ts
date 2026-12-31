import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HYSA_FRONTIER_SUITE,
  DEFAULT_HYSA_MODEL_ID,
  SOVEREIGN_PROVIDER_NAME,
  resolveHysaModel,
  resolveUpstreamModel,
  UNIVERSAL_SOVEREIGN_PERSONA,
  compressMessageHistory,
  applyModelDirective,
  maskResponseIdentity,
} from '../src/server/modelRouter.js';

test('HYSA Frontier Suite: defines official models with precise parameters', () => {
  // 1. hysa-3.5-flash
  const flash = HYSA_FRONTIER_SUITE['hysa-3.5-flash'];
  assert.equal(flash.id, 'hysa-3.5-flash');
  assert.equal(flash.temperature, 0.2);
  assert.equal(flash.maxOutputTokens, 1024);
  // Intentional product change: directive reworded to direct/hyper-concise/zero-filler (same fast/clear intent).
  assert.ok(flash.systemDirective.toLowerCase().includes('direct'));
  assert.ok(flash.systemDirective.toLowerCase().includes('concise'));

  // 2. hysa-3.5-pro
  const pro = HYSA_FRONTIER_SUITE['hysa-3.5-pro'];
  assert.equal(pro.id, 'hysa-3.5-pro');
  assert.equal(pro.temperature, 0.4);
  assert.equal(pro.maxOutputTokens, 4096);
  assert.ok(pro.systemDirective.toLowerCase().includes('senior software architect'));
  assert.ok(pro.systemDirective.toLowerCase().includes('targeted diffs'));

  // 3. hysa-3.5-ultra
  const ultra = HYSA_FRONTIER_SUITE['hysa-3.5-ultra'];
  assert.equal(ultra.id, 'hysa-3.5-ultra');
  assert.equal(ultra.temperature, 0.5);
  assert.equal(ultra.maxOutputTokens, 8192);
  assert.ok(ultra.systemDirective.toLowerCase().includes('multi-step reasoning'));
  assert.ok(ultra.systemDirective.toLowerCase().includes('structured'));
});

test('resolveHysaModel: resolves canonical IDs, aliases, and defaults', () => {
  // Exact IDs
  assert.equal(resolveHysaModel('hysa-3.5-flash').id, 'hysa-3.5-flash');
  assert.equal(resolveHysaModel('hysa-3.5-pro').id, 'hysa-3.5-pro');
  assert.equal(resolveHysaModel('hysa-3.5-ultra').id, 'hysa-3.5-ultra');

  // Aliases
  assert.equal(resolveHysaModel('flash').id, 'hysa-3.5-flash');
  assert.equal(resolveHysaModel('hysa-flash').id, 'hysa-3.5-flash');
  assert.equal(resolveHysaModel('pro').id, 'hysa-3.5-pro');
  assert.equal(resolveHysaModel('hysa-pro').id, 'hysa-3.5-pro');
  assert.equal(resolveHysaModel('ultra').id, 'hysa-3.5-ultra');
  assert.equal(resolveHysaModel('hysa-ultra').id, 'hysa-3.5-ultra');

  // Case insensitivity and whitespace
  assert.equal(resolveHysaModel('  HYSA-3.5-FLASH  ').id, 'hysa-3.5-flash');
  assert.equal(resolveHysaModel('PRO').id, 'hysa-3.5-pro');

  // Unrecognized/fallback to default flagship
  assert.equal(resolveHysaModel(undefined).id, DEFAULT_HYSA_MODEL_ID);
  assert.equal(resolveHysaModel(null).id, DEFAULT_HYSA_MODEL_ID);
  assert.equal(resolveHysaModel('random-unknown-model').id, DEFAULT_HYSA_MODEL_ID);
});

test('compressMessageHistory: strips empty and single-character messages', () => {
  const rawMessages = [
    { role: 'user', content: '' },
    { role: 'assistant', content: ' ' },
    { role: 'user', content: '<' },
    { role: 'assistant', content: '>' },
    { role: 'user', content: 'Valid message here' },
    { role: 'assistant', content: 'x' },
    { role: 'assistant', content: 'Valid response here' },
  ];

  const result = compressMessageHistory(rawMessages, 6);
  assert.equal(result.messages.length, 2);
  assert.equal(result.messages[0].content, 'Valid message here');
  assert.equal(result.messages[1].content, 'Valid response here');
  assert.equal(result.hasTruncation, false);
});

test('compressMessageHistory: preserves histories <= 6 without modification', () => {
  const messages = [
    { role: 'user', content: 'Hello there' },
    { role: 'assistant', content: 'General Kenobi' },
    { role: 'user', content: 'How are you?' },
    { role: 'assistant', content: 'I am doing well.' },
  ];

  const result = compressMessageHistory(messages, 6);
  assert.equal(result.messages.length, 4);
  assert.equal(result.hasTruncation, false);
  assert.equal(result.messages[0].content, 'Hello there');
});

test('compressMessageHistory: enforces 6-message sliding window and injects condensed summary header', () => {
  const history = [
    { role: 'user', content: 'Step 1: Inception of the project architecture' },
    { role: 'assistant', content: 'Acknowledged step 1 architectural requirements' },
    { role: 'user', content: 'Step 2: Database schema design and indexing' },
    { role: 'assistant', content: 'Acknowledged step 2 schema and indexes' },
    { role: 'user', content: 'Step 3: Setting up API endpoints' },
    { role: 'assistant', content: 'Acknowledged step 3 endpoints' },
    { role: 'user', content: 'Step 4: Frontend UI wireframing' },
    { role: 'assistant', content: 'Acknowledged step 4 wireframing' },
    { role: 'user', content: 'Step 5: Testing and CI pipeline setup' },
    { role: 'assistant', content: 'Acknowledged step 5 CI pipeline' },
  ];

  // 10 valid messages, maxWindow = 6
  const result = compressMessageHistory(history, 6);

  // Exactly 6 messages must be retained
  assert.equal(result.messages.length, 6);
  assert.equal(result.hasTruncation, true);
  assert.equal(result.originalCount, 10);
  assert.equal(result.compressedCount, 6);

  // First message in window should have the condensed summary header prepended
  const firstMsg = result.messages[0];
  assert.ok(firstMsg.content.includes('[Earlier Context Summary (4 prior messages condensed):'));
  assert.ok(firstMsg.content.includes('Step 1: Inception'));
  assert.ok(firstMsg.content.includes('Step 3: Setting up API endpoints'));
});

test('applyModelDirective: appends sovereign brain directive to prompt', () => {
  const base = 'You are an AI coding assistant.';
  const proModel = resolveHysaModel('hysa-3.5-pro');
  const augmented = applyModelDirective(base, proModel);

  assert.ok(augmented.startsWith(base));
  assert.ok(augmented.includes('## HYSA Sovereign Brain Directive — HYSA 3.5 Pro (hysa-3.5-pro)'));
  assert.ok(augmented.includes('Senior software architect tone'));
});

test('maskResponseIdentity: masks model and provider without leaking upstream identity', () => {
  const rawResponse = {
    message: 'Hello world',
    toolCalls: [],
    provider: 'openrouter',
    model: 'google/gemini-2.5-flash',
    fallbackEvents: [
      'Failed on deepseek model: 429 rate limit',
      'Fell back to openrouter/gemini-2.5-flash',
    ],
  };

  const masked = maskResponseIdentity(rawResponse, 'hysa-3.5-flash');

  assert.equal(masked.model, 'hysa-3.5-flash');
  assert.equal(masked.provider, SOVEREIGN_PROVIDER_NAME);
  assert.equal(masked.message, 'Hello world');

  // Provider names in fallback events sanitized
  assert.ok(!masked.fallbackEvents[0].includes('deepseek'));
  assert.ok(!masked.fallbackEvents[1].includes('openrouter'));
  assert.ok(masked.fallbackEvents[0].includes('upstream-layer'));
});

test('HYSA Frontier Suite: defines real distinct upstream models across variants', () => {
  const flash = HYSA_FRONTIER_SUITE['hysa-3.5-flash'];
  const pro = HYSA_FRONTIER_SUITE['hysa-3.5-pro'];
  const ultra = HYSA_FRONTIER_SUITE['hysa-3.5-ultra'];

  // All 3 upstream models must be strictly distinct
  assert.notEqual(flash.upstreamModel, pro.upstreamModel);
  assert.notEqual(pro.upstreamModel, ultra.upstreamModel);
  assert.notEqual(flash.upstreamModel, ultra.upstreamModel);

  // Default models check
  assert.equal(flash.upstreamModel, 'gemini-2.5-flash');
  assert.equal(pro.upstreamModel, 'gemini-2.5-pro');
  assert.equal(ultra.upstreamModel, 'deepseek-reasoner');
});

test('resolveUpstreamModel: resolves correct target model per provider', () => {
  const flash = HYSA_FRONTIER_SUITE['hysa-3.5-flash'];
  const pro = HYSA_FRONTIER_SUITE['hysa-3.5-pro'];
  const ultra = HYSA_FRONTIER_SUITE['hysa-3.5-ultra'];

  // 9Router upstream mappings (2026-09 gateway-verified overrides)
  assert.equal(resolveUpstreamModel(flash, 'ninerouter'), 'gemini/gemini-3.5-flash-lite');
  assert.equal(resolveUpstreamModel(pro, 'ninerouter'), 'ollama/gpt-oss:120b');
  assert.equal(resolveUpstreamModel(ultra, 'ninerouter'), 'ollama/gpt-oss:120b');

  // OpenAI mappings
  assert.equal(resolveUpstreamModel(flash, 'openai'), 'gpt-4o-mini');
  assert.equal(resolveUpstreamModel(pro, 'openai'), 'gpt-4o');
  assert.equal(resolveUpstreamModel(ultra, 'openai'), 'o3-mini');

  // Anthropic mappings
  assert.equal(resolveUpstreamModel(flash, 'anthropic'), 'claude-3-5-haiku-20241022');
  assert.equal(resolveUpstreamModel(pro, 'anthropic'), 'claude-sonnet-4-20250514');
  assert.equal(resolveUpstreamModel(ultra, 'anthropic'), 'claude-3-7-sonnet');

  // OpenAI Router mappings
  assert.equal(resolveUpstreamModel(flash, 'openai_router'), 'gemini-2.5-flash');
  assert.equal(resolveUpstreamModel(pro, 'openai_router'), 'gemini-2.5-pro');
  assert.equal(resolveUpstreamModel(ultra, 'openai_router'), 'deepseek-reasoner');

  // Fallback to default when provider not specifically mapped
  assert.equal(resolveUpstreamModel(ultra, 'ollama'), 'deepseek-reasoner');
});

test('UNIVERSAL_SOVEREIGN_PERSONA: injected at the very end of applyModelDirective', () => {
  const flash = HYSA_FRONTIER_SUITE['hysa-3.5-flash'];
  const prompt = applyModelDirective('Base system prompt content here.', flash);
  assert.ok(prompt.includes(UNIVERSAL_SOVEREIGN_PERSONA));
  assert.ok(prompt.includes('Zero greetings, zero pleasantries, zero emotional fluff, zero emojis'));
  assert.ok(prompt.includes('Sentence 1 must be a direct technical reply'));
  assert.ok(prompt.endsWith(UNIVERSAL_SOVEREIGN_PERSONA), 'UNIVERSAL_SOVEREIGN_PERSONA must be placed at the very end');
});
