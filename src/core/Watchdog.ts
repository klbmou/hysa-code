import type { ProviderType, HysaConfig } from '../config/keys.js';
import { PROVIDER_DEFAULTS, PROVIDER_TIERS } from '../config/keys.js';
import { clearCooldowns, getCooldownRemaining, getHealthRecord, getProviderCooldownRemaining, isOnCooldown, isProviderOnCooldown, isUnhealthy, markHealth } from '../ai/model-health.js';
import { providerModelHasActiveCredentials } from '../ai/provider-policy.js';
import { createSingleClient } from '../ai/client-factory.js';
import { clearNinerouterDiscoveryCache } from '../ai/ninerouter.js';

export type WatchdogOverallStatus = 'healthy' | 'degraded' | 'offline';

export interface ProviderStatus {
  provider: ProviderType;
  label: string;
  status: 'healthy' | 'unhealthy' | 'unknown' | 'recovering';
  latencyMs?: number;
  lastChecked: number;
  cooldownRemainingMs: number;
  failureCount: number;
  successCount: number;
}

export interface WatchdogStatus {
  overall: WatchdogOverallStatus;
  uptime: number;
  providers: ProviderStatus[];
  recommendedProvider: string | null;
  offlineMode: boolean;
  recoveryAttempts: number;
  lastRecoveryTime: number | null;
}

const NINEROUTER_KEEPALIVE_MS = 5000;
const _9ROUTER_FORCE_RECONNECT_ATTEMPTS = 3;

let instance: Watchdog | null = null;
let probeTimer: ReturnType<typeof setInterval> | null = null;
let recoveryTimer: ReturnType<typeof setInterval> | null = null;
let ninerouterKeepaliveTimer: ReturnType<typeof setInterval> | null = null;
let startTime = 0;
let isOffline = false;
let recoveryAttempts = 0;
let lastRecoveryTime: number | null = null;
let providerSuccessCount = new Map<string, number>();
let providerFailureCount = new Map<string, number>();
let providerLatencySum = new Map<string, number>();
let providerLatencyCount = new Map<string, number>();
let _lastNinerouterStatus: 'healthy' | 'down' | 'unknown' = 'unknown';

function getProviderList(config: HysaConfig, prioritize9Router = true): ProviderType[] {
  const all: ProviderType[] = [
    'ninerouter',
    'openai_router',
    'anthropic',
    'openai',
    'gemini',
    'openrouter',
    'groq',
    'deepseek',
    'anthropic_proxy',
    'ollama',
    'local_openai',
    'opencode_zen',
  ];
  const configured: ProviderType[] = [];
  const apiKeys = (config.apiKeys || {}) as Record<string, string>;
  for (const p of all) {
    if (p === 'ollama') continue;
    if (apiKeys[p] || p === config.currentProvider) {
      configured.push(p);
    }
  }
  if (configured.length === 0) {
    configured.push('ninerouter');
    if (!prioritize9Router) configured.push('openai_router');
  }
  if (prioritize9Router) {
    const nrIdx = configured.indexOf('ninerouter');
    if (nrIdx > 0) {
      configured.splice(nrIdx, 1);
      configured.unshift('ninerouter');
    }
  }
  return configured;
}

function recordProbeResult(provider: string, model: string, success: boolean, latencyMs?: number): void {
  const k = `${provider}/${model}`;
  if (success) {
    providerSuccessCount.set(k, (providerSuccessCount.get(k) || 0) + 1);
    if (latencyMs) {
      providerLatencySum.set(k, (providerLatencySum.get(k) || 0) + latencyMs);
      providerLatencyCount.set(k, (providerLatencyCount.get(k) || 0) + 1);
    }
  } else {
    providerFailureCount.set(k, (providerFailureCount.get(k) || 0) + 1);
  }
}

function getProbeLatency(provider: string, model: string): number | undefined {
  const k = `${provider}/${model}`;
  const sum = providerLatencySum.get(k) || 0;
  const count = providerLatencyCount.get(k) || 0;
  if (count === 0) return undefined;
  return Math.round(sum / count);
}

function getProbeSuccessRate(provider: string, model: string): number {
  const k = `${provider}/${model}`;
  const success = providerSuccessCount.get(k) || 0;
  const failure = providerFailureCount.get(k) || 0;
  const total = success + failure;
  if (total === 0) return 0;
  return success / total;
}

async function probeProvider(provider: ProviderType, model: string, config: HysaConfig): Promise<boolean> {
  const start = Date.now();
  const forNinerouter = provider === 'ninerouter';
  const maxAttempts = forNinerouter ? _9ROUTER_FORCE_RECONNECT_ATTEMPTS : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 8000);
    timer.unref?.();
    try {
      const client = createSingleClient(provider, model, config.apiKeys as Record<string, string>, config.ollamaBaseUrl || '', config.localOpenAiBaseUrl || '', config.localOpenAiModel || '', config);
      const probeResult = await client.sendMessage([{ role: 'user', content: 'ping' }], '', ac.signal);
      clearTimeout(timer);
      const latency = Date.now() - start;
      if (probeResult) {
        markHealth(provider, model, 'healthy', 'Watchdog probe', 'unknown', latency);
        recordProbeResult(provider, model, true, latency);
        if (forNinerouter) _lastNinerouterStatus = 'healthy';
        return true;
      }
    } catch {
      clearTimeout(timer);
      if (forNinerouter && attempt < maxAttempts) {
        await new Promise<void>(r => {
          const sleep = setTimeout(r, 3000);
          sleep.unref?.();
        });
        continue;
      }
    }
  }
  const latency = Date.now() - start;
  markHealth(provider, model, 'unhealthy', 'Watchdog probe failed', 'network', latency);
  recordProbeResult(provider, model, false, latency);
  if (provider === 'ninerouter') _lastNinerouterStatus = 'down';
  return false;
}

async function probeAllProviders(config: HysaConfig): Promise<void> {
  const providers = getProviderList(config);
  let anyHealthy = false;

  for (const p of providers) {
    const defaults = PROVIDER_DEFAULTS[p];
    const model = defaults?.model || 'default';

    const isNinerouter = p === 'ninerouter';
    const skipCooldown = isNinerouter;
    const isHealthy = !isUnhealthy(p, model);
    const isCooledDown = !skipCooldown && (isOnCooldown(p, model) || isProviderOnCooldown(p));

    if (isHealthy) {
      anyHealthy = true;
      continue;
    }

    if (isCooledDown && getCooldownRemaining(p, model) > 10000) {
      continue;
    }

    const recovered = await probeProvider(p, model, config);
    if (recovered) {
      anyHealthy = true;
      recoveryAttempts++;
      lastRecoveryTime = Date.now();
    }
  }

  const prevOffline = isOffline;
  isOffline = !anyHealthy;

  if (isOffline !== prevOffline) {
    if (isOffline) {
      console.log('[Watchdog] All providers offline — switching to offline mode');
    } else {
      console.log('[Watchdog] Provider connectivity restored — switching to online mode');
    }
  }
}

async function probeNinerouterOnly(config: HysaConfig): Promise<void> {
  const defaults = PROVIDER_DEFAULTS['ninerouter'];
  const model = defaults?.model || 'default';
  const prevStatus = _lastNinerouterStatus;
  const success = await probeProvider('ninerouter', model, config);
  if (success) {
    if (prevStatus !== 'healthy') {
      console.log(`[Watchdog] 9router: Status [Healthy] — connection restored`);
    }
  } else {
    if (prevStatus !== 'down') {
      clearNinerouterDiscoveryCache();
      console.log(`[Watchdog] 9router: Status [Down] — discovery cache flushed, initiating force reconnect`);
    }
  }
}

export class Watchdog {
  private config: HysaConfig;

  constructor(config: HysaConfig) {
    this.config = config;
    if (instance) return instance;
    startTime = Date.now();
    instance = this;
  }

  start(): void {
    if (probeTimer) return;
    probeTimer = setInterval(() => { probeAllProviders(this.config); }, 30000);
    recoveryTimer = setInterval(() => { probeAllProviders(this.config); }, 15000);
    ninerouterKeepaliveTimer = setInterval(() => { probeNinerouterOnly(this.config); }, NINEROUTER_KEEPALIVE_MS);
    probeTimer.unref?.();
    recoveryTimer.unref?.();
    ninerouterKeepaliveTimer.unref?.();
    probeAllProviders(this.config);
    probeNinerouterOnly(this.config);
    console.log('[Watchdog] Started — monitoring provider health');
    console.log('[Watchdog] 9router keep-alive active (5s interval)');
  }

  stop(): void {
    if (probeTimer) { clearInterval(probeTimer); probeTimer = null; }
    if (recoveryTimer) { clearInterval(recoveryTimer); recoveryTimer = null; }
    if (ninerouterKeepaliveTimer) { clearInterval(ninerouterKeepaliveTimer); ninerouterKeepaliveTimer = null; }
  }

  isOffline(): boolean { return isOffline; }

  is9RouterHealthy(): boolean { return _lastNinerouterStatus === 'healthy'; }

  getStatus(): WatchdogStatus {
    const providers = getProviderList(this.config);
    const providerStatuses: ProviderStatus[] = [];
    let healthyCount = 0;
    let totalCount = 0;

    for (const p of providers) {
      const defaults = PROVIDER_DEFAULTS[p];
      const model = defaults?.model || 'default';
      const label = defaults?.label || p;
      const healthRec = getHealthRecord(p, model);
      const isNinerouter = p === 'ninerouter';
      const isCooledDown = !isNinerouter && (isOnCooldown(p, model) || isProviderOnCooldown(p));
      const cooldownRemaining = isNinerouter ? 0 : Math.max(getCooldownRemaining(p, model), getProviderCooldownRemaining(p));

      let status: 'healthy' | 'unhealthy' | 'unknown' | 'recovering' = 'unknown';
      if (healthRec && healthRec.status === 'healthy') {
        status = 'healthy';
        healthyCount++;
      } else if (isCooledDown && cooldownRemaining > 0) {
        status = cooldownRemaining < 30000 ? 'recovering' : 'unhealthy';
      } else {
        const probeRate = getProbeSuccessRate(p, model);
        if (probeRate > 0 && probeRate < 0.5) status = 'recovering';
        else if (healthRec) status = 'unhealthy';
      }
      totalCount++;

      providerStatuses.push({
        provider: p,
        label,
        status,
        latencyMs: getProbeLatency(p, model),
        lastChecked: healthRec?.timestamp || 0,
        cooldownRemainingMs: cooldownRemaining,
        failureCount: providerFailureCount.get(`${p}/${model}`) || 0,
        successCount: providerSuccessCount.get(`${p}/${model}`) || 0,
      });
    }

    let overall: WatchdogOverallStatus = 'healthy';
    if (healthyCount === 0 && totalCount > 0) overall = 'offline';
    else if (healthyCount < totalCount) overall = 'degraded';

    const recommended = providerStatuses
      .filter(p => p.status === 'healthy')
      .sort((a, b) => (b.successCount + b.failureCount) - (a.successCount + a.failureCount))
      .sort((a, b) => (b.successCount / Math.max(1, b.successCount + b.failureCount)) - (a.successCount / Math.max(1, a.successCount + a.failureCount)));

    return {
      overall,
      uptime: Date.now() - startTime,
      providers: providerStatuses,
      recommendedProvider: recommended.length > 0 ? recommended[0].provider : null,
      offlineMode: isOffline,
      recoveryAttempts,
      lastRecoveryTime,
    };
  }
}

export function createWatchdog(config: HysaConfig): Watchdog {
  if (!instance) {
    instance = new Watchdog(config);
  }
  return instance;
}

export function getWatchdogInstance(): Watchdog | null {
  return instance;
}

export async function dispatchConcurrentRequest(
  messages: any[],
  systemPrompt: string,
  config: HysaConfig,
  onEvent?: (event: any) => void,
  signal?: AbortSignal
): Promise<any> {
  const nrModel = config.ninerouterModel || 'auto';
  const otherModel = config.openaiRouterModel || 'gpt-4o-mini';

  const nrClient = createSingleClient(
    'ninerouter' as ProviderType,
    nrModel,
    config.apiKeys as Record<string, string>,
    config.ollamaBaseUrl || '',
    config.localOpenAiBaseUrl || '',
    config.localOpenAiModel || '',
    config
  );

  const otherClient = createSingleClient(
    'openai_router' as ProviderType,
    otherModel,
    config.apiKeys as Record<string, string>,
    config.ollamaBaseUrl || '',
    config.localOpenAiBaseUrl || '',
    config.localOpenAiModel || '',
    config
  );

  if (onEvent && nrClient.sendMessageStream && otherClient.sendMessageStream) {
    const acNr = new AbortController();
    const acOther = new AbortController();
    if (signal) {
      signal.addEventListener('abort', () => { acNr.abort(); acOther.abort(); }, { once: true });
    }

    let winner: 'ninerouter' | 'openai_router' | null = null;

    const runStream = (provider: 'ninerouter' | 'openai_router', client: any, model: string, ac: AbortController, acOpponent: AbortController) => {
      return new Promise<any>(async (resolve, reject) => {
        try {
          let resolved = false;
          const res = await client.sendMessageStream(messages, systemPrompt, (evt: any) => {
            if (winner === null) {
              winner = provider;
              acOpponent.abort();
            }
            if (winner === provider) {
              onEvent(evt);
              if (evt.type === 'done' && !resolved) {
                resolved = true;
                resolve({ ...res, provider: provider === 'ninerouter' ? '9Router' : 'OpenAI Router', model });
              }
            }
          }, ac.signal);
          if (!resolved) {
            resolve({ ...res, provider: provider === 'ninerouter' ? '9Router' : 'OpenAI Router', model });
          }
        } catch (err) {
          if (winner === provider) {
            reject(err);
          } else {
            resolve(null);
          }
        }
      });
    };

    const result = await Promise.race([
      runStream('ninerouter', nrClient, nrModel, acNr, acOther),
      runStream('openai_router', otherClient, otherModel, acOther, acNr)
    ]);
    if (result) return result;
    throw new Error('Both streaming requests failed concurrently.');
  }

  const acNr = new AbortController();
  const acOther = new AbortController();
  if (signal) {
    signal.addEventListener('abort', () => { acNr.abort(); acOther.abort(); }, { once: true });
  }

  const result = await Promise.race([
    (async () => {
      try {
        const nrRes = await nrClient.sendMessage(messages, systemPrompt, acNr.signal);
        if (nrRes.message?.trim() || (nrRes.toolCalls && nrRes.toolCalls.length > 0)) {
          acOther.abort();
          return { ...nrRes, provider: '9Router', model: nrModel };
        }
      } catch (e) {}
      return new Promise<any>(() => {});
    })(),
    (async () => {
      try {
        const otherRes = await otherClient.sendMessage(messages, systemPrompt, acOther.signal);
        if (otherRes.message?.trim() || (otherRes.toolCalls && otherRes.toolCalls.length > 0)) {
          acNr.abort();
          return { ...otherRes, provider: 'OpenAI Router', model: otherModel };
        }
      } catch (e) {}
      return new Promise<any>(() => {});
    })()
  ]);

  if (result) return result;
  throw new Error('Both 9router and OpenAI Router failed concurrently.');
}
