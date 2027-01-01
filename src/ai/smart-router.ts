import type { AIClient, Message, AIResponse, StreamEvent } from './types.js';
import type { ProviderType, HysaConfig } from '../config/keys.js';
import { PROVIDER_DEFAULTS, PROVIDER_TIERS, isLocalFallbackEnabled } from '../config/keys.js';
import { createSingleClient } from './client-factory.js';
import {
  addFallbackEvent,
  clearFallbackEvents,
  clearRequestSkips,
  getFallbackEvents,
  getHealthRecord,
  getProviderBackoffSeconds,
  getProviderCooldownRemaining,
  isOnCooldown,
  isProviderOnCooldown,
  isUnhealthy,
  markHealth,
  markModelCooldown,
  markProviderCooldown,
  setLastFallbackUsed,
  setLastSuccessfulProvider,
  recordRequestLatency,
  recordErrorAnalytics,
  recordRecoverySuccess,
  recordStreamInterruption,
} from './model-health.js';
import type { ErrorCategory } from './model-health.js';
import { classifyTask, isArabicText } from './task-classifier.js';
import type { TaskKind } from './task-classifier.js';
import { getCandidatesForTask, getSkippedProviderReasons } from './model-registry.js';
import { listOllamaModels } from './ollama.js';
import {
  getBestProviderForTask,
  providerModelHasActiveCredentials,
  getRetryAfterSeconds,
  isRateLimitError,
  isTimeoutError,
} from './provider-policy.js';
import type { RuntimeProviderModels } from './provider-policy.js';
import { logProviderSuccess, logProviderFailure } from '../brain/graph-store.js';
import { hasVisionCapability } from './provider-capabilities.js';
import { getProviderTimeoutForTask } from './timeout-utils.js';
import {
  classifyNinerouterFailure,
  extractNinerouterErrorDetails,
  hydrateNinerouterConfig,
  ninerouterProbeStatusToErrorCategory,
} from './ninerouter.js';

const LOG = '[SmartRouter]';
const ATTEMPT_TIMEOUT_MS = 25000;
const MAX_TOTAL_TIME_MS = 120000;

const RACE_MODE_ENABLED = process.env.HYSA_RACE_MODE === 'true';
const LOCAL_TIMEOUT_MS = 15000;
const PROVIDER_FAILURE_COOLDOWN_THRESHOLD = 3;
const ALL_PROVIDERS_UNAVAILABLE_MESSAGE = 'All currently configured providers are temporarily unavailable or rate-limited.';

let requestCounter = 0;

function getEnvInt(key: string, defaultVal: number): number {
  const v = process.env[key];
  if (v) {
    const n = parseInt(v, 10);
    if (!isNaN(n) && n > 0) return n;
  }
  return defaultVal;
}

let lastTaskKind: TaskKind = 'unknown';

function getAttemptTimeout(provider: string): number {
  const tier = PROVIDER_TIERS[provider as ProviderType];
  if (tier === 'local_free') return LOCAL_TIMEOUT_MS;
  const envTimeout = getEnvInt('HYSA_CHAT_TIMEOUT_MS', 0);
  if (envTimeout > 0) return envTimeout;
  return getProviderTimeoutForTask(provider, lastTaskKind);
}

function buildRateLimitBackoffMessage(label: string, cooldownSec: number): string {
  return `${label} is rate-limited. HYSA paused automatic retries for ${cooldownSec} seconds to avoid sending more requests. Please try again after the cooldown, or switch to another connected provider.`;
}

function validateProviderConsistency(provider: string, model: string, taskKind?: string): boolean {
  console.log('[provider] selected provider:', provider);
  console.log('[provider] routed model:', model);
  if (taskKind === 'image_vision' && !hasVisionCapability(provider, model)) {
    console.log('[provider] MISMATCH: text-only model selected for vision task');
    return false;
  }
  return true;
}

function prioritizeFrontierCandidates(cands: RouterCandidate[]): RouterCandidate[] {
  const isFlashLite = (c: RouterCandidate) => c.model.includes('flash-lite');
  const nonFlashLite = cands.filter(c => !isFlashLite(c));
  const flashLite = cands.filter(c => isFlashLite(c));
  if (nonFlashLite.length > 0) {
    return [...nonFlashLite, ...flashLite];
  }
  return cands;
}

export function createSmartRouter(config: HysaConfig, _signal?: AbortSignal): AIClient {
  const debug = !!config.debug;
  const isWeb = !!process.env.HYSA_WEB_MODE || false;

  function getMaxAttempts(): number {
    if (isWeb) return getEnvInt('HYSA_WEB_MODEL_MAX_ATTEMPTS', 6);
    return getEnvInt('HYSA_MODEL_MAX_ATTEMPTS', 6);
  }

  const router: AIClient = {
    async sendMessage(messages: Message[], systemPrompt: string, signal?: AbortSignal): Promise<AIResponse> {
      const reqId = ++requestCounter;
      const startTime = Date.now();
      clearRequestSkips();
      clearFallbackEvents();

      const lastUser = [...messages].reverse().find(m => m.role === 'user');
      const lastText = typeof lastUser?.content === 'string' ? lastUser.content : '';

      // ── Classify task ──
      const taskKind: TaskKind = classifyTask(messages);
      lastTaskKind = taskKind;
      if (debug) console.log(`${LOG}[req:${reqId}] Task: ${taskKind}`);

      // ── Browser / skill tasks — no model call ──
      if (taskKind === 'browser_task') {
        return { message: 'Use /browser commands to control the browser.', toolCalls: [] };
      }
      if (taskKind === 'skill_task') {
        return { message: 'Use @skill or /skill to load a specialized skill.', toolCalls: [] };
      }

      // ── Build candidate list ──
      const runtimeModels = await getRuntimeProviderModels(config, taskKind);
      const healthChecker = { isOnCooldown, isUnhealthy, isProviderOnCooldown };
      const candidates = getCandidatesForTask(taskKind, config, healthChecker, runtimeModels);
      const maxAttempts = getMaxAttempts();
      const taskRoutedCandidates = applyTaskBasedRouting(candidates, taskKind, lastText, config, runtimeModels);
      const attempts = buildAttemptPlan(taskRoutedCandidates, taskKind, maxAttempts);
      const bestProvider = getBestProviderForTask(taskKind, config, runtimeModels);

      if (debug) {
        console.log(`${LOG}[req:${reqId}] Best provider for ${taskKind}: ${bestProvider ?? 'none'}`);
        console.log(`${LOG}[req:${reqId}] Smart router candidates (planned ${attempts.length}/${candidates.length}, max ${maxAttempts}):`);
        for (let i = 0; i < candidates.length; i++) {
          const c = candidates[i];
          const marker = i < maxAttempts ? '→' : ' ';
          console.log(`  ${marker} ${i + 1}. ${c.label} (${c.priority})`);
        }
        const skipped = getSkippedProviderReasons(config);
        if (skipped.length > 0) {
          console.log(`  Skipped providers:`);
          for (const s of skipped) {
            console.log(`  - ${s.provider} — ${s.reason}`);
          }
        }
      }

      // ── Force configured model as first attempt ──
      if (config.currentProvider && config.currentModel && providerModelHasActiveCredentials(config.currentProvider, config.currentModel, config)) {
        const cfgIdx = attempts.findIndex(c => c.provider === config.currentProvider && c.model === config.currentModel);
        if (cfgIdx > 0) {
          const [configured] = attempts.splice(cfgIdx, 1);
          attempts.unshift(configured);
        } else if (cfgIdx === -1) {
          attempts.unshift({
            provider: config.currentProvider,
            model: config.currentModel,
            label: `${PROVIDER_DEFAULTS[config.currentProvider]?.label || config.currentProvider} / ${config.currentModel}`,
            priority: 'stronger',
          });
        }
      }

      // If official HYSA model is active, do not allow flash-lite fallback ahead of healthy endpoints
      if (config.hysaModel?.startsWith('hysa-') && attempts.length > 1) {
        const [first, ...rest] = attempts;
        attempts.splice(0, attempts.length, first, ...prioritizeFrontierCandidates(rest));
      }

      // ── Race Mode: dispatch to 9router AND top non-9router simultaneously ──
      if (RACE_MODE_ENABLED && attempts.length >= 2) {
        const nrIdx = attempts.findIndex(c => c.provider === 'ninerouter');
        const otherIdx = attempts.findIndex(c => c.provider !== 'ninerouter');
        if (nrIdx >= 0 && otherIdx >= 0) {
          const nrCandidate = attempts[nrIdx];
          const otherCandidate = attempts[otherIdx];
          if (debug) console.log(`${LOG}[req:${reqId}] Race Mode: racing 9Router (${nrCandidate.model}) vs ${otherCandidate.label}`);
          const raceResult = await tryRaceMode(
            nrCandidate, otherCandidate, config, messages, systemPrompt, signal, taskKind, debug,
          );
          if (raceResult) {
            return raceResult;
          }
          if (debug) console.log(`${LOG}[req:${reqId}] Race Mode: both failed, falling through to normal attempt loop`);
        }
      }

      // ── Try candidates ──
      if (attempts.length === 0) {
        const localHint = isLocalFallbackEnabled(config)
          ? 'Local fallback is enabled, but no local chat-capable model is currently usable.'
          : 'Local fallback is disabled. To enable it, set HYSA_ENABLE_LOCAL_FALLBACK=true.';
        throw new Error(`${ALL_PROVIDERS_UNAVAILABLE_MESSAGE} ${localHint}`);
      }

      let lastError: Error | null = null;
      const providerStats = new Map<string, ProviderAttemptStats>();
      const providerTargets = countProviderTargets(attempts);
      const skippedProviders = new Set<string>();
      let ninerouterModelFailures = 0;

      for (let i = 0; i < attempts.length; i++) {
        const c = attempts[i];

        if (c.provider !== 'ninerouter' && isProviderOnCooldown(c.provider)) {
          if (!skippedProviders.has(c.provider)) {
            skippedProviders.add(c.provider);
            const remaining = Math.ceil(getProviderCooldownRemaining(c.provider) / 1000);
            addFallbackEvent(c.provider, '', `Skipped ${c.provider}: provider cooldown ${remaining}s`);
            if (debug) console.log(`${LOG}[req:${reqId}] Skipping ${c.provider}: provider cooldown ${remaining}s`);
          }
          continue;
        }

        const timeoutMs = getAttemptTimeout(c.provider);
        const attemptLabel = `Attempt ${i + 1}/${attempts.length}`;

        if (c.provider === 'ninerouter') {
          const msg = ninerouterModelFailures > 0
            ? `trying next 9Router model: ${c.model}`
            : `trying 9Router model: ${c.model}`;
          if (ninerouterModelFailures > 0) addFallbackEvent(c.provider, c.model, `Trying next 9Router model: ${c.model}`);
          if (debug) console.log(`${LOG}[req:${reqId}] ${msg}`);
        }

        if (debug) {
          console.log(`${LOG}[req:${reqId}] ${attemptLabel}: ${c.label} (timeout: ${timeoutMs / 1000}s)`);
          const healthRecord = getHealthRecord(c.provider, c.model);
          console.log(`[router] candidate ${i + 1} - health: ${healthRecord?.status ?? 'unknown'}`);
        } else {
          console.log(`  Smart: Trying ${c.label}...`);
        }

        validateProviderConsistency(c.provider, c.model, taskKind);
        
        // Request tracing
        console.log('[provider] selected provider:', c.provider);
        console.log('[provider] actual upstream provider:', c.provider);
        console.log('[provider] routed model:', c.model);
        console.log('[provider] payload type: text');
        console.log('[provider] capability type:', hasVisionCapability(c.provider, c.model) ? 'vision' : 'text-only');

        const client = createSingleClient(
          c.provider as ProviderType,
          c.model,
          config.apiKeys,
          config.ollamaBaseUrl,
          config.localOpenAiBaseUrl,
          config.localOpenAiModel,
          config,
        );

        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), timeoutMs);
        if (signal) {
          signal.addEventListener('abort', () => { clearTimeout(timer); ac.abort(); }, { once: true });
        }

        try {
          const attemptStart = Date.now();
          addFallbackEvent(c.provider, c.model, `Trying ${c.label}...`);
          const result = await client.sendMessage(messages, systemPrompt, ac.signal);
          clearTimeout(timer);

          if (!result.message?.trim() && (!result.toolCalls || result.toolCalls.length === 0)) {
            throw new Error(`${c.label} returned an empty response.`);
          }

          const duration = Date.now() - attemptStart;
          markHealth(c.provider, c.model, 'healthy', 'success', 'unknown', duration);
          logProviderSuccess(c.provider, c.model).catch(() => {});
          setLastSuccessfulProvider(c.provider, c.model);
          if (c.provider === 'ninerouter' && ninerouterModelFailures > 0) {
            addFallbackEvent(c.provider, c.model, `selected 9Router fallback model: ${c.model}`);
            if (debug) console.log(`${LOG}[req:${reqId}] selected 9Router fallback model: ${c.model}`);
          }
          if (c.provider !== config.currentProvider || c.model !== config.currentModel || i > 0) {
            setLastFallbackUsed(c.label);
            addFallbackEvent(c.provider, c.model, `Fallback: ${c.label}`);
            addFallbackEvent(c.provider, c.model, `Switched to ${c.label}`);
            if (debug) console.log(`${LOG}[req:${reqId}] Fallback: ${c.label}`);
          }

          if (debug) {
            console.log(`${LOG}[req:${reqId}] ✅ ${c.label} succeeded in ${(duration / 1000).toFixed(1)}s`);
          } else {
            console.log(`  ✅ ${c.label} — ${(duration / 1000).toFixed(1)}s`);
          }
          return {
            ...result,
            provider: PROVIDER_DEFAULTS[c.provider as ProviderType]?.label || c.provider,
            model: c.model,
            fallbackEvents: getFallbackEvents().map(e => e.reason),
          };
        } catch (err: unknown) {
          clearTimeout(timer);
          lastError = err as Error;
          const errMsg = lastError.message || '';
          const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

          const cat = categorizeProviderError(c.provider, err);
          const retryAfter = getRetryAfterSeconds(err);
          const cooldownSec = cat === 'rate_limit'
            ? getProviderBackoffSeconds(c.provider, retryAfter)
            : retryAfter ?? getCooldownSeconds(cat);

          if (c.provider === 'ninerouter') {
            ninerouterModelFailures += 1;
            logNinerouterFailure(reqId, c.model, err, cat, debug);
            addFallbackEvent(c.provider, c.model, `9Router model failed: ${cat}`);
          }

          markHealth(c.provider, c.model, 'unhealthy', errMsg, cat);
          logProviderFailure(c.provider, c.model, errMsg).catch(() => {});
          if (cat === 'rate_limit' || cat === 'timeout' || cat === 'quota') {
            markModelCooldown(c.provider, c.model, errMsg, cooldownSec, cat);
          }
          if (cat === 'invalid_key') {
            const reason = `${c.provider} API key is invalid or missing; skipping provider`;
            markProviderCooldown(c.provider, reason, 300, cat);
            addFallbackEvent(c.provider, '', reason);
            if (!debug) console.log(`  ${c.provider} API key invalid. Skipping provider.`);
          }
          if (cat === 'rate_limit') {
            if (c.provider !== 'ninerouter') {
              const reason = `${c.provider} rate-limited on ${c.model}; provider backoff active`;
              markProviderCooldown(c.provider, reason, cooldownSec, cat);
              addFallbackEvent(c.provider, '', reason);
            }
            if (debug) console.log(`${LOG}[req:${reqId}] ${c.label} rate-limited; trying next fallback candidate.`);
          }
          const providerCooldownReason = recordProviderFailure(providerStats, c.provider, cat, providerTargets.get(c.provider) ?? 1);
          if (providerCooldownReason && c.provider !== 'ninerouter') {
            markProviderCooldown(c.provider, providerCooldownReason, Math.max(cooldownSec, 120), cat);
            addFallbackEvent(c.provider, '', providerCooldownReason);
            if (!debug) {
              console.log(`  ${c.provider} is under pressure. Trying another provider...`);
            }
          }
          addFallbackEvent(c.provider, c.model, `${c.label} — ${cat} (cooldown ${cooldownSec}s)`);

          if (debug) {
            console.log(`${LOG}[req:${reqId}] ❌ ${c.label} — ${cat} after ${elapsed}s`);
            console.log(`  ${errMsg.slice(0, 200)}`);
          } else {
            console.log(`  ${c.label} — ${cat}. Cooldown ${cooldownSec}s.`);
          }

          if (Date.now() - startTime >= MAX_TOTAL_TIME_MS) {
            break;
          }
        }
      }

      // ── All attempts exhausted ──
      const totalElapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      const fbEvents = getFallbackEvents();

      // Vision-specific error
      if (taskKind === 'image_vision') {
        const visionHint = 'Could not analyze the image because all vision-capable models are unavailable, rate-limited, or quota-exhausted. Try again later, or configure a vision-capable provider (Gemini, OpenRouter Vision, OpenAI, or Anthropic).';
        throw new Error(`${visionHint} Tried ${attempts.length} vision model(s) after ${totalElapsed}s.`);
      }

      if (debug && fbEvents.length > 0) {
        console.log(`${LOG}[req:${reqId}] All ${attempts.length} attempts failed after ${totalElapsed}s. Tried:`);
        for (const e of fbEvents) {
          console.log(`  ${e.reason}`);
        }
      }

      // Build friendly error based on which providers were tried
      const triedRouter = attempts.some(a => a.provider === 'openai_router');
      const triedNinerouter = attempts.some(a => a.provider === 'ninerouter');
      const triedOllama = attempts.some(a => a.provider === 'ollama');
      const routerStats = providerStats.get('openai_router');
      const routerPressure = !!routerStats && routerStats.failures.length > 0 && routerStats.failures.every(f => f === 'rate_limit' || f === 'timeout' || f === 'quota');

      if (triedRouter && routerPressure && !triedOllama && !triedNinerouter) {
        const localHint = isLocalFallbackEnabled(config)
          ? 'Local fallback is enabled, but Ollama was not usable. Start Ollama, pull a chat-capable model, or wait for cooldowns.'
          : 'Local fallback is disabled. To enable it, set HYSA_ENABLE_LOCAL_FALLBACK=true.';
        throw new Error(`${ALL_PROVIDERS_UNAVAILABLE_MESSAGE} ${localHint}`);
      }
      if (triedRouter && routerPressure && triedOllama) {
        throw new Error(`OpenAI Router is rate-limited, so HYSA switched to Ollama. Ollama was reachable, but the local model attempt failed: ${lastError?.message || 'no local chat-capable model responded'}. Pull a chat-capable coding model with "ollama pull qwen2.5-coder:1.5b", run hysa config, or wait for router cooldowns.`);
      }

      const detail = lastError?.message ? ` Last error: ${lastError.message}` : '';
      throw new Error(`${ALL_PROVIDERS_UNAVAILABLE_MESSAGE} Tried ${attempts.length} planned model(s) after ${totalElapsed}s.${detail}`);
    },

    async sendMessageStream(messages: Message[], systemPrompt: string, onEvent: (event: StreamEvent) => void, signal?: AbortSignal): Promise<AIResponse> {
      // For streaming, use a simpler approach: try first candidate with streaming
      const reqId = ++requestCounter;
      const startTime = Date.now();
      clearRequestSkips();
      clearFallbackEvents();

      const lastUser = [...messages].reverse().find(m => m.role === 'user');
      const lastText = typeof lastUser?.content === 'string' ? lastUser.content : '';

      const taskKind: TaskKind = classifyTask(messages);
      lastTaskKind = taskKind;
      if (debug) console.log(`${LOG}[req:${reqId}] Stream task: ${taskKind}`);

      if (taskKind === 'browser_task' || taskKind === 'skill_task') {
        const msg = taskKind === 'browser_task'
          ? 'Use /browser commands to control the browser.'
          : 'Use @skill or /skill to load a specialized skill.';
        onEvent({ type: 'token', text: msg });
        onEvent({ type: 'done', fullText: msg, toolCalls: [] });
        return { message: msg, toolCalls: [] };
      }

      const runtimeModels = await getRuntimeProviderModels(config, taskKind);
      const healthChecker = { isOnCooldown, isUnhealthy, isProviderOnCooldown };
      const rawCandidates = getCandidatesForTask(taskKind, config, healthChecker, runtimeModels);
      const routedCandidates = applyTaskBasedRouting(rawCandidates, taskKind, lastText, config, runtimeModels);
      const candidates = buildAttemptPlan(routedCandidates, taskKind, getMaxAttempts());
      // ── Force configured model as first candidate ──
      if (config.currentProvider && config.currentModel && providerModelHasActiveCredentials(config.currentProvider, config.currentModel, config)) {
        const cfgIdx = candidates.findIndex(c => c.provider === config.currentProvider && c.model === config.currentModel);
        if (cfgIdx > 0) {
          const [configured] = candidates.splice(cfgIdx, 1);
          candidates.unshift(configured);
        } else if (cfgIdx === -1) {
          candidates.unshift({
            provider: config.currentProvider,
            model: config.currentModel,
            label: `${PROVIDER_DEFAULTS[config.currentProvider]?.label || config.currentProvider} / ${config.currentModel}`,
            priority: 'stronger',
          });
        }
      }

      // If official HYSA model is active, do not allow flash-lite fallback ahead of healthy endpoints
      if (config.hysaModel?.startsWith('hysa-') && candidates.length > 1) {
        const [first, ...rest] = candidates;
        candidates.splice(0, candidates.length, first, ...prioritizeFrontierCandidates(rest));
      }
      if (candidates.length === 0) {
        const localHint = isLocalFallbackEnabled(config)
          ? 'Local fallback is enabled, but no local chat-capable model is currently usable.'
          : 'Local fallback is disabled. To enable it, set HYSA_ENABLE_LOCAL_FALLBACK=true.';
        const msg = `${ALL_PROVIDERS_UNAVAILABLE_MESSAGE} ${localHint}`;
        onEvent({ type: 'token', text: msg });
        onEvent({ type: 'done', fullText: msg, toolCalls: [] });
        return { message: msg, toolCalls: [] };
      }

      // Try first candidate with streaming
      const first = candidates[0];
      const timeoutMs = getAttemptTimeout(first.provider);

      if (debug) {
        console.log(`${LOG}[req:${reqId}] Stream: ${first.label}`);
      }

      validateProviderConsistency(first.provider, first.model, taskKind);
      const client = createSingleClient(
        first.provider as ProviderType,
        first.model,
        config.apiKeys,
        config.ollamaBaseUrl,
        config.localOpenAiBaseUrl,
        config.localOpenAiModel,
        config,
      );

      if (client.sendMessageStream) {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), timeoutMs);
        if (signal) {
          signal.addEventListener('abort', () => { clearTimeout(timer); ac.abort(); }, { once: true });
        }

        let contentStarted = false;
        let partialTokens = '';

        // Request tracing and validation before streaming
        console.log('[provider] selected provider:', first.provider);
        console.log('[provider] actual upstream provider:', first.provider);
        console.log('[provider] routed model:', first.model);
        console.log('[provider] payload type: stream');
        console.log('[provider] capability type:', hasVisionCapability(first.provider, first.model) ? 'vision' : 'text-only');
        if (taskKind === 'image_vision' && !hasVisionCapability(first.provider, first.model)) {
          console.log('[provider] MISMATCH: text-only model for vision stream');
          throw new Error(`Provider/model mismatch: ${first.provider}/${first.model} is text-only but task is image_vision`);
        }

        try {
          addFallbackEvent(first.provider, first.model, `Streaming ${first.label}...`);
          const result = await client.sendMessageStream(messages, systemPrompt, (event) => {
            if (event.type === 'token') {
              contentStarted = true;
              partialTokens += event.text;
            }
            onEvent(event);
          }, ac.signal);
          clearTimeout(timer);
          const duration = Date.now() - startTime;
          markHealth(first.provider, first.model, 'healthy', 'success', 'unknown', duration);
          logProviderSuccess(first.provider, first.model).catch(() => {});
          setLastSuccessfulProvider(first.provider, first.model);
          recordRequestLatency(first.provider, first.model, duration);
          return {
            ...result,
            provider: PROVIDER_DEFAULTS[first.provider as ProviderType]?.label || first.provider,
            model: first.model,
            fallbackEvents: getFallbackEvents().map(e => e.reason),
          };
        } catch (err) {
          clearTimeout(timer);
          const errMsg = (err as Error).message || '';
          const cat = categorizeProviderError(first.provider, err);
          const retryAfter = getRetryAfterSeconds(err);
          const cooldownSec = retryAfter ?? getCooldownSeconds(cat);
          if (first.provider === 'ninerouter') {
            logNinerouterFailure(reqId, first.model, err, cat, debug);
            addFallbackEvent(first.provider, first.model, `9Router model failed: ${cat}`);
          }
          markHealth(first.provider, first.model, 'unhealthy', errMsg, cat);
          logProviderFailure(first.provider, first.model, errMsg).catch(() => {});
          recordErrorAnalytics(first.provider, first.model, cat);

          const isTimeout = cat === 'timeout';

          if (cat === 'rate_limit' || cat === 'timeout' || cat === 'quota') {
            markModelCooldown(first.provider, first.model, errMsg, cooldownSec, cat);
          }
          addFallbackEvent(first.provider, first.model, `Stream ${first.label} - ${cat}`);

          if (contentStarted) {
            recordStreamInterruption(first.provider, first.model);
            if (isTimeout && partialTokens.length > 20) {
              // ── Partial recovery: preserve partial output, fallback with context ──
              const partialResponse: AIResponse = {
                message: partialTokens,
                toolCalls: [],
              };
              const continuationMsg = `[Previous response was interrupted after generating partial content. Continuing with fallback provider.]
Previous partial response: ${partialTokens.slice(0, 500)}`;
              const continuedMessages = [...messages, { role: 'assistant' as const, content: continuationMsg }];

              const fallbackResult = await this.sendMessage(continuedMessages as any, systemPrompt, signal);
              if (fallbackResult.message) {
                recordRecoverySuccess(first.provider, first.model);
                if (debug) console.log(`${LOG}[req:${reqId}] Partial recovery succeeded via fallback`);
                onEvent({ type: 'token', text: `\n\n[Partial recovery: ${first.provider} timed out, continuing with fallback]\n\n` });
                onEvent({ type: 'token', text: fallbackResult.message });
                onEvent({ type: 'done', fullText: partialTokens + '\n\n[continued below]\n\n' + fallbackResult.message, toolCalls: fallbackResult.toolCalls, provider: fallbackResult.provider, model: fallbackResult.model, fallbackEvents: fallbackResult.fallbackEvents });
                return {
                  message: partialTokens + '\n\n[continued]\n\n' + fallbackResult.message,
                  toolCalls: fallbackResult.toolCalls,
                  provider: fallbackResult.provider,
                  model: fallbackResult.model,
                  fallbackEvents: fallbackResult.fallbackEvents,
                };
              }
            }
            // Content too short or non-timeout — rethrow
            throw err;
          }

          if (cat === 'rate_limit' && first.provider !== 'ninerouter') {
            markProviderCooldown(first.provider, `${first.provider} streaming failed with rate_limit; switching providers on the next request`, Math.max(cooldownSec, 120), cat);
          }
          if (cat === 'invalid_key') {
            // Missing/invalid key (e.g. openai_router 401 Missing API key): cooldown immediately, no same-model retry.
            markModelCooldown(first.provider, first.model, errMsg, cooldownSec, cat);
            if (first.provider !== 'ninerouter') {
              markProviderCooldown(first.provider, `${first.provider} API key is invalid or missing; skipping provider`, Math.max(cooldownSec, 300), cat);
            }
            addFallbackEvent(first.provider, '', `${first.provider} invalid key; provider cooldown active`);
            console.log(`  ${first.label} invalid key. Skipping same-model retry; provider cooldown active.`);
          } else {
          console.log(`  Stream ${first.label} failed (${cat}). Retrying same model non-stream...`);

          // Retry the SAME model non-stream before trying other models/fallbacks
          const sameModelClient = createSingleClient(
            first.provider as ProviderType,
            first.model,
            config.apiKeys,
            config.ollamaBaseUrl,
            config.localOpenAiBaseUrl,
            config.localOpenAiModel,
            config,
          );
          try {
            const nonStreamResult = await sameModelClient.sendMessage(messages, systemPrompt, signal);
            if (nonStreamResult.message?.trim() || (nonStreamResult.toolCalls && nonStreamResult.toolCalls.length > 0)) {
              const duration = Date.now() - startTime;
              markHealth(first.provider, first.model, 'healthy', 'success', 'unknown', duration);
              logProviderSuccess(first.provider, first.model).catch(() => {});
              setLastSuccessfulProvider(first.provider, first.model);
              addFallbackEvent(first.provider, first.model, `Non-stream retry of ${first.label} succeeded`);
              console.log(`  ✅ ${first.label} non-stream retry succeeded in ${(duration / 1000).toFixed(1)}s`);
              if (nonStreamResult.message) {
                onEvent({ type: 'token', text: nonStreamResult.message });
              }
              onEvent({ type: 'done', fullText: nonStreamResult.message, toolCalls: nonStreamResult.toolCalls, provider: first.provider, model: first.model, fallbackEvents: getFallbackEvents().map(e => e.reason) });
              return {
                ...nonStreamResult,
                provider: PROVIDER_DEFAULTS[first.provider as ProviderType]?.label || first.provider,
                model: first.model,
                fallbackEvents: getFallbackEvents().map(e => e.reason),
              };
            }
          } catch (nsErr) {
            const nsMsg = (nsErr as Error).message || '';
            console.log(`  Non-stream retry of ${first.label} also failed: ${nsMsg.slice(0, 200)}`);
          }
          }
        }
      }

      // Fall back to non-streaming router
      const result = await this.sendMessage(messages, systemPrompt, signal);
      if (result.message) {
        onEvent({ type: 'token', text: result.message });
      }
      onEvent({ type: 'done', fullText: result.message, toolCalls: result.toolCalls, provider: result.provider, model: result.model, fallbackEvents: result.fallbackEvents });
      return result;
    },
  };

  return router;
}

type RouterCandidate = { provider: string; model: string; label: string; priority: string };

interface ProviderAttemptStats {
  attempts: number;
  failures: ErrorCategory[];
}

async function tryRaceMode(
  nrCandidate: RouterCandidate,
  otherCandidate: RouterCandidate,
  config: HysaConfig,
  messages: Message[],
  systemPrompt: string,
  signal: AbortSignal | undefined,
  taskKind: TaskKind,
  debug: boolean,
): Promise<AIResponse | null> {
  const nrClient = createSingleClient(
    'ninerouter' as ProviderType,
    nrCandidate.model,
    config.apiKeys,
    config.ollamaBaseUrl,
    config.localOpenAiBaseUrl,
    config.localOpenAiModel,
    config,
  );
  const otherClient = createSingleClient(
    otherCandidate.provider as ProviderType,
    otherCandidate.model,
    config.apiKeys,
    config.ollamaBaseUrl,
    config.localOpenAiBaseUrl,
    config.localOpenAiModel,
    config,
  );

  const nrTimeout = getAttemptTimeout(nrCandidate.provider);
  const otherTimeout = getAttemptTimeout(otherCandidate.provider);

  const result = await Promise.race([
    (async () => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), nrTimeout);
      if (signal) signal.addEventListener('abort', () => { clearTimeout(timer); ac.abort(); }, { once: true });
      try {
        const nrResult = await nrClient.sendMessage(messages, systemPrompt, ac.signal);
        clearTimeout(timer);
        if (nrResult.message?.trim() || (nrResult.toolCalls && nrResult.toolCalls.length > 0)) {
          const duration = 0;
          markHealth('ninerouter', nrCandidate.model, 'healthy', 'success', 'unknown', duration);
          logProviderSuccess('ninerouter', nrCandidate.model).catch(() => {});
          setLastSuccessfulProvider('ninerouter', nrCandidate.model);
          addFallbackEvent('ninerouter', nrCandidate.model, 'Race Mode winner: 9Router');
          if (debug) console.log(`${LOG} Race Mode: 9Router won`);
          return {
            ...nrResult,
            provider: PROVIDER_DEFAULTS.ninerouter?.label || 'ninerouter',
            model: nrCandidate.model,
            fallbackEvents: getFallbackEvents().map(e => e.reason),
          };
        }
      } catch { clearTimeout(timer); }
      return null;
    })(),
    (async () => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), otherTimeout);
      if (signal) signal.addEventListener('abort', () => { clearTimeout(timer); ac.abort(); }, { once: true });
      try {
        const otherResult = await otherClient.sendMessage(messages, systemPrompt, ac.signal);
        clearTimeout(timer);
        if (otherResult.message?.trim() || (otherResult.toolCalls && otherResult.toolCalls.length > 0)) {
          const duration = 0;
          markHealth(otherCandidate.provider, otherCandidate.model, 'healthy', 'success', 'unknown', duration);
          logProviderSuccess(otherCandidate.provider, otherCandidate.model).catch(() => {});
          setLastSuccessfulProvider(otherCandidate.provider, otherCandidate.model);
          addFallbackEvent(otherCandidate.provider, otherCandidate.model, 'Race Mode winner: ' + otherCandidate.label);
          if (debug) console.log(`${LOG} Race Mode: ${otherCandidate.label} won`);
          setLastFallbackUsed(otherCandidate.label);
          return {
            ...otherResult,
            provider: PROVIDER_DEFAULTS[otherCandidate.provider as ProviderType]?.label || otherCandidate.provider,
            model: otherCandidate.model,
            fallbackEvents: getFallbackEvents().map(e => e.reason),
          };
        }
      } catch { clearTimeout(timer); }
      return null;
    })(),
  ]);

  if (result) return result;
  return null;
}

async function getRuntimeProviderModels(config: HysaConfig, taskKind: TaskKind): Promise<RuntimeProviderModels> {
  const runtime: RuntimeProviderModels = {};
  const nr = await hydrateNinerouterConfig(config, { includeVision: taskKind === 'image_vision' });
  if (nr?.available) {
    runtime.ninerouter = config.ninerouterModels?.length
      ? [...config.ninerouterModels]
      : dedupe([
          nr.chatModel,
          ...nr.models,
        ]);
    if (nr.visionModel || nr.visionModels.length > 0) {
      runtime.ninerouterVision = dedupe([
        ...(nr.visionModel ? [nr.visionModel] : []),
        ...nr.visionModels,
      ]);
    }
    runtime.ninerouterAutoHealthChecked = nr.autoHealthChecked;
  }

  const allowOllama = config.currentProvider === 'ollama' || isLocalFallbackEnabled(config);
  if (!allowOllama) return runtime;
  if (!config.ollamaBaseUrl || isProviderOnCooldown('ollama')) return runtime;

  try {
    runtime.ollama = [];
    const models = await listOllamaModels(config.ollamaBaseUrl, taskKind === 'simple_chat' ? 1500 : 2500);
    runtime.ollama = models;
  } catch {
    // Ollama is optional unless selected. A failed model list simply removes it from this attempt plan.
  }

  return runtime;
}

export function applyTaskBasedRouting(
  candidates: RouterCandidate[],
  taskKind: TaskKind,
  userText: string,
  config: HysaConfig,
  _runtimeModels?: RuntimeProviderModels,
): RouterCandidate[] {
  // If user selected an official HYSA frontier model, bypass task/intent hijacking completely
  const isHysa = !!config?.hysaModel?.startsWith('hysa-') || !!config?.currentModel?.startsWith('hysa-');
  if (isHysa) {
    return candidates;
  }

  const isArabic = userText.length > 0 && isArabicText(userText);
  const codeProjectTasks: TaskKind[] = ['code_edit', 'code_review', 'debugging', 'project_scan', 'coding_qa', 'long_reasoning'];
  const isCodeProjectTask = codeProjectTasks.includes(taskKind);
  const codeKeywords = /\b(code|file|files|repo|project|debug|bug|error|stack|trace|fix|edit|change|modify|implement|refactor|review|search|find|grep|read|run|test|build|compile|function|class|type|interface|component|route|api)\b/i;
  const isCodeText = isCodeProjectTask || (userText.length > 0 && codeKeywords.test(userText));

  const isGeminiCandidate = (c: RouterCandidate) => c.provider === 'ninerouter' && /gemini/i.test(c.model);

  function healthyGemini(cands: RouterCandidate[]): RouterCandidate[] {
    return cands.filter(c =>
      isGeminiCandidate(c) &&
      !isOnCooldown(c.provider, c.model) &&
      !isUnhealthy(c.provider, c.model)
    );
  }

  // 1. Arabic + non-code + not project + not vision -> prefer Gemini via 9Router
  if (isArabic && !isCodeText && taskKind !== 'image_vision') {
    const geminiCandidates = healthyGemini(candidates);
    if (geminiCandidates.length > 0) {
      console.log('Gemini selected: Arabic general question');
      const others = candidates.filter(c => !isGeminiCandidate(c));
      return [...geminiCandidates, ...others];
    }
    if (candidates.some(isGeminiCandidate)) {
      console.log('Gemini unavailable for Arabic general question (cooldown/unhealthy), using best available model');
    }
  }

  // 2. search / web_research -> prefer Gemini for summarization
  if (taskKind === 'search' || taskKind === 'web_research') {
    const geminiCandidates = healthyGemini(candidates);
    if (geminiCandidates.length > 0) {
      console.log('Gemini selected: search summarization');
      const others = candidates.filter(c => !isGeminiCandidate(c));
      return [...geminiCandidates, ...others];
    }
  }

  // 3. image_vision -> keep existing working vision route (no change)

  // 4. code / project / debug -> keep existing coding router
  if (isCodeProjectTask || isCodeText) {
    console.log('DeepSeek selected: coding/project task');
  }

  return candidates;
}

export function buildAttemptPlan(candidates: RouterCandidate[], taskKind: TaskKind, maxAttempts: number): RouterCandidate[] {
  const groups = new Map<string, RouterCandidate[]>();
  for (const candidate of candidates) {
    const group = groups.get(candidate.provider);
    if (group) group.push(candidate);
    else groups.set(candidate.provider, [candidate]);
  }

  const planned: RouterCandidate[] = [];
  const nonNinerouterLimit = Math.max(maxAttempts, taskKind === 'code_edit' || taskKind === 'debugging' || taskKind === 'code_review' ? 7 : 5);
  let nonNinerouterAttempts = 0;

  for (const [provider, group] of groups) {
    const limit = getProviderAttemptLimit(provider, taskKind);
    for (const candidate of group.slice(0, limit)) {
      if (provider !== 'ninerouter') {
        if (nonNinerouterAttempts >= nonNinerouterLimit) continue;
        nonNinerouterAttempts += 1;
      }
      planned.push(candidate);
    }
  }

  return planned;
}

function getProviderAttemptLimit(provider: string, taskKind: TaskKind): number {
  if (provider === 'ninerouter') return getEnvInt('HYSA_9ROUTER_MAX_MODEL_ATTEMPTS', 2);
  if (taskKind === 'simple_chat') return provider === 'ollama' ? 2 : 2;
  if (provider === 'openai_router' && (taskKind === 'code_edit' || taskKind === 'debugging' || taskKind === 'code_review')) return 4;
  if (provider === 'openrouter') return 3;
  return 2;
}

function countProviderTargets(candidates: RouterCandidate[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const candidate of candidates) {
    counts.set(candidate.provider, (counts.get(candidate.provider) ?? 0) + 1);
  }
  return counts;
}

function dedupe<T>(items: T[]): T[] {
  return [...new Set(items.filter(Boolean))];
}

function recordProviderFailure(
  statsByProvider: Map<string, ProviderAttemptStats>,
  provider: string,
  category: ErrorCategory,
  plannedProviderAttempts: number,
): string | null {
  const stats = statsByProvider.get(provider) ?? { attempts: 0, failures: [] };
  stats.attempts += 1;
  stats.failures.push(category);
  statsByProvider.set(provider, stats);

  const pressureFailures = stats.failures.filter(cat => cat === 'rate_limit' || cat === 'timeout' || cat === 'quota');
  const allFailuresArePressure = pressureFailures.length === stats.failures.length;
  const threshold = Math.min(plannedProviderAttempts, PROVIDER_FAILURE_COOLDOWN_THRESHOLD);
  if (stats.attempts >= threshold && allFailuresArePressure) {
    const reason = pressureFailures.some(cat => cat === 'rate_limit') ? 'rate-limited' : 'timed out';
    return `${provider} ${reason} across ${stats.attempts} model attempt(s); provider cooldown active`;
  }

  return null;
}

function categorizeProviderError(provider: string, err: unknown): ErrorCategory {
  if (provider === 'ninerouter') {
    const status = classifyNinerouterFailure(err);
    return ninerouterProbeStatusToErrorCategory(status);
  }
  const msg = (err as Error)?.message || String(err);
  return categorizeError(msg);
}

function logNinerouterFailure(reqId: number, model: string, err: unknown, category: ErrorCategory, debug: boolean): void {
  const details = extractNinerouterErrorDetails(err);
  const fields = [
    `status=${details.httpStatus ?? 'unknown'}`,
    `error.type=${details.errorType ?? 'unknown'}`,
    `error.message=${truncate(details.errorMessage ?? (err as Error)?.message ?? String(err), 300)}`,
    'provider=ninerouter',
    `model=${model}`,
    `upstream=${details.upstreamProvider ?? 'unknown'}`,
    `body=${truncate(details.rawBody ?? '', 500) || 'empty'}`,
  ];
  console.log(`${LOG}[req:${reqId}] 9Router raw failure: ${fields.join(' | ')}`);
  if (debug) console.log(`${LOG}[req:${reqId}] 9Router model failed: ${model} - ${category}`);
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

function categorizeError(msg: string): ErrorCategory {
  const lower = msg.toLowerCase();
  if (lower.includes('401') || lower.includes('unauthorized') || lower.includes('auth') || lower.includes('invalid key') || lower.includes('403')) return 'invalid_key';
  if (isRateLimitError(msg)) return 'rate_limit';
  if (lower.includes('quota') || lower.includes('402') || lower.includes('payment') || lower.includes('billing')) return 'quota';
  if (isTimeoutError(msg)) return 'timeout';
  if (lower.includes('econnrefused') || lower.includes('econnreset') || lower.includes('fetch failed') || lower.includes('network') || lower.includes('enotfound') || lower.includes('connection')) return 'network';
  if (lower.includes('404') || lower.includes('model not found') || lower.includes('does not support') || lower.includes('not support') || lower.includes('unavailable') || lower.includes('empty') || lower.includes('503')) return 'model_unavailable';
  return 'unknown';
}

function getCooldownSeconds(cat: string): number {
  switch (cat) {
    case 'timeout': return 30;
    case 'rate_limit': return 120;
    case 'model_unavailable': return 60;
    case 'network': return 20;
    case 'invalid_key': return 300;
    default: return 60;
  }
}
