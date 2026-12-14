import { resolve } from "node:path";
import { loadConfig, saveConfig, PROVIDER_DEFAULTS, PROVIDER_TIERS, PROVIDER_MODELS, TIER_LABELS, LOCAL_FREE_PROVIDERS, COMPACT_PROMPT_PROVIDERS, getDefaultProviderFromEnv } from "../../config/keys.js";
import type { ProviderType, HysaConfig } from "../../config/keys.js";
import { getProjectInfo } from "../../context/builder.js";
import { readFile, shouldIgnore } from "../../files/reader.js";
import { writeFileWithBackup, previewEdit } from "../../files/writer.js";
import { getGitInfoAsync } from "../../utils/git.js";
import { createClient, createSingleClient, categorizeError } from "../../ai/client.js";
import type { Message } from "../../ai/types.js";
import { buildSystemPrompt, resolvePromptMode } from "../../prompts/system.js";
import { classifyTask } from "../../ai/task-classifier.js";
import type { TaskKind } from "../../ai/task-classifier.js";
import { generatePlan, shouldPlanFor } from "../../ai/planner.js";
import { clonePlan, markStepRunning, markStepDone, markStepFailed, inferStepFromToolCall, buildFinalReport } from "../../ai/planner.js";
import type { ExecutionPlan, PlanReport } from "../../ai/planner.js";
import { hasVisionCapability, isModelVisionCapable, isProviderVisionCapable, getVisionCapableProviders } from "../../ai/provider-capabilities.js";
import { providerModelHasActiveCredentials, shouldInjectProjectContext } from "../../ai/provider-policy.js";
import { clearNinerouterDiscoveryCache, hydrateNinerouterConfig } from "../../ai/ninerouter.js";
import { rankFiles } from "../../context/ranker.js";
import { decideProjectMode } from "../../context/project-router.js";
import { getYolo, setYolo, getProviderHealth } from "../../utils/session.js";
import { toHealthSummary, getLastError, getLastFallbackUsed, getFallbackEvents, getLastSuccessfulProvider, getLastSuccessfulModel, getAllHealth, isProviderOnCooldown, recordRequestLatency, recordRecoverySuccess } from "../../ai/model-health.js";
import { detectSecrets } from "../../utils/secrets.js";
import { translateCommand, shellInfo } from "../../utils/shell.js";
import { searchWeb, formatSearchResults, getSearchDiagnostics, isCapabilityQuestion, getCapabilityResponse } from "../../tools/web-search.js";
import { shouldSearchEntity } from "../../tools/entity-detector.js";
import { estimateTokens, truncateMessages } from "../../context/tokens.js";
import { selectContext, formatSelectedContext } from "../../brain/context-selector.js";
import { classifyCommand } from "../../utils/commands.js";
import { workingDir, LOG, supportsVision } from "./chat.controller.js";

export async function getStatus(): Promise<{
      provider: string; model: string; tier: string;
      visionCapable: boolean;
      visionModel: string | null;
      textModel: string | null;
      git: { branch: string | null; hasChanges: boolean } | null;
    }> {
    const config = loadConfig();
    if (!config) {
    return { provider: 'not configured', model: '', tier: '', visionCapable: false, visionModel: null, textModel: null, git: null };
    }

    const prov = (getDefaultProviderFromEnv() || config.currentProvider) as ProviderType;
    const label = PROVIDER_DEFAULTS[prov]?.label || prov;
    const tier = PROVIDER_TIERS[prov];
    const tierLabel = tier ? TIER_LABELS[tier]?.label || '' : '';
    const gitInfo = await getGitInfoAsync(workingDir);
    return {
    provider: label,
    model: config.currentModel,
    tier: tierLabel,
    visionCapable: supportsVision(prov, config.currentModel),
    visionModel: config.visionModel || null,
    textModel: config.textModel || null,
    git: gitInfo.isRepo ? { branch: gitInfo.branch, hasChanges: gitInfo.hasChanges } : null,
    };
}

export function getConfig(): HysaConfig | null {
    return loadConfig();
}

export function updateConfig(partial: Partial<HysaConfig>): HysaConfig {
    const current = loadConfig() || {
            currentProvider: 'openrouter' as ProviderType,
            currentModel: PROVIDER_DEFAULTS.openrouter.model,
            apiKeys: {},
            ollamaBaseUrl: 'http://localhost:11434',
          };
    const merged = { ...current, ...partial };
    saveConfig(merged);
    return merged;
}

export function getYoloStatus(): { enabled: boolean } {
    return { enabled: getYolo() };
}

export function setYoloStatus(enabled: boolean): { enabled: boolean } {
    setYolo(enabled);
    return { enabled };
}

export function getFallbackStatus(): {
      unhealthy: string[];
      lastError: { provider: string; model: string; reason: string; category: string } | null;
      lastFallback: string | null;
      lastSuccessful: { provider: string | null; model: string | null };
      lastAttempted: { provider: string | null; model: string | null; category: string | null };
    } {
    const summary = toHealthSummary();
    const lastErr = getLastError();
    const health = getAllHealth();
    let lastAttemptedProvider: string | null = null;
    let lastAttemptedModel: string | null = null;
    let lastAttemptedCategory: string | null = null;
    if (lastErr) {
    lastAttemptedProvider = lastErr.provider;
    lastAttemptedModel = lastErr.model;
    lastAttemptedCategory = lastErr.category;
    } else {
    let latestTs = 0;
    for (const [k, rec] of health) {
      if (rec.lastFailureTime && rec.lastFailureTime > latestTs) {
        latestTs = rec.lastFailureTime;
        const sep = k.lastIndexOf(':');
        lastAttemptedProvider = k.substring(0, sep);
        lastAttemptedModel = k.substring(sep + 1);
        lastAttemptedCategory = rec.category;
      }
    }
    }

    return {
    unhealthy: summary,
    lastError: lastErr ? { provider: lastErr.provider, model: lastErr.model, reason: lastErr.reason, category: lastErr.category } : null,
    lastFallback: getLastFallbackUsed(),
    lastSuccessful: {
      provider: getLastSuccessfulProvider(),
      model: getLastSuccessfulModel(),
    },
    lastAttempted: {
      provider: lastAttemptedProvider,
      model: lastAttemptedModel,
      category: lastAttemptedCategory,
    },
    };
}





import * as os from 'node:os';
export function getSystemResources() {
  return {
    memory: {
      total: os.totalmem(),
      free: os.freemem(),
      used: os.totalmem() - os.freemem(),
      process: process.memoryUsage()
    },
    cpu: {
      loadavg: os.loadavg(),
      cpus: os.cpus().length
    },
    uptime: os.uptime()
  };
}


import ignore from 'ignore';
import * as fsNative from 'fs';
import * as path from 'path';

export function generateContextMap(dir: string = process.cwd()): Record<string, string> {
  const map: Record<string, string> = {};
  const ig = ignore();
  
  if (fsNative.existsSync(path.join(dir, '.gitignore'))) {
    ig.add(fsNative.readFileSync(path.join(dir, '.gitignore'), 'utf-8'));
  }
  ig.add(['node_modules', '.git', 'dist', 'build', '.cache']);

  const MAX_MAP_FILES = 2000;
  const MAX_MAP_DEPTH = 10;

  function scan(current: string, depth: number) {
    if (Object.keys(map).length >= MAX_MAP_FILES || depth > MAX_MAP_DEPTH) return;
    let entries = [] as fsNative.Dirent[];
    try {
      entries = fsNative.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (Object.keys(map).length >= MAX_MAP_FILES) return;
      const fullPath = path.join(current, entry.name);
      const relPath = path.relative(dir, fullPath).replace(/\\/g, '/');
      
      if (ig.ignores(relPath)) continue;

      if (entry.isDirectory()) {
        scan(fullPath, depth + 1);
      } else if (entry.isFile()) {
        // Only read lightweight files
        if (entry.name.match(/\.(tsx?|jsx?|json|md|css|html|yml|yaml|ts|js)$/)) {
          try {
            const content = fsNative.readFileSync(fullPath, 'utf-8');
            if (content.length < 50000) { // skip massive files
              map[relPath] = content;
            }
          } catch {
            // skip unreadable files
          }
        }
      }
    }
  }
  
  try {
    scan(dir, 0);
  } catch(e) {}
  
  return map;
}
