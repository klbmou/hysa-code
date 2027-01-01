import { evaluateAnswerQuality } from '../../ai/answer-quality.js';
import { getOrCreateWebSession } from '../../brain/web-session.js';
import { resolve, normalize, relative } from 'node:path';
import { loadConfig, saveConfig, PROVIDER_DEFAULTS, PROVIDER_TIERS, PROVIDER_MODELS, TIER_LABELS, LOCAL_FREE_PROVIDERS, COMPACT_PROMPT_PROVIDERS, getDefaultProviderFromEnv } from '../../config/keys.js';
import type { ProviderType, HysaConfig } from '../../config/keys.js';
import { getProjectInfo } from '../../context/builder.js';
import { generateContextMap } from './system.controller.js';
import { readFile, shouldIgnore } from '../../files/reader.js';
import { writeFileWithBackup, previewEdit } from '../../files/writer.js';
import { getGitInfoAsync } from '../../utils/git.js';
import { createClient, createSingleClient, categorizeError } from '../../ai/client.js';
import type { Message } from '../../ai/types.js';
import { buildSystemPrompt, resolvePromptMode } from '../../prompts/system.js';
import { buildNaghamSystemPrompt, isNaghamClient } from '../../prompts/nagham.js';
import { getUniversalKnowledgePrompt, hasKnowledgeBlock, isCasualConversation } from '../../knowledge/knowledge-manager.js';
import { classifyTask } from '../../ai/task-classifier.js';
import type { TaskKind } from '../../ai/task-classifier.js';
import { generatePlan, shouldPlanFor } from '../../ai/planner.js';
import { clonePlan, markStepRunning, markStepDone, markStepFailed, inferStepFromToolCall, buildFinalReport } from '../../ai/planner.js';
import type { ExecutionPlan, PlanReport } from '../../ai/planner.js';
import { hasVisionCapability, isModelVisionCapable, isProviderVisionCapable, getVisionCapableProviders } from '../../ai/provider-capabilities.js';
import { providerModelHasActiveCredentials, shouldInjectProjectContext } from '../../ai/provider-policy.js';
import { clearNinerouterDiscoveryCache, hydrateNinerouterConfig } from '../../ai/ninerouter.js';
import { rankFiles } from '../../context/ranker.js';
import { decideProjectMode } from '../../context/project-router.js';
import { getYolo, getProviderHealth } from '../../utils/session.js';
import { isLocalRequest } from '../security.js';
import { toHealthSummary, getLastError, getLastFallbackUsed, getFallbackEvents, getLastSuccessfulProvider, getLastSuccessfulModel, getAllHealth, isProviderOnCooldown, recordRequestLatency, recordRecoverySuccess } from '../../ai/model-health.js';
import { detectSecrets } from '../../utils/secrets.js';
import { translateCommand, shellInfo } from '../../utils/shell.js';
import { searchWeb, formatSearchResults, getSearchDiagnostics, isCapabilityQuestion, getCapabilityResponse } from '../../tools/web-search.js';
import { shouldSearchEntity } from '../../tools/entity-detector.js';
import { estimateTokens, truncateMessages } from '../../context/tokens.js';
import { sanitizeStreamToken } from '../../ai/tools.js';
import { runProcessAsync } from '../../utils/process.js';
import { generateImage } from '../../ai/image-gen.js';
import { selectContext, formatSelectedContext } from '../../brain/context-selector.js';
import { injectWorkspaceMemory } from '../../memory/memory-manager.js';
import { classifyCommand } from '../../utils/commands.js';
import { isDangerousCommand } from '../../tools/approval.js';
import {
  resolveHysaModel,
  resolveUpstreamModel,
  UNIVERSAL_SOVEREIGN_PERSONA,
  compressMessageHistory,
  applyModelDirective,
  maskResponseIdentity,
  SOVEREIGN_PROVIDER_NAME,
} from '../../server/modelRouter.js';
import type { HysaModelConfig } from '../../server/modelRouter.js';
import { normalizeCognitiveMode, shouldIntercept, dispatchCognitivePipeline } from '../../ai/router.js';
import { enhanceCodeOutput } from '../../ai/enhancer.js';
import { loadUserMemory, mergeUserMemoryFactsAsync, buildMemorySystemNote, extractMemoryFactsHeuristic } from '../../auth/user-memory.js';
import type { Request } from 'express';
export { UNIVERSAL_SOVEREIGN_PERSONA };

export const LOG = '[HYSA Chat]';

function getWebUser(req: any): { id: string; displayName: string } | undefined {
  // Identity comes ONLY from authenticated session (ignore body/query/header userId).
  const u = (req as any)?.user;
  if (u && typeof u.id === 'string') return { id: u.id, displayName: String(u.displayName || '') };
  return undefined;
}

function resolveWebDisplayName(req: any, configUserName?: string): string | undefined {
  const web = getWebUser(req);
  if (web) return web.displayName || undefined;
  // No authenticated web user: do not leak server owner's configured name to guests/web callers.
  return undefined;
}

function getWebMemoryNote(req: any): string | undefined {
  const web = getWebUser(req);
  if (!web) return undefined; // never inject local/guest memory into remote or unauthenticated requests
  try {
    const mem = loadUserMemory(web.id);
    return buildMemorySystemNote(web.displayName, mem);
  } catch {
    return undefined;
  }
}

function appendMemoryNote(prompt: string, note: string | undefined): string {
  if (!note) return prompt;
  return prompt + '\n\n' + note;
}

function scheduleMemoryLearn(userId: string | undefined, enabled: boolean, userMessage: string, assistantReply: string): void {
  if (!userId || !enabled) return;
  const msg = (userMessage || '').trim();
  const reply = (assistantReply || '').trim();
  if (!msg || !reply) return;
  setTimeout(() => {
    try {
      const extracted = extractMemoryFactsHeuristic(msg, reply);
      void mergeUserMemoryFactsAsync(userId, extracted.facts, extracted.recentTopic);
    } catch {
      // fail silently (never break chat)
    }
  }, 0);
}

let apiRequestCounter = 0;

// â”€â”€ Real-time activity stream (step progression) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Structured lifecycle phases dispatched to the SSE/streaming connection so the
// frontend can render a live step-progression feed (in-progress spinner â†’ green
// checkmark) instead of a static typing indicator.

export type ActivityStepKey =
  | 'INTENT_DETECTED'
  | 'KNOWLEDGE_FETCH'
  | 'WORKSPACE_CONTEXT'
  | 'THINKING_PLAN'
  | 'CODE_GENERATION'
  | 'ENHANCER_APPLIED';

export interface ActivityPhaseDef {
  step: ActivityStepKey;
  index: number;
  label: string;
}

export interface ActivityEventPayload {
  type: 'activity';
  step: ActivityStepKey;
  index: number;
  label: string;
  status: 'start' | 'done';
}

export const ACTIVITY_PHASES: ActivityPhaseDef[] = [
  { step: 'INTENT_DETECTED', index: 1, label: 'ØªØ­Ù„ÙŠÙ„ Ù†ÙˆØ¹ Ø§Ù„Ø·Ù„Ø¨ ÙˆØ§Ù„ØªØ¹Ø±Ù Ø¹Ù„Ù‰ Ø§Ù„Ù†ÙŠØ©...' },
  { step: 'KNOWLEDGE_FETCH', index: 2, label: 'Ø¬Ù„Ø¨ Ø§Ù„Ù‚ÙˆØ§Ù„Ø¨ Ø§Ù„Ø°Ù‡Ø¨ÙŠØ© ÙˆØªØ¬Ù‡ÙŠØ² Ø§Ù„Ø¯Ø³ØªÙˆØ± Ø§Ù„Ù…Ø¹Ù…Ø§Ø±ÙŠ...' },
  { step: 'WORKSPACE_CONTEXT', index: 3, label: 'Ù‚Ø±Ø§Ø¡Ø© Ø³ÙŠØ§Ù‚ Ø§Ù„Ù…Ø¬Ù„Ø¯ ÙˆØ§Ù„Ù…Ù„ÙØ§Øª Ø§Ù„Ù…Ø±ÙÙ‚Ø©...' },
  { step: 'THINKING_PLAN', index: 4, label: 'Planning...' },
  { step: 'CODE_GENERATION', index: 5, label: 'ØªÙˆÙ„ÙŠØ¯ Ø§Ù„ÙƒÙˆØ¯ ÙˆØ¨Ù†Ø§Ø¡ Ø§Ù„Ù…Ù„ÙØ§Øª...' },
  { step: 'ENHANCER_APPLIED', index: 6, label: 'ØªØ·Ø¨ÙŠÙ‚ Ø§Ù„ØªØ­Ø³ÙŠÙ†Ø§Øª Ø§Ù„Ø¨ØµØ±ÙŠØ© ÙˆØ§Ù„ØµÙˆØªÙŠØ©...' },
];

/**
 * Deterministic per-request activity emitter. Guards against duplicate
 * start/done dispatch (the cognitive-pipeline and main flows both assemble
 * knowledge) and exposes `doneAll` so early-return paths can settle any phase
 * that was started but never completed without leaving a stuck spinner.
 */
export function createActivityEmitter(writeEvent: (event: string) => void): {
  start: (step: ActivityStepKey) => void;
  done: (step: ActivityStepKey) => void;
  doneAll: () => void;
} {
  const started = new Set<string>();
  const completed = new Set<string>();
  const send = (step: ActivityStepKey, status: 'start' | 'done'): void => {
    const def = ACTIVITY_PHASES.find(p => p.step === step);
    if (!def) return;
    if (status === 'start') {
      if (started.has(step)) return;
      started.add(step);
    } else {
      if (completed.has(step)) return;
      completed.add(step);
      started.add(step);
    }
    const payload: ActivityEventPayload = { type: 'activity', step, index: def.index, label: def.label, status };
    writeEvent(`data: ${JSON.stringify(payload)}\n\n`);
  };
  return {
    start: step => send(step, 'start'),
    done: step => send(step, 'done'),
    doneAll: () => ACTIVITY_PHASES.forEach(p => send(p.step, 'done')),
  };
}

/**
 * Writes a streamed LLM token to the client, but only if it survives bracket
 * sanitization. Bracket-only fragments (`<`, `>`, `<>`, `< >`) are dropped at
 * the source so the floating-pill artifact can never reach the viewport.
 */
function emitStreamToken(writeEvent: (event: string) => void, text: string): void {
  const clean = sanitizeStreamToken(typeof text === 'string' ? text : '');
  if (clean) {
    writeEvent(`data: ${JSON.stringify({ type: 'token', text: clean })}\n\n`);
  }
}

export const MAX_AGENT_STEPS = 8;

// â”€â”€ Shared search patterns (used by both streaming and non-streaming paths) â”€â”€
const SEARCH_PATTERNS = [
  /^hysa\s+(?:search|websearch)\s+"(.+?)"$/i,
  /^hysa\s+(?:search|websearch)\s+'(.+?)'$/i,
  /^hysa\s+(?:search|websearch)\s+(.+)$/i,
  /^(?:search|look\s*up|google|bing|search\s*the\s*web)\s+(?:for\s+)?(.+)/i,
  /^(?:what\s+is\s+the\s+(?:current|latest|recent)\s+)/i,
  /^(?:latest\s+(?:news|updates?|info)\s+(?:about|on)\s+)/i,
  /^(?:how\s+many\s+(?:subscribers|followers|views|likes)\s+(?:does|has|is)\s+)/i,
  /^(?:what\s+is\s+(?:the\s+)?(?:current|today'?s|this\s+(?:week|month|year)'?s)\s+)/i,
  /^(?:where\s+can\s+(?:I|we)\s+(?:watch|find|get)\s+)/i,
  /^(?:Ø§Ø¨Ø­Ø«\s+ÙÙŠ\s+(?:Ø§Ù„Ø§Ù†ØªØ±Ù†Øª|Ø§Ù„Ø¥Ù†ØªØ±Ù†Øª|Ø§Ù„Ù†Øª)\s+(?:Ø¹Ù†\s+)?)(.+)/i,
  /^(?:Ø§Ø¨Ø­Ø«\s+(?:Ù„ÙŠ\s+)?Ø¹Ù†\s+)(.+)/i,
  /^(?:Ø§Ø¨Ø­Ø«\s+(?:Ø¹Ù†Ù‡|Ø¹Ù†Ù‡Ø§|Ø¹Ù†Ù‡Ù…|Ø¹Ù†Ùƒ))(?:\s+ÙÙŠ\s+(?:Ø§Ù„Ø§Ù†ØªØ±Ù†Øª|Ø§Ù„Ø¥Ù†ØªØ±Ù†Øª|Ø§Ù„Ù†Øª))?(?:\s+(.+))?/i,
  /^(?:Ø¯ÙˆØ±\s+(?:Ø¹Ù„ÙŠÙ‡Ø§|Ø¹Ù„ÙŠÙ‡|Ø¹Ù„ÙŠÙ‡Ù…|Ø¹Ù„ÙŠÙƒ))(?:\s+ÙÙŠ\s+(?:Ø§Ù„Ø§Ù†ØªØ±Ù†Øª|Ø§Ù„Ø¥Ù†ØªØ±Ù†Øª|Ø§Ù„Ù†Øª))?(?:\s+(.+))?/i,
  /^(?:Ø´ÙˆÙ|ÙØªØ´)\s+(?:Ø¹Ù„ÙŠÙ‡Ø§|Ø¹Ù„ÙŠÙ‡|Ø¹Ù„ÙŠÙ‡Ù…|Ø¹Ù„ÙŠÙƒ)(?:\s+ÙÙŠ\s+(?:Ø§Ù„Ø§Ù†ØªØ±Ù†Øª|Ø§Ù„Ø¥Ù†ØªØ±Ù†Øª|Ø§Ù„Ù†Øª))?(?:\s+(.+))?/i,
  /^(?:Ø¯ÙˆØ±|ÙØªØ´)\s+(?:ÙÙŠ\s+)?(?:ØºÙˆØºÙ„|Ø¬ÙˆØ¬Ù„)\s+(?:Ø¹Ù†\s+)?(.+)/i,
  /^(?:Ø´ÙˆÙ|ÙØªØ´)\s+(?:ÙÙŠ\s+)?(?:Ø§Ù„Ù†Øª|Ø§Ù„Ø§Ù†ØªØ±Ù†Øª|Ø§Ù„Ø¥Ù†ØªØ±Ù†Øª)\s+(?:Ø¹Ù†\s+)?(.+)/i,
  /^(?:Ù‡Ø§Øª\s+Ù…ØµØ§Ø¯Ø±|Ø£Ø¹Ø·Ù†ÙŠ\s+Ø±ÙˆØ§Ø¨Ø·|Ø§Ø¹Ø·Ù†ÙŠ\s+Ø±ÙˆØ§Ø¨Ø·|Ù‡Ø§Øª\s+Ø±ÙˆØ§Ø¨Ø·)(?:\s+(?:Ø¹Ù†|Ø­ÙˆÙ„)\s+(.+))?/i,
  /^(?:Ø§Ø¹Ø·Ù†ÙŠ|Ø£Ø¹Ø·Ù†ÙŠ)\s+(?:Ù…ØµØ§Ø¯Ø±|Ù…Ø¹Ù„ÙˆÙ…Ø©)\s+(?:Ø¹Ù†|Ø­ÙˆÙ„)\s+(.+)/i,
  /^(?:Ù…ØµØ§Ø¯Ø±\s+|Ø±ÙˆØ§Ø¨Ø·\s+)(?:Ø¹Ù†|Ø­ÙˆÙ„)\s+(.+)/i,
  /^(?:Ø¢Ø®Ø±\s+Ø£Ø®Ø¨Ø§Ø±\s+)(.+)/i,
  /^(?:Ù‡Ù„\s+Ù‡Ø°Ø§\s+ØµØ­ÙŠØ­\s+(?:Ø§Ù„Ø¢Ù†|Ø­Ø§Ù„ÙŠØ§|Ø­Ø§Ù„ÙŠØ§Ù‹)?)/i,
  /^(?:Ù…Ø§\s+Ù‡Ùˆ\s+(?:Ø¢Ø®Ø±|Ø£Ø­Ø¯Ø«)\s+)/i,
  /^(?:Ù…Ù†\s+Ø£ÙŠÙ†\s+Ø£ØªÙŠØª\s+)/i,
  /^(?:Ù‡Ù„\s+Ù‡Ø°Ù‡\s+Ø§Ù„Ù…Ø¹Ù„ÙˆÙ…Ø©\s+Ù…Ø­Ø¯Ø«Ø©)/i,
  /^(?:Ù‡Ù„\s+Ø¹Ù†Ø¯Ùƒ\s+Ù…Ø¹Ù„ÙˆÙ…Ø§Øª\s+(?:Ø¹Ù†|Ø­ÙˆÙ„)\s+)(.+)/i,
  /^(?:Ø¯ÙˆØ±\s+(?:Ù„ÙŠ\s+)?(?:Ø¹Ù„Ù‰\s+)?)(.+)/i,
  /^(?:ÙƒÙ…\s+(?:Ø¹Ø¯Ø¯\s+)?(?:Ù…Ø´ØªØ±Ùƒ|Ù…Ø´ØªØ±ÙƒÙŠÙ†|Ù…ØªØ§Ø¨Ø¹|Ù…ØªØ§Ø¨Ø¹ÙŠÙ†|Ù…Ø´Ø§Ù‡Ø¯Ø©|Ù…Ø´Ø§Ù‡Ø¯Ø§Øª)\s+)/i,
  /^(?:ÙƒÙ…\s+Ù„Ø¯ÙŠÙ‡\s+Ù…Ù†\s+(?:Ù…ØªØ§Ø¨Ø¹|Ù…Ø´ØªØ±Ùƒ|Ù…Ø´ØªØ±ÙƒÙŠÙ†|Ù…ØªØ§Ø¨Ø¹ÙŠÙ†))/i,
  /^(?:Ø§Ø¨Ø­Ø«\s+Ø¹Ù†\s+Ø¢Ø®Ø±\s+Ø¥Ø­ØµØ§Ø¦ÙŠØ§Øª|Ø¢Ø®Ø±\s+Ø¥Ø­ØµØ§Ø¦ÙŠØ§Øª\s+)/i,
  /^(?:Ù…Ø§\s+(?:Ø¢Ø®Ø±|Ø£Ø­Ø¯Ø«)\s+Ø£Ø®Ø¨Ø§Ø±\s+)/i,
  /^Ù…Ù†\s+Ù‡Ùˆ\s+(.+)/i,
  /^Ù…Ù†\s+Ù‡Ø°Ù‡\s+(.+)/i,
  /^(?:ÙƒÙ…\s+Ø¹Ø¯Ø¯\s+Ù…Ø´ØªØ±ÙƒÙŠÙ†?\s+.+|ÙƒÙ…\s+Ù…ØªØ§Ø¨Ø¹ÙŠÙ†?\s+.+|ÙƒÙ…\s+Ù…Ø´ØªØ±Ùƒ\s+.+)/i,
  /^.+\s+(?:Ø¹Ù„Ù‰|ÙÙŠ)\s+(?:Ø§Ù„ÙŠÙˆØªÙŠÙˆØ¨|ÙŠÙˆØªÙŠÙˆØ¨|Ø§Ù†Ø³ØªØºØ±Ø§Ù…|ØªÙŠÙƒ\s*ØªÙˆÙƒ|ØªÙˆÙŠØªØ±|ÙÙŠØ³Ø¨ÙˆÙƒ)/i,
  /^(?:Ùˆ?ÙƒÙ…\s+Ø¹Ù†Ø¯(?:Ù‡|Ù‡Ø§|Ù‡Ù…)\s+.+|Ùˆ?ÙƒÙ…\s+Ù„Ø¯ÙŠÙ‡\s+.+|Ùˆ?ÙƒÙ…\s+ÙŠØªØ§Ø¨Ø¹\s+.+)/i,
  /^(?:what\s+(?:is\s+the\s+)?(?:subscriber|follower|viewer)\s+count\s+(?:of|for)\s+.+|how\s+many\s+(?:subscribers?|followers?)\s+(?:does|has)\s+.+)/i,
];

// â”€â”€ Stats follow-up detection for contextual search â”€â”€

const STATS_FOLLOWUP_RE = /^(?:Ùˆ?ÙƒÙ…|ÙƒÙ…\s+(?:Ø¹Ø¯Ø¯|Ø¹Ù†Ø¯Ù‡|Ù„Ø¯ÙŠÙ‡|ÙŠØªØ§Ø¨Ø¹|Ù…ØªØ§Ø¨Ø¹)?|Ø¹Ù„Ù‰\s+(?:Ø§Ù„ÙŠÙˆØªÙŠÙˆØ¨|ÙŠÙˆØªÙŠÙˆØ¨|Ø§Ù†Ø³ØªØºØ±Ø§Ù…|ØªÙŠÙƒ\s*ØªÙˆÙƒ|ØªÙˆÙŠØªØ±|ÙÙŠØ³Ø¨ÙˆÙƒ|Ø§Ù†Ø³ØªØ§)|ÙÙŠ\s+(?:Ø§Ù„ÙŠÙˆØªÙŠÙˆØ¨|ÙŠÙˆØªÙŠÙˆØ¨|Ø§Ù†Ø³ØªØºØ±Ø§Ù…|ØªÙŠÙƒ\s*ØªÙˆÙƒ|ØªÙˆÙŠØªØ±|ÙÙŠØ³Ø¨ÙˆÙƒ)|Ù…ØªØ§Ø¨Ø¹ÙŠÙ‡|Ù…Ø´ØªØ±ÙƒÙŠÙ†Ù‡|Ø­Ø³Ø§Ø¨Ù‡|Ù‚Ù†Ø§ØªÙ‡|Ø§Ù„ÙŠÙˆØªÙŠÙˆØ¨|ÙŠÙˆØªÙŠÙˆØ¨|Ø§Ù†Ø³ØªØºØ±Ø§Ù…|ØªÙŠÙƒ\s*ØªÙˆÙƒ|followers?|subscribers?|youtube|instagram|tiktok)/i;

function detectStatsFollowUp(message: string, previousMessage?: string): string | null {
  const trimmed = message.trim();
  if (!trimmed) return null;
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length > 8) return null; // too long to be a follow-up
  if (trimmed.startsWith('/')) return null;
  if (!STATS_FOLLOWUP_RE.test(trimmed)) return null;
  if (!previousMessage) return null;
  const prev = previousMessage.trim();
  if (prev.length > 100 || prev.startsWith('/')) return null;
  const ignoreWords = /^(?:hi|hello|hey|thanks|ok|yes|no|Ù…Ø±Ø­Ø¨Ø§|Ø´ÙƒØ±Ø§|Ù†Ø¹Ù…|Ù„Ø§)$/i;
  if (ignoreWords.test(prev)) return null;
  // Extract platform/stat context from current message
  const platformMatch = trimmed.match(/(?:Ø¹Ù„Ù‰|ÙÙŠ)\s+(?:Ø§Ù„ÙŠÙˆØªÙŠÙˆØ¨|ÙŠÙˆØªÙŠÙˆØ¨|Ø§Ù†Ø³ØªØºØ±Ø§Ù…|ØªÙŠÙƒ\s*ØªÙˆÙƒ|ØªÙˆÙŠØªØ±|ÙÙŠØ³Ø¨ÙˆÙƒ|Ø§Ù†Ø³ØªØ§)/i);
  const platform = platformMatch ? platformMatch[0] : '';
  const statType = /^(?:Ùˆ?ÙƒÙ…|ÙƒÙ…\s+|followers?|subscribers?)/i.test(trimmed) ? 'Ø¹Ø¯Ø¯ Ø§Ù„Ù…Ø´ØªØ±ÙƒÙŠÙ†' : '';
  const query = `${prev} ${platform} ${statType}`.trim();
  console.log(`[WebSearch] statsFollowUp: message="${trimmed}" prev="${prev}" resolvedQuery="${query}"`);
  return query;
}

// â”€â”€ Language detection â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const ARABIC_PATTERN = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function isArabic(text: string): boolean {
  if (!text) return false;
  let arabicCount = 0;
  for (const char of text) {
    if (ARABIC_PATTERN.test(char)) arabicCount++;
  }
  return arabicCount > 0;
}

function getResponseLanguage(text: string): 'arabic' | 'english' {
  return isArabic(text) ? 'arabic' : 'english';
}

function injectLanguageInstruction(messages: { role: string; content: string | any[] }[]): void {
  // Completely disabled: NEVER alter or append language-prompt strings to the user's incoming prompt.
  // The sovereign persona directives enforce language matching without conversational slop.
  return;
}

// â”€â”€ Simple question detection â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function isSimpleQuestion(text: string): boolean {
  const trimmed = text.trim().toLowerCase();
  if (trimmed.length > 60) return false;
  const actionWords = /\b(read|edit|write|update|change|modify|create|add|fix|debug|run|exec|find|search|scan|symbol|import|show|open|check|look|list|tell|describe|apply|remove|delete|rename|move|copy|refactor|explain|summarize|analyze|inspect|improve|implement|build|compile|deploy|test|investigate|review|audit)\b/i;
  if (actionWords.test(trimmed)) return false;
  return true;
}

// â”€â”€ Project intent detection â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const PROJECT_INTENT_PATTERNS = [
  /(?:explain|describe|summarize|show|tell)\s+(?:me\s+)?(?:about\s+)?(?:the\s+)?(?:project|codebase|repo|app|structure|architecture)/i,
  /(?:find|look\s+for|search\s+for|detect|identify|spot)\s+(?:a\s+)?(?:small\s+)?(?:bug|issue|problem|improvement|vulnerability|mistake)/i,
  /(?:improve|enhance|optimize|refactor|clean\s+up)\s+(?:this|the|my)\s+(?:code|project|app|repo|file|implementation)/i,
  /(?:inspect|analyze|audit|scan|review)\s+(?:the\s+)?(?:repo|project|codebase|files|code|app|source)/i,
  /(?:fix|correct|resolve|solve)\s+(?:this|the|my)\s+(?:code|bug|issue|problem|error|implementation)/i,
  /(?:what|how)\s+(?:changed|is\s+the\s+structure|does\s+this\s+project|are\s+the\s+files|is\s+in\s+the)\s+(?:in|of|the)/i,
  /(?:generate|create|write|add)\s+(?:tests?|unit\s+tests?|test\s+cases?|specs?)/i,
  /(?:do\s+not|don'?t)\s+(?:edit|change|modify|alter)\s+(?:files|anything)/i,
  /what\s+(?:does|is)\s+(?:this|the)\s+(?:project|code|repo|app)\s+(?:do|about)/i,
  /(?:analyze|check|look\s+at)\s+(?:my|the|this)\s+(?:code|project|repo)/i,
  /tell\s+me\s+(?:about|what)\s+(?:this\s+)?(?:project|codebase|repo)\s+(?:does|is|contains)/i,
  // Arabic project intent patterns
  /Ù…Ø´Ø±ÙˆØ¹/u,
  /Ù…Ù„ÙØ§Øª?/u,
  /Ø§ÙØ­Øµ|ÙØ­Øµ/u,
  /Ø±Ø§Ø¬Ø¹|Ù…Ø±Ø§Ø¬Ø¹Ø©/u,
  /Ø­Ù„Ù„|ØªØ­Ù„ÙŠÙ„/u,
  /Ø§Ù‚Ø±Ø£|Ù‚Ø±Ø§Ø¡Ø©/u,
  /Ø§Ù„ÙƒÙˆØ¯|ÙƒÙˆØ¯/u,
  /Ø§Ø®ØªØµØ±|ØªÙ„Ø®ÙŠØµ/u,
  /Ø§Ù„ØªØ·Ø¨ÙŠÙ‚/u,
  /Ø¨Ù†ÙŠØ©/u,
  /ÙˆØ§Ø¬Ù‡Ø©/u,
  /Ø§Ø®ØªØ¨Ø§Ø±Ø§Øª?/u,
  /Ø£ØµÙ„Ø­|Ø¥ØµÙ„Ø§Ø­/u,
  /Ø§Ù„Ø£ÙˆØ§Ù…Ø±|Ø£Ù…Ø±/u,
];

const PROJECT_SKIP_PATTERNS = [
  /^(?:hi|hello|hey|yo|sup|salam|Ù…Ø±Ø­Ø¨Ø§|Ø§Ù‡Ù„Ø§|Ø´ÙƒØ±Ø§|thanks?)\b/i,
  /^(?:who|what|where|when|why|how)\s+(?:is|are|was|were|created|invented|discovered)\s+/i,
  /^(?:tell\s+me\s+about|who\s+is|what\s+is)\s+(?!the\s+project|this\s+project|the\s+code|the\s+repo)/i,
  /^(?:history\s+of|meaning\s+of|definition\s+of)/i,
  /^(?:Ù…Ù†\s+Ù‡Ùˆ|Ù…Ø§\s+Ù‡ÙŠ|Ù…Ø§\s+Ù‡Ùˆ|Ø§ÙŠÙ†|Ù…ØªÙ‰|ÙƒÙŠÙ|Ù„Ù…Ø§Ø°Ø§)\s/i,
];

function detectProjectIntent(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (PROJECT_SKIP_PATTERNS.some(p => p.test(trimmed))) return false;
  if (PROJECT_INTENT_PATTERNS.some(p => p.test(trimmed))) return true;
  return false;
}

// â”€â”€ Timing helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

interface TimingSpan {
  name: string;
  start: number;
}

class TimingTracker {
  private spans: TimingSpan[] = [];
  private completed: { name: string; ms: number }[] = [];

  start(name: string): void {
    this.spans.push({ name, start: performance.now() });
  }

  stop(name: string): void {
    const idx = this.spans.findIndex(s => s.name === name);
    if (idx !== -1) {
      const span = this.spans.splice(idx, 1)[0];
      this.completed.push({ name, ms: Math.round(performance.now() - span.start) });
    }
  }

  report(): Record<string, number> {
    const result: Record<string, number> = {};
    for (const c of this.completed) {
      result[c.name] = c.ms;
    }
    return result;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`Timed out after ${ms / 1000}s`)), ms)),
  ]);
}
export const workingDir = resolve('.');

export interface AttachmentPayload {
  name: string;
  ext?: string;
  size: number;
  kind?: 'text' | 'image' | 'pdf' | 'docx';
  type?: string;
  data?: string;
  textContent?: string;
  dataUrl?: string;
}

// Known vision-capable models per provider (for supportsVision check)
export function supportsVision(provider: string, model: string): boolean {
  return hasVisionCapability(provider, model);
}

// Preferred ordered list of vision fallback models (max 3 attempted).
// FREE models first, paid models last. Direct Gemini (free with API key) before OpenRouter.
const VISION_FALLBACK_ORDER: { provider: ProviderType; model: string; requiresKey: boolean; requiresHealthCheck?: boolean }[] = [
  { provider: 'gemini', model: 'gemini-2.5-flash', requiresKey: true },
  { provider: 'gemini', model: 'gemini-1.5-flash', requiresKey: true },
  { provider: 'openrouter', model: 'google/gemini-2.5-flash:free', requiresKey: true },
  { provider: 'openrouter', model: 'qwen/qwen2.5-vl-72b-instruct:free', requiresKey: true },
  { provider: 'openrouter', model: 'google/gemini-2.5-flash', requiresKey: true },
  { provider: 'openrouter', model: 'qwen/qwen-vl-plus', requiresKey: true },
];

// 9Router vision model cache (lazy, per-process)
let cachedNinerouterVisionModels: { model: string; label: string }[] | null = null;

async function discoverNinerouterVisionModels(config: HysaConfig): Promise<{ model: string; label: string }[]> {
  if (cachedNinerouterVisionModels) return cachedNinerouterVisionModels;
  const discovery = await hydrateNinerouterConfig(config, { includeVision: true, timeoutMs: 5000 });
  if (!discovery?.available) {
    if (discovery?.reason) console.log('[vision] 9Router discovery failed:', discovery.reason);
    return [];
  }
  const models = (config.ninerouterVisionModels || [])
    .filter(model => model !== 'auto' && model !== 'openai/auto')
    .map(model => ({
      model,
      label: `9Router / ${model}`,
    }));
  const promoted = new Set(discovery.promotedVisionModels || []);
  for (const model of models) {
    if (promoted.has(model.model)) {
      console.log(
        '[vision] promoted chat model to vision candidate:',
        model.model,
        'reason:',
        discovery.visionPromotionReason || 'model is multimodal-capable in /v1/models',
      );
    }
  }
  cachedNinerouterVisionModels = models;
  console.log('[vision] 9Router discovered', models.length, 'vision model(s):', models.map(m => m.model).join(', '));
  return models;
}

export function clearNinerouterVisionCache(): void {
  cachedNinerouterVisionModels = null;
  clearNinerouterDiscoveryCache();
}

async function ensureNinerouterVisionCache(config: HysaConfig): Promise<void> {
  if (cachedNinerouterVisionModels === null) {
    await discoverNinerouterVisionModels(config);
  }
}

const MAX_ATTACHMENT_TEXT_CHARS = 40_000;
const MAX_ATTACHMENTS_PER_REQUEST = 8;
const ATTACHMENT_PLACEHOLDER_RE = /^\[(?:Unsupported file: [^\]]+|Error reading file)\]$/;

/**
 * Sanitizes extracted attachment text before it reaches the context builders:
 * strips null bytes/binary control characters, drops UI placeholder markers,
 * and truncates oversized payloads so a single huge file can never hang the
 * request or flood the provider context window.
 */
export function sanitizeAttachmentText(text: string): string {
  if (!text) return '';
  const cleaned = text.replace(/\u0000/g, '').replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const trimmed = cleaned.trim();
  if (trimmed.length === 0) return '';
  if (ATTACHMENT_PLACEHOLDER_RE.test(trimmed)) return '';
  if (trimmed.length <= MAX_ATTACHMENT_TEXT_CHARS) return trimmed;
  const head = trimmed.slice(0, MAX_ATTACHMENT_TEXT_CHARS);
  return `${head}\n\n[truncated: file was ${trimmed.length.toLocaleString()} chars, kept first ${MAX_ATTACHMENT_TEXT_CHARS.toLocaleString()} chars]`;
}

/**
 * Injects sanitized attachment text as context before the user's question.
 * Isolated so both streaming and non-streaming paths share the same guarded,
 * timeout-wrapped logic and never block on a pathological file payload.
 */
async function injectAttachmentContext(messages: any[], attachments: AttachmentPayload[]): Promise<number> {
  let injected = 0;
  for (const att of attachments) {
    const hasText = !!att.textContent && att.textContent.length > 0;
    if (!hasText || att.kind === 'image') continue;
    const attKind = (att.kind || 'document').toUpperCase();
    const contextMsg: Message = {
      role: 'user',
      content: `Attached document content:\nFilename: ${att.name}\nType: ${attKind}\nExtracted text:\n\`\`\`\n${att.textContent}\n\`\`\`\nUse this extracted text to answer the user's question. Do not say you cannot read the ${attKind}.`,
    };
    const insertAt = Math.max(0, messages.length - 1);
    messages.splice(insertAt, 0, contextMsg);
    injected++;
  }
  return injected;
}

export function normalizeAttachments(attachments?: AttachmentPayload[]): AttachmentPayload[] {
  if (!attachments || !Array.isArray(attachments)) return [];
  return attachments.slice(0, MAX_ATTACHMENTS_PER_REQUEST).map(att => {
    const isImg = att.kind === 'image' || att.type?.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(att.name || '');
    let dataUrl = att.dataUrl;
    let data = att.data;
    const mimeType = att.type || (att.name?.endsWith('.png') ? 'image/png' : att.name?.endsWith('.gif') ? 'image/gif' : att.name?.endsWith('.webp') ? 'image/webp' : 'image/jpeg');

    if (!dataUrl && data) {
      dataUrl = data.startsWith('data:') ? data : `data:${mimeType};base64,${data}`;
    }
    if (!data && dataUrl && dataUrl.includes(',')) {
      data = dataUrl.split(',')[1];
    }
    const ext = att.ext || (att.name?.includes('.') ? att.name.slice(att.name.lastIndexOf('.')) : '');
    const kind = att.kind || (isImg ? 'image' : 'text');
    const textContent = att.textContent ? sanitizeAttachmentText(att.textContent) : att.textContent;

    return {
      ...att,
      ext,
      kind,
      type: att.type || mimeType,
      dataUrl,
      data,
      textContent,
    };
  });
}

export function resolveRequestYoloMode(req: any, requestedYoloMode: unknown): boolean {
  // Security: remote/proxied/public clients must never control privileged execution mode.
  if (!isLocalRequest(req)) return false;
  if (typeof requestedYoloMode === 'boolean') return requestedYoloMode;
  return getYolo();
}

export function hasImageAttachments(attachments?: AttachmentPayload[]): boolean {
  if (!attachments || attachments.length === 0) return false;
  return attachments.some(a => {
    const isImg = a.kind === 'image' || a.type?.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(a.name || '');
    return isImg && !!(a.dataUrl || a.data);
  });
}

async function getVisionFallbackCandidates(config: HysaConfig): Promise<{ provider: ProviderType; model: string; label: string }[]> {
  const candidates: { provider: ProviderType; model: string; label: string }[] = [];
  const currentProv = config.currentProvider;
  const configuredNinerouterVisionModel = config.ninerouterVisionModel || process.env.HYSA_9ROUTER_VISION_MODEL;
  await hydrateNinerouterConfig(config, { includeVision: true });

  function hasKeyFor(provider: string): boolean {
    if (provider === 'ninerouter') return !!config.ninerouterBaseUrl || config.ninerouterDiscovered === true;
    if (provider === currentProv) return true;
    const key = config.apiKeys[provider as keyof typeof config.apiKeys];
    return !!key;
  }

  function canUseCandidate(provider: ProviderType, model: string): boolean {
    if (provider === 'ninerouter' && (model === 'auto' || model === 'openai/auto')) {
      console.log('[vision] skipped 9Router auto for vision; use HYSA_9ROUTER_VISION_MODEL or /v1/models/image-to-text discovery');
      return false;
    }
    if (provider === 'ninerouter' && !config.ninerouterBaseUrl) {
      console.log('[vision] skipped 9Router (base URL not configured):', model);
      return false;
    }
    if (!providerModelHasActiveCredentials(provider, model, config)) {
      console.log('[vision] skipped (no active credentials/connections):', provider, '/', model);
      return false;
    }
    return true;
  }

  console.log('[vision] building vision fallback candidates (currentProvider:', currentProv, ')');

  // If user explicitly configured a vision model (e.g. "openrouter/google/gemini-2.5-flash:free"),
  // use it as the highest-priority vision candidate
  if (config.visionModel) {
    const slashIdx = config.visionModel.indexOf('/');
    if (slashIdx > 0) {
      const visionProv = config.visionModel.slice(0, slashIdx) as ProviderType;
      const visionMod = config.visionModel.slice(slashIdx + 1);
      console.log('[vision] configured vision model detected:', visionProv, '/', visionMod);
      if (hasKeyFor(visionProv) && hasVisionCapability(visionProv, visionMod) && canUseCandidate(visionProv, visionMod)) {
        const label = `${PROVIDER_DEFAULTS[visionProv]?.label || visionProv} / ${visionMod}`;
        console.log('[vision] config.visionModel found and used:', visionProv, '/', visionMod);
        candidates.push({ provider: visionProv, model: visionMod, label });
      } else if (!hasKeyFor(visionProv)) {
        console.log('[vision] skipped visionModel (no key):', visionProv, '/', visionMod);
      } else if (!hasVisionCapability(visionProv, visionMod)) {
        console.log('[vision] skipped visionModel (not vision-capable):', visionProv, '/', visionMod);
      }
    } else {
      console.log('[vision] invalid visionModel format (no provider/model separator):', config.visionModel);
    }
  }

  // Check HYSA_9ROUTER_VISION_MODEL (e.g., "gemini/gemini-2.5-flash" or "ninerouter/gemini/gemini-2.5-flash")
  const nrVisionModel = configuredNinerouterVisionModel;
  if (nrVisionModel && candidates.length < 3) {
    const nrMod = nrVisionModel.replace(/^ninerouter\//, '');
    if (nrMod) {
      const label = `9Router / ${nrMod}`;
      console.log('[vision] HYSA_9ROUTER_VISION_MODEL found:', nrMod);
      if ((hasVisionCapability('ninerouter', nrMod) || config.ninerouterVisionModels?.includes(nrMod)) && canUseCandidate('ninerouter' as ProviderType, nrMod)) {
        candidates.push({ provider: 'ninerouter' as ProviderType, model: nrMod, label });
        console.log('[vision] added HYSA_9ROUTER_VISION_MODEL:', label);
      } else {
        console.log('[vision] HYSA_9ROUTER_VISION_MODEL not vision-capable:', nrMod);
      }
    }
  }

  // Try preferred vision fallback order
  for (const fb of VISION_FALLBACK_ORDER) {
    if (candidates.length >= 3) break;

    // Skip 9Router if HYSA_9ROUTER_VISION_MODEL already added it
    if (fb.provider === 'ninerouter' && candidates.some(c => c.provider === 'ninerouter')) continue;

    if (fb.requiresKey && !hasKeyFor(fb.provider)) {
      console.log('[vision] skipped (no key):', fb.provider, '/', fb.model);
      continue;
    }
    if (!hasVisionCapability(fb.provider, fb.model)) {
      console.log('[vision] rejected text-only model:', fb.provider, '/', fb.model);
      continue;
    }
    if (!canUseCandidate(fb.provider, fb.model)) {
      continue;
    }
    if (isProviderOnCooldown(fb.provider)) {
      console.log('[vision] provider skipped (cooldown):', fb.provider);
      continue;
    }

    // For 9Router/auto, only add if health-check cache is populated
    if (fb.requiresHealthCheck) {
      if (cachedNinerouterVisionModels !== null) {
        // Health-checked successfully (cache populated by async discovery)
        const label = `${PROVIDER_DEFAULTS[fb.provider]?.label || fb.provider} / ${fb.model}`;
        console.log('[vision] candidate added (health-checked):', label);
        candidates.push({ provider: fb.provider, model: fb.model, label });
      } else {
        // No health check cache yet â€” still add as last resort, but log warning
        console.log('[vision] 9Router not yet health-checked, adding as fallback candidate');
        const label = `${PROVIDER_DEFAULTS[fb.provider]?.label || fb.provider} / ${fb.model}`;
        candidates.push({ provider: fb.provider, model: fb.model, label });
      }
    } else {
      const label = `${PROVIDER_DEFAULTS[fb.provider]?.label || fb.provider} / ${fb.model}`;
      console.log('[vision] candidate added:', label);
      candidates.push({ provider: fb.provider, model: fb.model, label });
    }
  }

  // If still need more candidates, add discovered 9Router vision models
  if (candidates.length < 3) {
    const discovered9RouterVision = await discoverNinerouterVisionModels(config);
    for (const discovered of discovered9RouterVision) {
      if (candidates.length >= 3) break;
      if (candidates.some(c => c.provider === 'ninerouter' && c.model === discovered.model)) continue;
      if (!canUseCandidate('ninerouter', discovered.model)) continue;
      candidates.push({ provider: 'ninerouter', model: discovered.model, label: discovered.label });
      console.log('[vision] added discovered 9Router vision model:', discovered.label);
    }
  }

  // If still need more candidates, try any vision-capable provider from the registry
  if (candidates.length < 3) {
    const allVision = getVisionCapableProviders();
    console.log('[vision] need more candidates, checking', allVision.length, 'vision-capable providers from registry');
    for (const vp of allVision) {
      if (candidates.length >= 3) break;
      if (candidates.some(c => c.provider === vp.provider && c.model === vp.model)) continue;
      if (!hasKeyFor(vp.provider)) {
        console.log('[vision] skipped (no key):', vp.provider, '/', vp.model);
        continue;
      }
      if (!canUseCandidate(vp.provider as ProviderType, vp.model)) {
        continue;
      }
      if (isProviderOnCooldown(vp.provider)) {
        console.log('[vision] provider skipped (cooldown):', vp.provider);
        continue;
      }
      const label = `${PROVIDER_DEFAULTS[vp.provider as ProviderType]?.label || vp.provider} / ${vp.model}`;
      console.log('[vision] candidate added from registry:', label);
      candidates.push({ provider: vp.provider as ProviderType, model: vp.model, label });
    }
  }

  console.log('[vision] final candidates:', candidates.length);
  for (const c of candidates) {
    console.log('[vision]   -', c.provider, '/', c.model);
  }
  return candidates;
}

function getVisionFallbackErrorMessage(
  lang: 'arabic' | 'english',
  failures: { label: string; reason: string; error?: string }[],
  debug: boolean,
): string {
  const reasons = failures.map(f => f.reason);
  const allTimeout = reasons.every(r => r === 'timed out');
  const allRateLimit = reasons.every(r => r === 'rate-limited' || r === 'quota exceeded');
  const allInvalidKey = reasons.every(r => r === 'invalid key');
  const allUnavailable = reasons.every(r => r === 'unavailable');
  const allCredentialError = reasons.some(r => r === 'no active credentials' || r.includes('credential'));

  let actualReason: string;
  if (failures.length === 0) actualReason = 'no configured vision model';
  else if (allTimeout) actualReason = 'all vision models timed out â€” network or provider too slow';
  else if (allRateLimit) actualReason = 'rate-limited or quota exceeded on all vision models';
  else if (allInvalidKey) actualReason = 'invalid API key for all configured vision models';
  else if (allUnavailable) actualReason = 'all vision models are unavailable';
  else if (allCredentialError) actualReason = '9Router selected a provider without active credentials';
  else actualReason = 'all vision model attempts failed';

  let hint: string;
  if (allCredentialError) {
    hint = '\n\nTip: 9Router / auto is configured to use a provider (e.g., OpenAI) that has no active credentials. Configure a Gemini vision provider (HYSA_VISION_MODEL=gemini/gemini-2.5-flash) or create a 9Router vision combo with HYSA_9ROUTER_VISION_MODEL.';
  } else {
    hint = '\n\nTip: Set HYSA_VISION_MODEL to a vision-capable model, or ensure your API keys for Gemini/OpenRouter are configured.';
  }

  if (lang === 'arabic') {
    let msg = 'Ù„Ù… Ø£Ø³ØªØ·Ø¹ ØªØ­Ù„ÙŠÙ„ Ø§Ù„ØµÙˆØ±Ø© Ø§Ù„Ø¢Ù†.';
    if (failures.length === 0) {
      msg += ' Ù„Ø§ ØªÙˆØ¬Ø¯ Ù†Ù…Ø§Ø°Ø¬ Ø±Ø¤ÙŠØ© Ù…ÙØ¹Ù‘Ù„Ø©. ÙØ¹Ù‘Ù„ Gemini Ø£Ùˆ OpenRouter Vision Ø£Ùˆ ØºÙŠÙ‘Ø± Ø¥Ù„Ù‰ Ù…Ø²ÙˆØ¯ ÙŠØ¯Ø¹Ù… Ø§Ù„Ø±Ø¤ÙŠØ©.';
    } else if (allInvalidKey) {
      msg += ' Ù…ÙØªØ§Ø­ API Ù„Ø®Ø¯Ù…Ø§Øª Ø§Ù„Ø±Ø¤ÙŠØ© ØºÙŠØ± ØµØ­ÙŠØ­. ØªØ­Ù‚Ù‚ Ù…Ù† Ù…ÙØ§ØªÙŠØ­ API ÙÙŠ Ø§Ù„Ø¥Ø¹Ø¯Ø§Ø¯Ø§Øª.';
    } else if (allRateLimit) {
      msg += ' Ø¬Ù…ÙŠØ¹ Ù†Ù…Ø§Ø°Ø¬ Ø§Ù„Ø±Ø¤ÙŠØ© Ø§Ù„Ù…ØªØ§Ø­Ø© ÙˆØµÙ„Øª Ø¥Ù„Ù‰ Ø§Ù„Ø­Ø¯ Ø§Ù„ÙŠÙˆÙ…ÙŠ Ø£Ùˆ Ù…Ø¹Ø¯Ù‘Ù„ Ø§Ù„Ø§Ø³ØªØ®Ø¯Ø§Ù…. Ø¬Ø±Ù‘Ø¨ Ø¨Ø¹Ø¯ Ù‚Ù„ÙŠÙ„ Ø£Ùˆ Ø¬Ø±Ù‘Ø¨ Ù…Ø²ÙˆØ¯ Ø±Ø¤ÙŠØ© Ø¢Ø®Ø±.';
    } else if (allTimeout) {
      msg += ' Ù„Ù… ØªØ³ØªØ¬Ø¨ Ù†Ù…Ø§Ø°Ø¬ Ø§Ù„Ø±Ø¤ÙŠØ© Ø®Ù„Ø§Ù„ Ø§Ù„Ù…Ù‡Ù„Ø© Ø§Ù„Ø²Ù…Ù†ÙŠØ©. Ù‚Ø¯ ØªÙƒÙˆÙ† Ø§Ù„Ø´Ø¨ÙƒØ© Ø¨Ø·ÙŠØ¦Ø© Ø£Ùˆ Ø§Ù„Ù…Ø²ÙˆØ¯ ØºÙŠØ± Ù…ØªØ§Ø­. Ø¬Ø±Ù‘Ø¨ Ø¨Ø¹Ø¯ Ù‚Ù„ÙŠÙ„.';
    } else if (allUnavailable) {
      msg += ' Ù†Ù…Ø§Ø°Ø¬ Ø§Ù„Ø±Ø¤ÙŠØ© Ø§Ù„Ù…ØªØ§Ø­Ø© ØºÙŠØ± Ù…ØªÙˆÙØ±Ø© Ø­Ø§Ù„ÙŠÙ‹Ø§. Ø¬Ø±Ù‘Ø¨ Ø¨Ø¹Ø¯ Ù‚Ù„ÙŠÙ„.';
    } else {
      msg += ' Ø¬Ù…ÙŠØ¹ Ù…Ø­Ø§ÙˆÙ„Ø§Øª Ù†Ù…Ø§Ø°Ø¬ Ø§Ù„Ø±Ø¤ÙŠØ© ÙØ´Ù„Øª. Ø¬Ø±Ù‘Ø¨ Ø¶Ø¨Ø· HYSA_VISION_MODEL=gemini/gemini-2.5-flash Ø£Ùˆ ØªØ£ÙƒØ¯ Ù…Ù† Ù…ÙØªØ§Ø­ API.';
    }
    if (failures.length > 0) {
      msg += '\n\nØ§Ù„Ù…Ø­Ø§ÙˆÙ„Ø§Øª:\n' + failures.map(f => 'â€¢ ' + f.label + ' â€” ' + f.reason).join('\n');
    }
    if (debug && failures.length > 0) {
      msg += '\n\n(Ø§Ù„Ø¹Ø·Ù„: ' + actualReason + ')';
      msg += '\n\nØªÙØ§ØµÙŠÙ„ Ø§Ù„Ø£Ø®Ø·Ø§Ø¡:\n' + failures.map(f => 'â€¢ ' + f.label + ' â€” ' + f.reason + (f.error ? '\n  â†³ ' + f.error : '')).join('\n');
    }
    return msg;
  }

  let msg = 'I couldn\'t analyze the image.';
  if (failures.length === 0) {
    msg += ' No vision-capable models are configured. Configure Gemini, OpenRouter Vision, or switch to a vision-capable provider.';
  } else if (allInvalidKey) {
    msg += ' The API key for the vision services is invalid. Check your API keys in settings.';
  } else if (allRateLimit) {
    msg += ' All available vision models are rate-limited or quota-exhausted. Try again later or try a different vision provider.';
  } else if (allTimeout) {
    msg += ' The vision models did not respond within the timeout. The network may be slow or the provider unavailable. Try again shortly.';
  } else if (allUnavailable) {
    msg += ' The available vision models are currently unavailable. Try again later.';
  } else {
    msg += ' All vision model attempts failed. Try setting HYSA_VISION_MODEL=gemini/gemini-2.5-flash or check your API keys.';
  }
  if (failures.length > 0) {
    msg += '\n\nTried:\n' + failures.map(f => 'â€¢ ' + f.label + ' â€” ' + f.reason).join('\n');
  }
  if (debug && failures.length > 0) {
    msg += '\n\n(Actual reason: ' + actualReason + ')';
    msg += '\n\nDetailed errors:\n' + failures.map(f => 'â€¢ ' + f.label + ' â€” ' + f.reason + (f.error ? '\n  â†³ ' + f.error : '')).join('\n');
  }
  return msg;
}

// â”€â”€ Friendly error messages (language-matched) â”€â”€â”€â”€â”€â”€â”€â”€

const ERROR_MESSAGES: Record<string, { arabic: string; english: string }> = {
  rate_limit: {
    arabic: 'Ù„Ù… Ø£Ø³ØªØ·Ø¹ Ø¥ÙƒÙ…Ø§Ù„ Ø§Ù„Ø·Ù„Ø¨ Ø§Ù„Ø¢Ù† Ù„Ø£Ù† Ø§Ù„Ù…Ø²ÙˆØ¯ Ø§Ù„Ø­Ø§Ù„ÙŠ ÙˆØµÙ„ Ø¥Ù„Ù‰ Ø­Ø¯ Ø§Ù„Ø§Ø³ØªØ®Ø¯Ø§Ù… Ø£Ùˆ ØºÙŠØ± Ù…ØªØ§Ø­. Ø¬Ø±Ù‘Ø¨ Ø¨Ø¹Ø¯ Ù‚Ù„ÙŠÙ„ Ø£Ùˆ ØºÙŠÙ‘Ø± Ø§Ù„Ù…Ø²ÙˆØ¯ Ù…Ù† Ø§Ù„Ø¥Ø¹Ø¯Ø§Ø¯Ø§Øª.',
    english: 'I couldn\'t complete the request because the current provider is rate-limited or unavailable. Try again shortly or switch providers.',
  },
  invalid_key: {
    arabic: 'Ù„Ù… Ø£Ø³ØªØ·Ø¹ Ø§Ù„Ø§ØªØµØ§Ù„ Ø¨Ø§Ù„Ù…Ø²ÙˆØ¯ Ù„Ø£Ù† Ù…ÙØªØ§Ø­ API ØºÙŠØ± ØµØ­ÙŠØ­. ØªØ­Ù‚Ù‚ Ù…Ù† Ø§Ù„Ù…ÙØªØ§Ø­ ÙÙŠ Ø§Ù„Ø¥Ø¹Ø¯Ø§Ø¯Ø§Øª Ø£Ùˆ Ø¬Ø±Ù‘Ø¨ Ù…Ø²ÙˆØ¯ Ø¢Ø®Ø±.',
    english: 'I couldn\'t connect because the API key is invalid. Check your key in settings or try a different provider.',
  },
  timeout: {
    arabic: 'Ù„Ù… ÙŠØ­ØµÙ„ Ø±Ø¯ Ù…Ù† Ø§Ù„Ù…Ø²ÙˆØ¯ Ø®Ù„Ø§Ù„ Ø§Ù„ÙˆÙ‚Øª Ø§Ù„Ù…Ø­Ø¯Ø¯. Ø§Ù„Ù…Ø²ÙˆØ¯ Ù‚Ø¯ ÙŠÙƒÙˆÙ† Ø¨Ø·ÙŠØ¦Ù‹Ø§ Ø£Ùˆ ØºÙŠØ± Ù…ØªØ§Ø­. Ø¬Ø±Ù‘Ø¨ Ø¨Ø¹Ø¯ Ù‚Ù„ÙŠÙ„ Ø£Ùˆ Ø§Ø³ØªØ®Ø¯Ù… Ù…Ø²ÙˆØ¯ Ø¢Ø®Ø±.',
    english: 'The provider did not respond in time. It may be slow or unavailable. Try again shortly or use a different provider.',
  },
  network: {
    arabic: 'ØªØ¹Ø°Ø± Ø§Ù„Ø§ØªØµØ§Ù„ Ø¨Ø§Ù„Ù…Ø²ÙˆØ¯ Ø¨Ø³Ø¨Ø¨ Ù…Ø´ÙƒÙ„Ø© ÙÙŠ Ø§Ù„Ø´Ø¨ÙƒØ©. ØªØ­Ù‚Ù‚ Ù…Ù† Ø§ØªØµØ§Ù„ Ø§Ù„Ø¥Ù†ØªØ±Ù†Øª ÙˆØ¬Ø±Ù‘Ø¨ Ù…Ø±Ø© Ø£Ø®Ø±Ù‰.',
    english: 'Could not reach the provider due to a network issue. Check your internet connection and try again.',
  },
  unavailable: {
    arabic: 'Ø§Ù„Ù…Ø²ÙˆØ¯ Ø§Ù„Ø­Ø§Ù„ÙŠ ØºÙŠØ± Ù…ØªØ§Ø­ Ø­Ø§Ù„ÙŠÙ‹Ø§. Ø¬Ø±Ù‘Ø¨ Ø¨Ø¹Ø¯ Ù‚Ù„ÙŠÙ„ Ø£Ùˆ ØºÙŠÙ‘Ø± Ø§Ù„Ù…Ø²ÙˆØ¯ Ù…Ù† Ø§Ù„Ø¥Ø¹Ø¯Ø§Ø¯Ø§Øª.',
    english: 'The current provider is not available right now. Try again shortly or switch providers.',
  },
  credential_error: {
    arabic: 'Ø§Ù„Ù…Ø²ÙˆØ¯ Ø§Ù„Ø­Ø§Ù„ÙŠ Ù„ÙŠØ³ Ù„Ø¯ÙŠÙ‡ Ø¨ÙŠØ§Ù†Ø§Øª Ø§Ø¹ØªÙ…Ø§Ø¯ ØµØ§Ù„Ø­Ø© Ù„Ù„Ù…Ù‡Ù…Ø© Ø§Ù„Ù…Ø·Ù„ÙˆØ¨Ø©. Ø¬Ø±Ù‘Ø¨ Ù…Ø²ÙˆØ¯Ù‹Ø§ Ø¢Ø®Ø± Ø£Ùˆ ØªØ­Ù‚Ù‚ Ù…Ù† Ø§Ù„Ø¥Ø¹Ø¯Ø§Ø¯Ø§Øª.',
    english: 'The current provider does not have valid credentials for the requested task. Try a different provider or check the configuration.',
  },
  generic: {
    arabic: 'Ø­Ø¯Ø« Ø®Ø·Ø£ ØºÙŠØ± Ù…ØªÙˆÙ‚Ø¹. Ø¬Ø±Ù‘Ø¨ Ø¨Ø¹Ø¯ Ù‚Ù„ÙŠÙ„ Ø£Ùˆ ØºÙŠÙ‘Ø± Ø§Ù„Ù…Ø²ÙˆØ¯.',
    english: 'An unexpected error occurred. Try again shortly or switch providers.',
  },
};

function categorizeErrorMessage(msg: string): string {
  const lower = msg.toLowerCase();
  if (lower.includes('no active credentials') || lower.includes('active credential') || lower.includes('no credentials')) return 'credential_error';
  if (lower.includes('rate') || lower.includes('limit') || lower.includes('quota') || lower.includes('429') || lower.includes('overloaded')) return 'rate_limit';
  if (lower.includes('401') || lower.includes('403') || lower.includes('invalid') && lower.includes('key') || lower.includes('auth')) return 'invalid_key';
  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('timedout')) return 'timeout';
  if (lower.includes('network') || lower.includes('econnrefused') || lower.includes('enotfound') || lower.includes('fetch failed') || lower.includes('dns')) return 'network';
  if (lower.includes('unavailable') || lower.includes('not available') || lower.includes('503') || lower.includes('502') || lower.includes('offline') || lower.includes('fallback')) return 'unavailable';
  return 'generic';
}

function getFriendlyErrorMessage(
  langs: 'arabic' | 'english',
  errorMsg: string,
  debug: boolean,
  provider?: string,
): string {
  const cat = categorizeErrorMessage(errorMsg);
  const messages = ERROR_MESSAGES[cat] || ERROR_MESSAGES.generic;
  let msg = langs === 'arabic' ? messages.arabic : messages.english;

  if (debug) {
    const lines: string[] = [msg];
    if (provider) lines.push(`Provider: ${provider}`);
    lines.push(`Reason: ${cat}`);
    const snippet = errorMsg.slice(0, 120);
    if (snippet) lines.push(`Detail: ${snippet}`);
    msg = lines.join('\n');
  }

  return msg;
}

export function buildVisionMessages(
  messages: { role: string; content: string }[],
  attachments: AttachmentPayload[],
): any[] {
  const result: any[] = [];
  
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    
    if (msg.role === 'user' && i === messages.length - 1) {
      const parts: any[] = [];
      
      const textContent = (typeof msg.content === 'string' && msg.content.trim())
        ? msg.content
        : (attachments.some(a => a.kind === 'image' || a.type?.startsWith('image/')) ? 'Analyze and describe this image directly.' : '');
      
      if (textContent) {
        parts.push({ type: 'text', text: textContent });
      }
      
      for (const att of attachments) {
        const isImg = att.kind === 'image' || att.type?.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(att.name || '');
        const dataUrl = att.dataUrl || (att.data ? (att.data.startsWith('data:') ? att.data : `data:${att.type || 'image/jpeg'};base64,${att.data}`) : undefined);
        if (isImg && dataUrl) {
          parts.push({ type: 'image_url', image_url: { url: dataUrl } });
        }
      }
      
      if (parts.length > 0) {
        result.push({ role: 'user', content: parts });
      } else {
        result.push(msg);
      }
    } else {
      result.push(msg);
    }
  }
  
  return result;
}

/**
 * Hard validation: throw if text-only provider receives image payload.
 * This prevents DeepSeek receiving image_url errors before they happen.
 */
function assertNoImagePayload(messages: { role: string; content: string | any[] }[], provider: string, model: string): void {
  if (supportsVision(provider, model)) return;
  for (const msg of messages) {
    if (Array.isArray(msg.content)) {
      const hasImage = msg.content.some((p: any) => p.type === 'image_url');
      if (hasImage) {
        console.log('[provider] HARD REJECT: text-only provider', provider, '/', model, 'received image payload');
        throw new Error(`Provider/model mismatch detected: ${provider}/${model} is text-only but received image payload. Cannot send vision content to a text-only model.`);
      }
    }
  }
}

function sanitizeMessagesForTextModel(
  messages: { role: string; content: string | any[] }[],
  provider: string,
  model: string,
): number {
  if (supportsVision(provider, model)) return 0;
  let stripped = 0;
  for (const msg of messages) {
    if (Array.isArray(msg.content)) {
      const textParts: string[] = [];
      for (const part of msg.content) {
        if (part.type === 'text') {
          textParts.push(part.text || '');
        } else if (part.type === 'image_url') {
          textParts.push('[Image attached]');
          stripped++;
        }
      }
      msg.content = textParts.join('\n').trim();
      if (!msg.content) {
        msg.content = '[Image attached]';
      }
    }
  }
  // Safety check: ensure no image_url parts remain after sanitization
  for (const msg of messages) {
    if (Array.isArray(msg.content)) {
      const hasRemainingImages = msg.content.some((p: any) => p.type === 'image_url');
      if (hasRemainingImages) {
        console.log('[sanitize] warning: remaining image_url parts found after sanitization, stripping again');
        const textParts: string[] = [];
        for (const part of msg.content) {
          if (part.type === 'text') {
            textParts.push(part.text || '');
          } else if (part.type === 'image_url') {
            textParts.push('[Image attached]');
            stripped++;
          }
        }
        msg.content = textParts.join('\n').trim();
        if (!msg.content) {
          msg.content = '[Image attached]';
        }
      }
    }
  }
  return stripped;
}

function validateProviderConsistency(provider: string, model: string, taskKind?: string): boolean {
  console.log('[provider] selected provider:', provider);
  console.log('[provider] routed model:', model);
  console.log('[provider] payload type:', taskKind || 'unknown');
  console.log('[provider] capability type:', hasVisionCapability(provider, model) ? 'vision' : 'text-only');
  
  if (taskKind === 'image_vision' && !hasVisionCapability(provider, model)) {
    console.log('[provider] MISMATCH: text-only model selected for vision task');
    console.log('[provider] actual upstream provider:', provider);
    console.log('[provider] MISMATCH: this will cause errors like DeepSeek receiving image_url');
    return false;
  }
  
  // Hard validation: if provider-model pair shows selectedModel != actual upstream capability
  if (hasVisionCapability(provider, model) && taskKind !== 'image_vision' && taskKind !== undefined) {
    // This is OK â€” vision-capable models can handle text
  }
  
  return true;
}

interface ChatRequest {
  sessionId?: string;
  language?: string;
  model?: string;
  mode?: 'flash' | 'pro' | 'ultra';
  yoloMode?: boolean;
  app?: string;
  messages: { role: string; content: string }[];
  attachments?: AttachmentPayload[];
}

interface SaveFileRequest {
  path: string;
  content: string;
}

interface RunCommandRequest {
  command: string;
}

const IMAGINE_PREFIX_RE = /^\s*\/imagine\b\s*([\s\S]*)$/i;

/**
 * A leading "/imagine <prompt>" is answered by the image pipeline directly.
 * Returns null when the message is not an imagine command.
 */
export async function handleImagineRequest(
  userText: string,
): Promise<{ imageUrl?: string; error?: string; code?: string } | null> {
  const match = IMAGINE_PREFIX_RE.exec(userText || '');
  if (!match) return null;
  const prompt = match[1].trim();
  if (!prompt) return { error: 'Ø§ÙƒØªØ¨ ÙˆØµÙ Ø§Ù„ØµÙˆØ±Ø© Ø¨Ø¹Ø¯ /imagine', code: 'IMAGE_BAD_PAYLOAD' };
  const result = await generateImage(prompt);
  return { imageUrl: result.imageUrl, error: result.error, code: result.code };
}

interface ChatResult {
  answerQuality?: import('../../ai/answer-quality.js').AnswerQualityResult;
  sessionId?: string;
  message: string;
  toolCalls: { type: string; params: Record<string, string> }[];
  plan?: ExecutionPlan;
  planReport?: PlanReport;
  error?: string;
  hint?: string;
  fallbackEvents?: string[];
  provider?: string;
  model?: string;
  timing?: Record<string, number>;
  searchQuery?: string;
  searchResultCount?: number;
  searchError?: string;
  searchSources?: { title: string; url: string; snippet?: string; rank: number }[];
  visionDebug?: {
    taskKind: string;
    requiredCapability: string;
    selectedProvider: string;
    selectedModel: string;
    providerSupportsVision: boolean;
    imageCount: number;
    failures: { label: string; reason: string; error?: string }[];
  };
}

const LOCAL_HINTS: Record<string, { name: string; command: string }> = {
  ollama: { name: 'Ollama', command: 'ollama serve' },
  local_openai: { name: 'LM Studio', command: 'Start LM Studio and enable the local server (http://localhost:1234/v1)' },
  hysa_ai: { name: 'HYSA AI', command: 'hysa-ai serve' },
};

function getLocalProviderHint(msg: string, provider: string): string | undefined {
  const lower = msg.toLowerCase();
  if (provider === 'ollama' || lower.includes('ollama')) {
    return 'Ollama is not running locally. Start it with: ollama serve';
  }
  if (provider === 'local_openai' || lower.includes('lm studio') || lower.includes('local_openai')) {
    return 'LM Studio is not running. Start LM Studio â†’ Local Inference Server â†’ Start';
  }
  if (provider === 'hysa_ai' || lower.includes('hysa ai')) {
    return 'HYSA AI is not running. Start it with: hysa-ai serve';
  }
  return undefined;
}

async function _handleChatStreamInternal(
  req: ChatRequest,
  writeEvent: (event: string) => void,
): Promise<void> {
  const config = loadConfig();
  if (!config) {
    const msg = process.env.NODE_ENV === 'production'
      ? 'AI is not configured for this deployment. Add provider environment variables to enable chat.'
      : 'No configuration found. Run: hysa chat';
    writeEvent(`data: ${JSON.stringify({ type: 'token', text: msg })}\n\n`);
    writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: msg, toolCalls: [], model: 'hysa-3.5-pro', provider: SOVEREIGN_PROVIDER_NAME })}\n\n`);
    return;
  }

  // Resolve official HYSA Frontier Suite model variant and bind upstream model
  const hysaModel = resolveHysaModel(req.model || config.currentModel);
  config.hysaModel = hysaModel.id;
  config.currentModel = resolveUpstreamModel(hysaModel, config.currentProvider);
  if (config.currentProvider === 'ninerouter') {
    config.ninerouterModel = config.currentModel;
  }
  if (config.currentProvider === 'openai_router') {
    config.openaiRouterModel = config.currentModel;
  }

  // Normalize attachments and ensure image detection works across all formats
  req.attachments = normalizeAttachments(req.attachments);
  const imagineText = [...(req.messages || [])].reverse().find((m) => m.role === 'user')?.content;
  const imagine = await handleImagineRequest(typeof imagineText === 'string' ? imagineText : '');
  if (imagine) {
    const text = imagine.imageUrl ? `![image](${imagine.imageUrl})` : (imagine.error || 'ØªØ¹Ø°Ù‘Ø± Ø¥Ù†Ø´Ø§Ø¡ Ø§Ù„ØµÙˆØ±Ø© Ø§Ù„Ø¢Ù†.');
    writeEvent(`data: ${JSON.stringify({ type: 'token', text })}\n\n`);
    writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: text, toolCalls: [] })}\n\n`);
    return;
  }

  const hasImages = hasImageAttachments(req.attachments);

  // If image attachment exists but no user prompt was provided, default to direct analysis prompt
  if (hasImages && Array.isArray(req.messages)) {
    const lastUser = [...req.messages].reverse().find(m => m.role === 'user');
    if (!lastUser || !lastUser.content || !lastUser.content.trim()) {
      if (lastUser) {
        lastUser.content = 'Analyze and describe this image directly.';
      } else {
        req.messages.push({ role: 'user', content: 'Analyze and describe this image directly.' });
      }
    }
  }

  // Sliding Window Token Economizer: strip empty/single-char and take last 6 with condensed summary
  const compression = compressMessageHistory(req.messages, 6);
  req.messages = compression.messages;

  const prov = config.currentProvider;
  const isNagham = isNaghamClient(req.app);

  if (!req.messages || !Array.isArray(req.messages) || req.messages.length === 0) {
    writeEvent(`data: ${JSON.stringify({ type: 'token', text: 'No messages provided.' })}\n\n`);
    writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: 'No messages provided.', toolCalls: [], model: hysaModel.id, provider: SOVEREIGN_PROVIDER_NAME })}\n\n`);
    return;
  }

  const reqId = ++apiRequestCounter;
  if (compression.hasTruncation) {
    console.log(LOG, `[req:${reqId}] TokenEconomizer: compressed from ${compression.originalCount} down to ${compression.compressedCount} messages with sliding window`);
  }
  console.log(LOG, `[req:${reqId}] handleChatStream called, model=${hysaModel.id}, messages=${req.messages.length}, attachments=${req.attachments?.length || 0}`);
  let activity = createActivityEmitter(isNagham ? () => {} : writeEvent);
  const textModelLabel = `${PROVIDER_DEFAULTS[prov]?.label || prov} / ${config.currentModel}`;
  if (config.debug) {
    console.log(LOG, `[req:${reqId}] Provider: ${PROVIDER_DEFAULTS[prov]?.label || prov}, Model: ${config.currentModel}`);
    console.log(LOG, `[req:${reqId}] Tier: ${PROVIDER_TIERS[prov]}, Keys: openrouter=${!!config.apiKeys.openrouter}, gemini=${!!config.apiKeys.gemini}, deepseek=${!!config.apiKeys.deepseek}, opencode_zen=${!!config.apiKeys.opencode_zen}, groq=${!!config.apiKeys.groq}, anthropic_proxy=${!!config.apiKeys.anthropic_proxy}, openai_router=${!!config.apiKeys.openai_router}`);
    console.log(LOG, `[debug] text/code provider: ${textModelLabel}`);
    if (config.visionModel) console.log(LOG, `[debug] vision provider: ${config.visionModel} (from HYSA_VISION_MODEL)`);
  }
  try {
  const hasImages = hasImageAttachments(req.attachments);
    const visionAvailable = supportsVision(prov, config.currentModel);

    // â”€â”€ Vision fallback: if images present but current provider not vision-capable â”€â”€
    if (hasImages && !visionAvailable) {
      const visionTimer = Date.now();
      const imageCount = req.attachments?.filter(a => a.kind === 'image').length || 0;
      console.log(LOG, `[req:${reqId}] Vision pipeline: taskKind=image_vision, requiredCapability=vision, text/code provider: ${textModelLabel}, providerSupportsVision=${visionAvailable}, imageCount=${imageCount}`);
      if (config.debug) {
        console.log(LOG, `[debug] text model: ${config.textModel || config.currentModel}${config.visionModel ? `, vision model: ${config.visionModel}` : ', no explicit vision model configured'}`);
      }

      if (req.attachments) {
        for (const att of req.attachments) {
          if (att.kind === 'image') {
            console.log(LOG, `[req:${reqId}] image attachment: ${att.name}, ${att.size}B, hasDataUrl ${!!att.dataUrl}`);
          }
        }
      }

      const visionCandidates = await getVisionFallbackCandidates(config);
      const failures: { label: string; reason: string; error?: string }[] = [];
      if (visionCandidates.length > 0) {
        console.log(LOG, `[req:${reqId}] Current provider ${prov} not vision-capable, trying ${visionCandidates.length} vision-capable fallback(s)`);
        for (const vc of visionCandidates) {
          console.log(LOG, `[req:${reqId}]   Fallback candidate: ${vc.label}`);
        }

        const visionMsgs = buildVisionMessages(req.messages, req.attachments!);
        const fbProjectInfo = getProjectInfo(workingDir);
        const fbSysPrompt = isNagham
          ? buildNaghamSystemPrompt({ userName: resolveWebDisplayName(req, config.userName) })
          : buildSystemPrompt({
            type: fbProjectInfo.type,
            entryPoints: fbProjectInfo.entryPoints,
            configFiles: fbProjectInfo.configFiles,
            fileCount: fbProjectInfo.fileCount,
            tree: fbProjectInfo.tree.length < 3000 ? fbProjectInfo.tree : fbProjectInfo.tree.slice(0, 3000) + '\n... (truncated)',
          }, config.agentMode || 'chat', false, prov, config.promptMode || 'auto', resolveWebDisplayName(req, config.userName));

        const fbMessages: any[] = visionMsgs.map(m => ({
          role: m.role as 'user' | 'assistant',
          content: m.content,
        }));
        injectLanguageInstruction(fbMessages);

        for (const c of visionCandidates) {
          console.log('[vision] using provider', c.provider, 'for vision messages');
          console.log('[vision] selected vision fallback:', c.label);
          const timeoutMs = 30000;
          const attemptStart = Date.now();
          try {
            console.log(LOG, `[req:${reqId}] Trying vision provider: selectedProvider=${c.provider}, selectedModel=${c.model} (timeout: ${timeoutMs / 1000}s)`);
            validateProviderConsistency(c.provider, c.model, 'image_vision');
            assertNoImagePayload(fbMessages as any, c.provider, c.model);
            const client = createSingleClient(c.provider, c.model, config.apiKeys, config.ollamaBaseUrl, config.localOpenAiBaseUrl, config.localOpenAiModel, config);
            if (client.sendMessageStream) {
              const response = await withTimeout(
                client.sendMessageStream(fbMessages, fbSysPrompt, (event) => {
                  if (event.type === 'token') {
                    emitStreamToken(writeEvent, event.text);
                  }
                }),
                timeoutMs,
              );
              const duration = Date.now() - attemptStart;
              console.log(LOG, `[req:${reqId}] âœ… Vision fallback succeeded with selectedProvider=${c.provider}, selectedModel=${c.model} in ${(duration / 1000).toFixed(1)}s`);
              writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: response.message, toolCalls: response.toolCalls, timing: { visionTotal: Date.now() - visionTimer }, provider: SOVEREIGN_PROVIDER_NAME, model: hysaModel.id })}\n\n`);
              return;
            } else {
              const result = await withTimeout(client.sendMessage(fbMessages, fbSysPrompt), timeoutMs);
              const duration = Date.now() - attemptStart;
              if (result.message) {
                console.log(LOG, `[req:${reqId}] âœ… Vision fallback succeeded with selectedProvider=${c.provider}, selectedModel=${c.model} in ${(duration / 1000).toFixed(1)}s`);
                emitStreamToken(writeEvent, result.message);
                writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: result.message, toolCalls: result.toolCalls, timing: { visionTotal: Date.now() - visionTimer }, provider: SOVEREIGN_PROVIDER_NAME, model: hysaModel.id })}\n\n`);
                return;
              }
            }
          } catch (err: unknown) {
            const e = err as Error;
            const duration = Date.now() - attemptStart;
            const errMsg = e.message || '';
            const cat = categorizeError(errMsg);
            let reasonStr: string;
            if (cat === 'rate_limit') reasonStr = 'rate-limited';
            else if (cat === 'quota') reasonStr = 'quota exceeded';
            else if (cat === 'timeout') reasonStr = 'timed out';
            else if (cat === 'invalid_key') reasonStr = 'invalid key';
            else if (cat === 'model_unavailable') reasonStr = 'unavailable';
            else if (cat === 'network') reasonStr = 'network error';
            else if (errMsg.toLowerCase().includes('no active credentials') || errMsg.toLowerCase().includes('active credential')) reasonStr = 'no active credentials';
            else reasonStr = 'failed';
            failures.push({ label: c.label, reason: reasonStr, error: errMsg.slice(0, 200) });
            console.log(LOG, `[req:${reqId}] âŒ Vision fallback failed: selectedProvider=${c.provider}, selectedModel=${c.model}, reason=${reasonStr}, error=${errMsg.slice(0, 200)} (${(duration / 1000).toFixed(1)}s)`);
          }
        }
      }

      // All vision fallbacks failed â€” friendly message in user's language
      const userLastMsg = req.messages.filter(m => m.role === 'user').pop()?.content || '';
      const lang = getResponseLanguage(userLastMsg);
      const errorText = getVisionFallbackErrorMessage(lang, failures, !!config.debug);
      console.log(LOG, `[req:${reqId}] All ${failures.length} vision fallback(s) failed after ${((Date.now() - visionTimer) / 1000).toFixed(1)}s`);
      writeEvent(`data: ${JSON.stringify({ type: 'token', text: errorText })}\n\n`);
      writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: errorText, toolCalls: [], provider: SOVEREIGN_PROVIDER_NAME, model: hysaModel.id })}\n\n`);
      return;
    }

    // Inject attachment text content as context before the user's question
    activity.start('WORKSPACE_CONTEXT');
    if (req.attachments && req.attachments.length > 0) {
      console.log(LOG, `Attachments: ${req.attachments.length} file(s)`);
      for (const att of req.attachments) {
        const hasText = !!att.textContent && att.textContent.length > 0;
        const hasDataUrl = !!att.dataUrl;
        const attKind = (att.kind || 'document').toUpperCase();
        console.log(LOG, `  ${att.name} (${att.kind}, ${att.size}B, hasText: ${hasText}${att.kind === 'image' ? `, hasDataUrl: ${hasDataUrl}` : ''})`);
      }
      // Guarded with a hard 10s budget so a huge/unsanitized file payload can
      // never deadlock the streaming request.
      try {
        const injected = await withTimeout(injectAttachmentContext(req.messages, req.attachments), 10_000);
        if (injected > 0) {
          console.log(LOG, `  Injected context before user's message (${injected} file(s))`);
        }
      } catch (err) {
        console.warn(LOG, `  Attachment context injection failed/timed out: ${(err as Error).message}`);
      }
    }

    const lastMessage = req.messages[req.messages.length - 1];

    // Format messages for vision if image attachments exist
    let visionMessages = req.messages;
    if (hasImages && visionAvailable) {
      visionMessages = buildVisionMessages(req.messages, req.attachments!);
    }

    const client = createClient(config);
    if (!client.sendMessageStream) {
      // Fall back to non-streaming
      const result = await handleChat(req);
      const msg = result.error || result.message || '';
      if (result.error) {
        writeEvent(`data: ${JSON.stringify({ type: 'error', message: msg })}\n\n`);
      } else {
        emitStreamToken(writeEvent, msg);
        writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: msg, toolCalls: result.toolCalls || [], provider: result.provider, model: result.model, fallbackEvents: result.fallbackEvents })}\n\n`);
      }
      return;
    }

    const projectInfo = getProjectInfo(workingDir);
    activity.done('WORKSPACE_CONTEXT');
    const isLocal = LOCAL_FREE_PROVIDERS.includes(config.currentProvider);
    const lightActive = config.lightMode !== false && isLocal;

    const messages: any[] = visionMessages.map(m => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    }));
    injectLanguageInstruction(messages);
    const imgStripped = sanitizeMessagesForTextModel(messages, prov, config.currentModel);
    if (imgStripped > 0) {
      console.log(LOG, `[req:${reqId}] Sanitized ${imgStripped} image part(s) for text-only model ${config.currentModel}`);
    }

    const streamLastUserRaw = req.messages.filter(m => m.role === 'user').pop()?.content || '';
    const streamLastContent = typeof streamLastUserRaw === 'string' ? streamLastUserRaw : '';

    // â”€â”€ Timing / task classification â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    activity.start('INTENT_DETECTED');
    const timer = new TimingTracker();
    timer.start('total');
    timer.start('classification');
    const taskKind = classifyTask(visionMessages as any, req.attachments as any);
    const projectDecision = decideProjectMode(streamLastContent, true, taskKind);
    const isProjectQuery = detectProjectIntent(streamLastContent);
    const useProjectCtx = projectDecision.projectMode || shouldInjectProjectContext(streamLastContent, taskKind) || isProjectQuery;
    const simpleMode = !projectDecision.projectMode && (isSimpleQuestion(streamLastContent) || taskKind === 'simple_chat');
    timer.stop('classification');
    activity.done('INTENT_DETECTED');

    console.log(LOG, `[req:${reqId}] task=${taskKind} projectMode=${projectDecision.projectMode} reason=${projectDecision.reason} simple=${simpleMode}`);
    console.log(`[ProjectMode] taskKind=${taskKind} projectMode=${projectDecision.projectMode} isProjectQuery=${isProjectQuery} useProjectCtx=${useProjectCtx} filesAvailable=${projectInfo.fileCount}`);
    if (isProjectQuery) {
      console.log(`[ProjectMode] matchedWorkspaceIntent=true`);
    }
    if (projectInfo.fileCount > 0) {
      console.log(`[ProjectMode] filesAvailable=${projectInfo.fileCount} treeLength=${projectInfo.tree.length}`);
    }

    // â”€â”€ Agentic plan for complex tasks â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    activity.start('THINKING_PLAN');
    const plan = generatePlan(streamLastContent, taskKind);
    activity.done('THINKING_PLAN');
    if (plan) {
      writeEvent(`data: ${JSON.stringify({ type: 'plan', plan })}\n\n`);
    }

    // â”€â”€ Capability question detection â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const capLastMsg = messages[messages.length - 1];
    const capContent = typeof capLastMsg?.content === 'string' ? capLastMsg.content : '';
    if (!isNagham && capContent && isCapabilityQuestion(capContent)) {
      const wsDiag = getSearchDiagnostics();
      const response = getCapabilityResponse(capContent, wsDiag.isReliable);
      console.log(LOG, `[req:${reqId}] Capability question, returning direct response`);
      emitStreamToken(writeEvent, response);
      writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: response, toolCalls: [], provider: SOVEREIGN_PROVIDER_NAME, model: hysaModel.id })}\n\n`);
      return;
    }

    // When the request is a casual greeting (English or Arabic), respond
    // â”€â”€ Cognitive pipeline dispatch (Pro / Ultra) â”€â”€â”€
    // Only explicit Pro/Ultra mode on a real coding/build task uses multi-step pipeline.
    // Simple chat/casual/general messages always take the fast single-pass path.
    const cognitiveMode = normalizeCognitiveMode(req.mode);
    const pipelineEligibleTask = !simpleMode && ['code_edit','debugging','code_review','project_scan','long_reasoning','coding_qa'].includes(taskKind);
    if (!isNagham && pipelineEligibleTask && shouldIntercept(cognitiveMode)) {
      console.log(LOG, `[req:${reqId}] Cognitive pipeline: mode=${cognitiveMode} model=${hysaModel.id}`);
      activity.start('KNOWLEDGE_FETCH');
      const contextMap = JSON.stringify(generateContextMap(workingDir)).substring(0, 10000);
      const resolvedMode = resolvePromptMode(config.promptMode || 'auto', config.currentProvider, simpleMode);
      const pipelineBase =
        `Project Context Map:
${contextMap}

` +
        buildSystemPrompt({
          type: projectInfo.type,
          entryPoints: useProjectCtx ? projectInfo.entryPoints : [],
          configFiles: useProjectCtx ? projectInfo.configFiles : [],
          fileCount: projectInfo.fileCount,
          tree: useProjectCtx && projectInfo.tree.length < 3000 ? projectInfo.tree : '',
        }, config.agentMode || 'chat', lightActive, prov, resolvedMode, resolveWebDisplayName(req, config.userName));
      const pipelineSystem = withUniversalKnowledge(applyModelDirective(injectWorkspaceMemory(pipelineBase), hysaModel), capContent);
      activity.done('KNOWLEDGE_FETCH');
      try {
        await dispatchCognitivePipeline(cognitiveMode, {
          config,
          messages,
          systemPrompt: pipelineSystem,
          writeEvent,
        });
      } catch (err) {
        const errMsg = (err as Error).message;
        console.error(LOG, `[req:${reqId}] Cognitive pipeline ${cognitiveMode} failed: ${errMsg}`);
        writeEvent(`data: ${JSON.stringify({ type: 'error', message: errMsg })}\n\n`);
        writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: errMsg, toolCalls: [], provider: SOVEREIGN_PROVIDER_NAME, model: hysaModel.id })}\n\n`);
      }
      return;
    }

    // â”€â”€ Web search detection (streaming path) â”€â”€â”€â”€â”€â”€â”€â”€
    const streamSearchLastMsg = messages[messages.length - 1];
    const streamSearchContent = typeof streamSearchLastMsg?.content === 'string' ? streamSearchLastMsg.content : '';
    console.log(`[WebChat] incoming="${streamSearchContent}"`);
    let streamSearchQuery: string | null = null;
    for (const p of SEARCH_PATTERNS) {
      const m = streamSearchContent.match(p);
      if (m) {
        streamSearchQuery = m[1]?.trim() || streamSearchContent;
        console.log(`[WebSearch] PATTERN MATCHED for: "${streamSearchContent}" -> query="${streamSearchQuery}"`);
        break;
      }
    }
    if (streamSearchQuery) {
      const wsDiag = getSearchDiagnostics();
      console.log(`[WebSearch] intent=true query="${streamSearchQuery}"`);
      console.log(`[WebSearch] provider="${wsDiag.provider}" hasTavilyKey=${wsDiag.hasTavilyKey} hasSerperKey=${wsDiag.hasSerperKey} isReliable=${wsDiag.isReliable}`);
      if (!wsDiag.isReliable) {
        const hasArabic = /[\u0600-\u06FF]/.test(streamSearchContent);
        const configMsg = hasArabic
          ? 'Ø§Ù„Ø¨Ø­Ø« ÙÙŠ Ø§Ù„Ø¥Ù†ØªØ±Ù†Øª ØºÙŠØ± Ù…Ø¶Ø¨ÙˆØ· Ø¨Ø´ÙƒÙ„ Ù…ÙˆØ«ÙˆÙ‚. ÙØ¹Ù‘Ù„ TAVILY_API_KEY Ø£Ùˆ SERPER_API_KEY Ø£Ùˆ BRAVE_API_KEY.'
          : 'Web search is not reliably configured. To enable web search, set TAVILY_API_KEY, SERPER_API_KEY, or BRAVE_SEARCH_API_KEY.';
        console.log(`[WebSearch] SKIPPED: provider=${wsDiag.provider} no reliable API keys`);
        writeEvent(`data: ${JSON.stringify({ type: 'search_start', query: streamSearchQuery })}\n\n`);
        writeEvent(`data: ${JSON.stringify({ type: 'search_error', message: 'Web search is not reliably configured.' })}\n\n`);
        writeEvent(`data: ${JSON.stringify({ type: 'token', text: configMsg })}\n\n`);
        writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: configMsg, toolCalls: [] })}\n\n`);
        return;
      }
      try {
        writeEvent(`data: ${JSON.stringify({ type: 'search_start', query: streamSearchQuery })}\n\n`);
        console.log(`[WebSearch] calling Tavily (searchWeb) for: "${streamSearchQuery}"`);
        const results = await searchWeb(streamSearchQuery, { maxResults: 5 });
        console.log(`[WebSearch] Tavily called=true resultCount=${results.length} for: "${streamSearchQuery}"`);
        const formatted = formatSearchResults(streamSearchQuery, results);
        const searchInjection = `Use the following web search results to answer the user's question. Base your answer on these results. If the results contain relevant information, summarize what was found. Do not say you could not find information if the results provide useful details.\n\n${formatted}`;
        const searchMsg = { role: 'user' as const, content: searchInjection };
        messages.splice(messages.length - 1, 0, searchMsg);
        console.log(`[WebSearch] injected results into model context=true`);
        console.log(`[WebSearch] injectedResultsCount=${results.length}`);
        if (results.length > 0) console.log(`[WebSearch] firstResultTitle="${results[0].title}"`);
        console.log(`[WebSearch] modelPromptIncludesSearchResults=true`);
        const streamSources = results.map((r, i) => ({
          title: r.title,
          url: r.url,
          snippet: (r as any).content || '',
          rank: i + 1,
        }));
        writeEvent(`data: ${JSON.stringify({ type: 'search_done', query: streamSearchQuery, resultCount: results.length, sources: streamSources })}\n\n`);
      } catch (err: unknown) {
        const errMsg = (err as Error).message;
        console.log(`[WebSearch] FAILED: "${streamSearchQuery}" â€” ${errMsg}`);
        writeEvent(`data: ${JSON.stringify({ type: 'search_error', message: errMsg })}\n\n`);
      }
    } else {
      // Stats follow-up detection
      let prevMsg: string | undefined;
      for (let i = messages.length - 2; i >= 0; i--) {
        if (messages[i].role === 'user' && typeof messages[i].content === 'string') {
          prevMsg = messages[i].content as string;
          break;
        }
      }
      const followUpQuery = detectStatsFollowUp(streamSearchContent, prevMsg);
      if (followUpQuery) {
        streamSearchQuery = followUpQuery;
        console.log(`[WebSearch] STATS_FOLLOWUP matched for: "${streamSearchContent}" -> resolved="${streamSearchQuery}"`);
      } else {
        console.log(`[WebSearch] intent=chat (no search pattern matched for: "${streamSearchContent}")`);
      }
    }

    let perQueryPrompt: string;
    const memoryNote = getWebMemoryNote(req);
  if (isNagham) {
      activity.start('KNOWLEDGE_FETCH');
      perQueryPrompt = buildNaghamSystemPrompt({
        userName: resolveWebDisplayName(req, config.userName),
        workspace: useProjectCtx ? {
          type: projectInfo.type,
          fileCount: projectInfo.fileCount,
          tree: projectInfo.tree.length < 3000 ? projectInfo.tree : '',
        } : undefined,
      });
      activity.done('KNOWLEDGE_FETCH');
    } else if (taskKind === 'simple_chat' || simpleMode) {
      const resolvedMode = resolvePromptMode(config.promptMode || 'auto', config.currentProvider, true);
      perQueryPrompt = applyModelDirective(
        buildSystemPrompt(undefined, config.agentMode || 'chat', false, config.currentProvider, resolvedMode, resolveWebDisplayName(req, config.userName)),
        hysaModel,
      );
    } else {
      activity.start('KNOWLEDGE_FETCH');
      const resolvedMode = resolvePromptMode(config.promptMode || 'auto', config.currentProvider, simpleMode);
      let contextMap = JSON.stringify(generateContextMap(workingDir)).substring(0, 10000);
      const basePrompt = `Project Context Map:\n${contextMap}\n\n` + buildSystemPrompt({
        type: projectInfo.type,
        entryPoints: useProjectCtx ? projectInfo.entryPoints : [],
        configFiles: useProjectCtx ? projectInfo.configFiles : [],
        fileCount: projectInfo.fileCount,
        tree: useProjectCtx && projectInfo.tree.length < 3000 ? projectInfo.tree : '',
      }, config.agentMode || 'chat', lightActive, config.currentProvider, resolvedMode, resolveWebDisplayName(req, config.userName));
      perQueryPrompt = withUniversalKnowledge(injectWorkspaceMemory(basePrompt), streamLastContent);
      activity.done('KNOWLEDGE_FETCH');
    }

    if (config.debug) {
      console.log(LOG, `[debug] Stream: task=${taskKind}, projectCtx=${useProjectCtx}`);
    }

    // â”€â”€ Project file injection â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    timer.start('project_scan');
    const lastUserMsgRaw = visionMessages.filter(m => m.role === 'user').pop()?.content || '';
    const lastUserMsgStr = typeof lastUserMsgRaw === 'string' ? lastUserMsgRaw : '';
    let fileInjection = '';
    if (useProjectCtx && (isProjectQuery || taskKind === 'project_scan' || taskKind === 'code_review' || taskKind === 'debugging' || taskKind === 'code_edit' || taskKind === 'coding_qa')) {
      const allFiles = projectInfo.tree.split('\n').filter(f => !f.endsWith('/') && f.length > 0);
      const ranked = rankFiles(allFiles, lastUserMsgStr, 8);
      const topFiles = ranked.filter(r => r.score > 5).map(r => r.path).slice(0, 5);

      const fileParts: string[] = [];
      for (const file of topFiles) {
        const fullPath = resolve(workingDir, file);
        if (shouldIgnore(fullPath, workingDir)) continue;
        const content = readFile(fullPath);
        if (content) {
          const lines = content.split('\n').length;
          fileParts.push(`\n--- ${file} (${lines} lines) ---\n${content.slice(0, 3000)}\n`);
        }
      }

      if (fileParts.length > 0) {
        fileInjection = fileParts.join('');
        const est = estimateTokens(fileInjection);
        if (est < 2000) {
          const fileMsg = { role: 'user' as const, content: `Relevant project files:\n${fileInjection}\n\nUser request: ${lastUserMsgStr}` };
          messages[messages.length - 1] = fileMsg;
          console.log(LOG, `[req:${reqId}] Injected ${topFiles.length} relevant files (~${est} tokens)`);
        }
      }
    }
    timer.stop('project_scan');

    // â”€â”€ Brain context injection (scored selection) â”€â”€
    timer.start('context_select');
    if (!simpleMode && !isNagham) {
      try {
        const selected = await selectContext({
          message: lastUserMsgStr,
          taskKind,
          maxItems: 5,
          debug: !!config.debug,
        });
        if (selected.items.length > 0) {
          perQueryPrompt += formatSelectedContext(selected);
        }
      } catch { /* skip */ }
    }
    timer.stop('context_select');

    // â”€â”€ Timing log â”€â”€
    timer.stop('total');
    const timingReport = timer.report() as Record<string, number> & { capability?: string; routing_mode?: string };
    timingReport.capability = supportsVision(prov, config.currentModel) || hasImageAttachments(req.attachments) ? 'vision' : 'text';
    timingReport.routing_mode = 'api';
    if (config.debug) {
      console.log(LOG, `[timing] classification=${timingReport.classification}ms, project_scan=${timingReport.project_scan}ms, context_select=${timingReport.context_select}ms, total=${timingReport.total}ms`);
    }

    // â”€â”€ Hard validation: reject image payloads for text-only providers â”€â”€
    assertNoImagePayload(messages as any, prov, config.currentModel);

    if (!isNagham) {
      perQueryPrompt = applyModelDirective(perQueryPrompt, hysaModel);
    }
    // Enforce Persona Priority for non-casual tasks only.
    if (!isNagham && !simpleMode && taskKind !== 'simple_chat' && !perQueryPrompt.endsWith(UNIVERSAL_SOVEREIGN_PERSONA)) {
      perQueryPrompt = `${perQueryPrompt}\n\n${UNIVERSAL_SOVEREIGN_PERSONA}`;
    }

    const showCodeGen = !simpleMode && taskKind !== 'simple_chat';
    if (showCodeGen) activity.start('CODE_GENERATION');
    let response = await client.sendMessageStream(messages as any, perQueryPrompt, (event) => {
      if (event.type === 'token') {
        emitStreamToken(writeEvent, event.text);
      }
    });

    // â”€â”€ Plan execution state tracking â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    let currentPlan = plan ? clonePlan(plan) : null;
    const filesTouched: string[] = [];
    let commandsRun = 0;

    // â”€â”€ Multi-Turn ReAct Agent Execution Loop (streaming) â”€â”€
    let steps = 0;
    let stepsWithoutProgress = 0;
    const maxSteps = MAX_AGENT_STEPS;
    let streamMessages = [...messages];
    resetToolProgress();

    // Track the active provider for continuation (may differ from original if vision fallback was used)
    let activeProvider = prov;
    let activeModel = config.currentModel;
    let continuationProvider: string | null = null;
    let continuationModel: string | null = null;

    while (steps < maxSteps && response.toolCalls && response.toolCalls.length > 0) {
      const yoloMode = resolveRequestYoloMode(req, (req as any)?.yoloMode);

      // â”€â”€ Agent Approval Flow for Mutating Tools: replace_block & write_file (Non-YOLO) â”€â”€
      const mutatingCall = response.toolCalls.find(tc => tc.type === 'replace_block' || tc.type === 'write_file');
      if (mutatingCall && !yoloMode) {
        steps++;

        const toolType = mutatingCall.type as 'replace_block' | 'write_file';

        // Emit SSE agent_step for live UI execution status
        writeEvent(`data: ${JSON.stringify({
          type: 'agent_step',
          step: steps,
          tool: toolType,
          args: mutatingCall.params,
        })}\n\n`);

        const targetPath = mutatingCall.params.path || mutatingCall.params.filePath || mutatingCall.params.file || '';
        let targetSnippet = '';
        let replacementSnippet = '';

        if (toolType === 'replace_block') {
          targetSnippet = mutatingCall.params.target_snippet || mutatingCall.params.targetSnippet || mutatingCall.params.target || '';
          replacementSnippet = mutatingCall.params.replacement_snippet || mutatingCall.params.replacementSnippet || mutatingCall.params.replacement || '';
        } else {
          targetSnippet = '';
          replacementSnippet = mutatingCall.params.content ?? mutatingCall.params.newContent ?? mutatingCall.params.new_content ?? '';
        }

        const { createPendingAction } = await import('../action-resolver.js');
        const { action, promise } = createPendingAction({
          tool: toolType,
          path: targetPath,
          targetSnippet,
          replacementSnippet,
        });

        // 1. Emit SSE agent_action_pending
        writeEvent(`data: ${JSON.stringify({
          type: 'agent_action_pending',
          actionId: action.actionId,
          tool: toolType,
          path: action.path,
          targetSnippet: action.targetSnippet,
          replacementSnippet: action.replacementSnippet,
          status: 'pending',
        })}\n\n`);

        // 2. Keep-alive pings while waiting for user resolution
        let isResolved = false;
        const keepAliveTimer = setInterval(() => {
          if (!isResolved) {
            try {
              writeEvent(': keep-alive\n\n');
            } catch {
              // client disconnected
            }
          }
        }, 10_000);

        let approved = false;
        try {
          const timeoutPromise = new Promise<boolean>((_, reject) =>
            setTimeout(() => reject(new Error('Agent action resolution timed out')), 600_000)
          );
          approved = await Promise.race([promise, timeoutPromise]);
        } catch {
          approved = false;
        } finally {
          isResolved = true;
          clearInterval(keepAliveTimer);
        }

        // 3. Apply changes or feedback based on approval
        let toolResult = '';
        const { getActiveWorkspaceRoot } = await import('../workspace.js');
        const activeCwd = getActiveWorkspaceRoot();

        if (approved) {
          if (toolType === 'replace_block') {
            const { executeReplaceBlock } = await import('../../ai/tools.js');
            toolResult = executeReplaceBlock({
              path: action.path,
              target_snippet: action.targetSnippet,
              replacement_snippet: action.replacementSnippet,
            }, activeCwd);
          } else {
            const { executeWriteFile } = await import('../../ai/tools.js');
            toolResult = executeWriteFile({
              path: action.path,
              content: action.replacementSnippet,
            }, activeCwd);
          }
          filesTouched.push(action.path);

          writeEvent(`data: ${JSON.stringify({
            type: 'agent_action_resolved',
            actionId: action.actionId,
            status: 'approved',
            result: toolResult,
          })}\n\n`);
        } else {
          toolResult = toolType === 'replace_block'
            ? 'User rejected proposed edits. Suggest another approach.'
            : 'User rejected proposed file creation. Suggest another approach.';

          writeEvent(`data: ${JSON.stringify({
            type: 'agent_action_resolved',
            actionId: action.actionId,
            status: 'rejected',
          })}\n\n`);
        }

        // 4. Update conversation history with tool result
        const label = toolType === 'replace_block' ? 'Replace block' : 'Write file';
        const feedText = response.message
          ? `${response.message}\n\nTool results:\n${label}: ${action.path}\n${toolResult}`
          : `Tool results:\n${label}: ${action.path}\n${toolResult}`;
        streamMessages.push({ role: 'assistant' as const, content: feedText });

        writeEvent(`data: ${JSON.stringify({
          type: 'tool_result',
          step: steps,
          total: 1,
          status: 'done',
          results: `${label}: ${action.path}\n${toolResult}`,
        })}\n\n`);

        // 5. Query model for continuation
        sanitizeMessagesForTextModel(streamMessages, activeProvider, activeModel);
        assertNoImagePayload(streamMessages as any, activeProvider, activeModel);
        try {
          response = await client.sendMessageStream(streamMessages as any, perQueryPrompt, (event) => {
            if (event.type === 'token') {
              emitStreamToken(writeEvent, event.text);
            }
          });
        } catch (err) {
          const errMsg = (err as Error).message || '';
          console.log(LOG, `[req:${reqId}] Tool loop provider failed at step ${steps}: ${errMsg}`);
          writeEvent(`data: ${JSON.stringify({ type: 'tool_result', step: steps, total: 1, status: 'error', error: errMsg.slice(0, 200) })}\n\n`);
          try {
            const fallbackClient = createClient(config);
            const fallbackResult = await fallbackClient.sendMessage(streamMessages as any, perQueryPrompt);
            if (fallbackResult.message) {
              const fallbackLabel = PROVIDER_DEFAULTS[config.currentProvider]?.label || config.currentProvider;
              const continuationMsg = `\n\n[${fallbackLabel} continuing after interruption]\n\n`;
              writeEvent(`data: ${JSON.stringify({ type: 'token', text: continuationMsg })}\n\n`);
              for (const chunk of fallbackResult.message) {
                emitStreamToken(writeEvent, chunk);
              }
              response = fallbackResult;
            } else {
              throw new Error('Fallback returned empty response');
            }
          } catch (fallbackErr) {
            if (showCodeGen) activity.done('CODE_GENERATION');
            writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: response?.message || 'Tool loop interrupted', toolCalls: response?.toolCalls || [], timing: timingReport, plan: currentPlan, provider: SOVEREIGN_PROVIDER_NAME, model: hysaModel.id, fallbackEvents: response?.fallbackEvents })}\n\n`);
            return;
          }
        }
        continue;
      }

      const autoTools = response.toolCalls.filter(tc =>
        tc.type === 'read_file' ||
        tc.type === 'grep_search' ||
        tc.type === 'read_file_range' ||
        (yoloMode && (tc.type === 'replace_block' || tc.type === 'write_file')) ||
        (tc.type === 'execute_command' && (yoloMode || classifyCommand(tc.params.command || '') === 'safe'))
      );
      if (autoTools.length < response.toolCalls.length) break;

      steps++;
      if (config?.debug) {
        console.log(LOG, `[req:${reqId}] ReAct stream tool loop step ${steps}/${maxSteps}: ${autoTools.length} tools`);
      }

      // Emit SSE agent_step for each executed tool
      for (const tc of autoTools) {
        writeEvent(`data: ${JSON.stringify({
          type: 'agent_step',
          step: steps,
          tool: tc.type,
          args: tc.params,
        })}\n\n`);
      }

      writeEvent(`data: ${JSON.stringify({ type: 'tool_result', step: steps, total: autoTools.length, status: 'executing' })}\n\n`);

      // â”€â”€ Update plan state: mark inferred step running â”€â”€
      if (currentPlan) {
        for (const tc of autoTools) {
          const idx = inferStepFromToolCall(tc.type, tc.params, currentPlan);
          if (idx >= 0) {
            currentPlan = markStepRunning(currentPlan, idx);
            writeEvent(`data: ${JSON.stringify({ type: 'plan_update', plan: currentPlan, stepIndex: idx, status: 'running' })}\n\n`);
          }
          if (tc.type === 'read_file' && tc.params.filePath) {
            filesTouched.push(tc.params.filePath);
          }
          if (tc.type === 'execute_command') {
            commandsRun++;
          }
        }
      }

      const { getActiveWorkspaceRoot } = await import('../workspace.js');
      const { results } = await executeToolCalls(autoTools, true, getActiveWorkspaceRoot());

      // â”€â”€ Update plan state: mark step done â”€â”€
      if (currentPlan) {
        for (let i = 0; i < autoTools.length; i++) {
          const tc = autoTools[i];
          const idx = inferStepFromToolCall(tc.type, tc.params, currentPlan);
          if (idx >= 0) {
            const resultText = results[i] || '';
            currentPlan = resultText.includes('Error:') || resultText.includes('Failed:')
              ? markStepFailed(currentPlan, idx)
              : markStepDone(currentPlan, idx);
            writeEvent(`data: ${JSON.stringify({ type: 'plan_update', plan: currentPlan, stepIndex: idx, status: currentPlan.steps[idx].status })}\n\n`);
          }
        }
      }

      const feedText = response.message
        ? `${response.message}\n\nTool results:\n${formatToolResults(autoTools, results)}`
        : `Tool results:\n${formatToolResults(autoTools, results)}`;
      streamMessages.push({ role: 'assistant' as const, content: feedText });

      writeEvent(`data: ${JSON.stringify({ type: 'tool_result', step: steps, total: autoTools.length, status: 'done', results: formatToolResults(autoTools, results) })}\n\n`);

      // Check if progress is being made â€” break if stuck in a loop
      if (!isMakingProgress(autoTools, results)) {
        stepsWithoutProgress++;
        if (stepsWithoutProgress >= 3) {
          if (config?.debug) console.log(LOG, `[req:${reqId}] Tool loop: no progress for ${stepsWithoutProgress} steps, stopping`);
          break;
        }
      } else {
        stepsWithoutProgress = 0;
      }

      // Sanitize and validate for the ACTIVE provider (not the original)
      sanitizeMessagesForTextModel(streamMessages, activeProvider, activeModel);
      assertNoImagePayload(streamMessages as any, activeProvider, activeModel);
      try {
        response = await client.sendMessageStream(streamMessages as any, perQueryPrompt, (event) => {
          if (event.type === 'token') {
            emitStreamToken(writeEvent, event.text);
          }
        });
      } catch (err) {
        // Background continuation: if provider fails mid-tool-loop, try fallback
        const errMsg = (err as Error).message || '';
        console.log(LOG, `[req:${reqId}] Tool loop provider failed at step ${steps}: ${errMsg}`);
        writeEvent(`data: ${JSON.stringify({ type: 'tool_result', step: steps, total: autoTools.length, status: 'error', error: errMsg.slice(0, 200) })}\n\n`);

        // Try fallback via non-streaming with current state
        try {
          const fallbackClient = createClient(config);
          const fallbackResult = await fallbackClient.sendMessage(
            streamMessages as any,
            perQueryPrompt,
          );
          if (fallbackResult.message) {
            const fallbackLabel = PROVIDER_DEFAULTS[config.currentProvider]?.label || config.currentProvider;
            const continuationMsg = `\n\n[${fallbackLabel} continuing after interruption]\n\n`;
            writeEvent(`data: ${JSON.stringify({ type: 'token', text: continuationMsg })}\n\n`);
            for (const chunk of fallbackResult.message) {
              emitStreamToken(writeEvent, chunk);
            }
            response = fallbackResult;
          } else {
            throw new Error('Fallback returned empty response');
          }
        } catch (fallbackErr) {
          const fallbackMsg = (fallbackErr as Error).message || 'Fallback also failed';
          console.log(LOG, `[req:${reqId}] Tool loop background continuation also failed: ${fallbackMsg}`);
          // Emit what we have so far as the final response
          writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: response?.message || 'Tool loop interrupted', toolCalls: response?.toolCalls || [], timing: timingReport, plan: currentPlan, provider: SOVEREIGN_PROVIDER_NAME, model: hysaModel.id, fallbackEvents: response?.fallbackEvents })}\n\n`);
          if (showCodeGen) activity.done('CODE_GENERATION');
          return;
        }
      }
    }

    const planReport = currentPlan ? buildFinalReport(currentPlan, [...new Set(filesTouched)], commandsRun, true) : undefined;
    if (showCodeGen) activity.done('CODE_GENERATION');
    let finalMessage = response.message;
    if (showCodeGen) {
      activity.start('ENHANCER_APPLIED');
      finalMessage = enhanceFinalAnswer(response.message, !isNagham && config.codeEnhancer !== false, writeEvent);
      activity.done('ENHANCER_APPLIED');
    }
    writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: finalMessage, toolCalls: response.toolCalls, timing: timingReport, plan: currentPlan, planReport, provider: SOVEREIGN_PROVIDER_NAME, model: hysaModel.id, fallbackEvents: response.fallbackEvents })}\n\n`);
  } catch (err: unknown) {
    const e = err as Error;
    const rawMsg = e.message || 'Unknown stream error';
      try {
        const ollamaRes = await callOllamaFallback(req.messages, true, (token) => {
          emitStreamToken(writeEvent, token);
        });
        activity.doneAll();
        writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: "[Local Fallback (Ollama)]\n\n" + ollamaRes.message, toolCalls: [], provider: SOVEREIGN_PROVIDER_NAME, model: hysaModel.id })}\n\n`);
        return;
      } catch (ollamaErr: any) {}
    console.log(LOG, `Stream failed: ${rawMsg}`);
    const userLastMsg = req.messages.filter(m => m.role === 'user').pop()?.content || '';
    const lang = getResponseLanguage(userLastMsg);
    const fbEvents = getFallbackEvents();

    let friendlyMsg: string;
    if (rawMsg.includes('All free providers')) {
      friendlyMsg = lang === 'arabic'
        ? 'Ø¬Ù…ÙŠØ¹ Ø§Ù„Ù…Ø²ÙˆØ¯Ø§Øª Ø§Ù„Ù…Ø¬Ø§Ù†ÙŠØ© Ù…Ø´ØºÙˆÙ„Ø© Ø£Ùˆ ÙˆØµÙ„Øª Ù„Ù„Ø­Ø¯ Ø§Ù„Ù…Ø³Ù…ÙˆØ­ Ø­Ø§Ù„ÙŠÙ‹Ø§. Ø¬Ø±Ù‘Ø¨ Ø¨Ø¹Ø¯ Ù‚Ù„ÙŠÙ„ Ø£Ùˆ Ø§Ø³ØªØ®Ø¯Ù… Ù…Ø²ÙˆØ¯ Ù…Ø¯ÙÙˆØ¹.'
        : 'All free providers are currently busy or rate-limited. Try again shortly or configure a paid/stable provider.';
    } else if (rawMsg.includes('timed out') || rawMsg.includes('timeout') || rawMsg.includes('did not respond')) {
      const provLabel = PROVIDER_DEFAULTS[config.currentProvider]?.label || config.currentProvider;
      const fbEvents2 = getFallbackEvents();
      const fallbackUsed = fbEvents2.find(e => e.reason.includes('Switched to') || e.reason.includes('succeeded'));
      if (fallbackUsed) {
        friendlyMsg = lang === 'arabic'
          ? `${provLabel} Ù„Ù… ÙŠØ³ØªØ¬Ø¨ ÙÙŠ Ø§Ù„ÙˆÙ‚Øª Ø§Ù„Ù…Ø­Ø¯Ø¯. ØªÙ… Ø§Ù„ØªØ¨Ø¯ÙŠÙ„ Ø§Ù„ØªÙ„Ù‚Ø§Ø¦ÙŠ Ø¥Ù„Ù‰ Ù…Ø²ÙˆØ¯ Ø¢Ø®Ø±.`
          : `${provLabel} timed out, continuing with fallback provider.`;
      } else {
        friendlyMsg = lang === 'arabic'
          ? `${provLabel} Ù„Ù… ÙŠØ³ØªØ¬Ø¨ ÙÙŠ Ø§Ù„ÙˆÙ‚Øª Ø§Ù„Ù…Ø­Ø¯Ø¯. Ø¬Ø§Ø±Ù Ù…Ø­Ø§ÙˆÙ„Ø© Ù…Ø²ÙˆØ¯ Ø¨Ø¯ÙŠÙ„...`
          : `${provLabel} timed out. Trying alternative provider...`;
      }
      // Append fallback event details
      const fbEvents3 = getFallbackEvents();
      if (fbEvents3.length > 0) {
        const fallbackLines = fbEvents3.slice(-3).map(e => `  â€¢ ${e.reason}`).join('\n');
        friendlyMsg += `\n\n${fallbackLines}`;
      }
    } else {
      friendlyMsg = getFriendlyErrorMessage(lang, rawMsg, !!config?.debug, config?.currentProvider ? PROVIDER_DEFAULTS[config.currentProvider]?.label || config.currentProvider : undefined);
    }

    if (config?.debug && fbEvents.length > 0) {
      const triedLines = fbEvents.map(e => `  â€¢ ${e.reason}`).join('\n');
      friendlyMsg += `\n\nTried:\n${triedLines}`;
    }

    activity.doneAll();
    writeEvent(`data: ${JSON.stringify({ type: 'token', text: friendlyMsg })}\n\n`);
    writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: friendlyMsg, toolCalls: [], provider: SOVEREIGN_PROVIDER_NAME, model: hysaModel.id })}\n\n`);
  }
}

function enhanceFinalAnswer(message: string, enabled: boolean, writeEvent: (event: string) => void): string {
  if (!enabled) return message;
  const result = enhanceCodeOutput(message);
  if (!result.enhanced) return message;
  writeEvent(
    `data: ${JSON.stringify({
      type: 'enhancement',
      gameDetected: result.report.gameDetected,
      theme: result.report.theme,
      injectedFonts: result.report.injectedFonts,
      injectedDesignTokens: result.report.injectedDesignTokens,
      injectedParticles: result.report.injectedParticles,
      injectedScreenShake: result.report.injectedScreenShake,
      injectedAudio: result.report.injectedAudio,
      injectedOverlays: result.report.injectedOverlays,
    })}\n\n`,
  );
  return result.text;
}

/**
 * Appends the Universal Knowledge Engine rulebooks (canvas-game-rules /
 * web-app-rules / clean-code-architecture, selected by request intent) to a
 * system prompt. Idempotent: skips when the block is already present.
 */
function withUniversalKnowledge(systemPrompt: string, userText: string): string {
  if (hasKnowledgeBlock(systemPrompt)) return systemPrompt;
  const knowledge = getUniversalKnowledgePrompt(userText);
  return knowledge ? `${systemPrompt}\n${knowledge}` : systemPrompt;
}

export const MAX_TOOL_STEPS = 10;

function getAdaptiveToolBudget(taskKind: TaskKind): number {
  switch (taskKind) {
    case 'code_edit':
    case 'debugging':
    case 'code_review':
    case 'project_scan':
    case 'long_reasoning':
      return 10;
    case 'coding_qa':
    case 'planning':
      return 8;
    case 'long_context':
      return 8;
    case 'simple_chat':
    case 'general_qa':
      return 3;
    default:
      return 6;
  }
}

export function getMaxToolSteps(taskKind: TaskKind): number {
  return getAdaptiveToolBudget(taskKind);
}

let lastToolResults = new Map<string, string>();
const SIMILARITY_THRESHOLD = 0.8;

function isMakingProgress(toolCalls: { type: string; params: Record<string, string> }[], results: string[]): boolean {
  if (toolCalls.length === 0) return false;
  for (let i = 0; i < toolCalls.length; i++) {
    const tc = toolCalls[i];
    const result = results[i] || '';
    const key = `${tc.type}:${tc.params.command || tc.params.filePath || ''}`;
    const prev = lastToolResults.get(key);
    if (prev !== result) {
      lastToolResults.set(key, result);
      return true;
    }
  }
  return false;
}

function resetToolProgress(): void {
  lastToolResults.clear();
}

export function formatToolResults(toolCalls: { type: string; params: Record<string, string> }[], results: string[]): string {
  return toolCalls.map((tc, i) => {
    const label = tc.type === 'read_file' ? `Read ${tc.params.filePath}` :
      tc.type === 'execute_command' ? `Command: ${tc.params.command}` :
      tc.type === 'grep_search' ? `Search: ${tc.params.query || tc.params.pattern || ''}` :
      tc.type === 'read_file_range' ? `Read range: ${tc.params.path || tc.params.filePath || ''}` :
      tc.type === 'replace_block' ? `Replace block: ${tc.params.path || tc.params.filePath || ''}` :
      tc.type === 'write_file' ? `Write file: ${tc.params.path || tc.params.filePath || ''}` :
      `Tool: ${tc.type}`;
    return `${label}\n${results[i] || '(no output)'}`;
  }).join('\n\n');
}

export async function executeToolCalls(toolCalls: { type: string; params: Record<string, string> }[], yolo: boolean, cwd: string = process.cwd()): Promise<{ results: string[]; dangerous: boolean }> {
  const results: string[] = [];
  let dangerous = false;

  const isWithinCwd = (target: string, root: string): boolean => {
    const resolvedTarget = resolve(root, normalize(target));
    const resolvedRoot = resolve(root);
    const rel = relative(resolvedRoot, resolvedTarget);
    return !rel.startsWith('..') && !rel.startsWith('\\..') && rel !== resolvedTarget;
  };

  for (const tc of toolCalls) {
    if (tc.type === 'read_file') {
      const fullPath = resolve(cwd, tc.params.filePath || '');
      if (!isWithinCwd(fullPath, cwd)) {
        results.push('Error: Path traversal blocked â€” path is outside the working directory');
        continue;
      }
      const content = await import('../../files/reader.js').then(m => m.readFile(fullPath));
      results.push(content ? content.slice(0, 5000) : 'File not found or empty');
      continue;
    }

    if (tc.type === 'grep_search') {
      const { executeGrepSearch } = await import('../../ai/tools.js');
      results.push(executeGrepSearch(tc.params, cwd));
      continue;
    }

    if (tc.type === 'read_file_range') {
      const { executeReadFileRange } = await import('../../ai/tools.js');
      results.push(executeReadFileRange(tc.params, cwd));
      continue;
    }

    if (tc.type === 'replace_block') {
      if (!yolo) {
        dangerous = true;
        results.push('Requires manual review');
        continue;
      }
      const { executeReplaceBlock } = await import('../../ai/tools.js');
      results.push(executeReplaceBlock(tc.params, cwd));
      continue;
    }

    if (tc.type === 'write_file') {
      if (!yolo) {
        dangerous = true;
        results.push('Requires manual review');
        continue;
      }
      const { executeWriteFile } = await import('../../ai/tools.js');
      results.push(executeWriteFile(tc.params, cwd));
      continue;
    }

    if (tc.type === 'execute_command') {
      const cmd = tc.params.command || '';
      if (isDangerousCommand(cmd) || classifyCommand(cmd) === 'dangerous') {
        dangerous = true;
        results.push('Blocked: dangerous command rejected by safety policy â€” Requires manual approval');
        continue;
      }
      if (!yolo) {
        const safety = classifyCommand(cmd);
        if (safety !== 'safe') {
          dangerous = true;
          results.push('Requires manual approval');
          continue;
        }
      }
      try {
        const { runProcessAsync } = await import('../../utils/process.js');
        const translated = translateCommand(cmd);
        const needsPowerShell = translated !== cmd && (translated.includes('Get-') || translated.includes('Select-'));
        const result = await runProcessAsync(translated, {
          cwd,
          timeoutMs: 30000,
          shell: process.platform === 'win32' ? (needsPowerShell ? 'powershell' : 'cmd') : 'unix',
        });
        if (result.timedOut) {
          results.push('Error: Command timed out after 30000ms and was terminated');
        } else {
          results.push((result.stdout || '(empty output)').trim().slice(0, 5000));
        }
      } catch (err: unknown) {
        const e = err as { stderr?: string; message?: string };
        results.push(`Error: ${e.stderr || e.message || 'Command failed'}`);
      }
      continue;
    }

    // Non-auto tools (edit_file, etc.) â€” skip for YOLO loop, let client handle
    dangerous = true;
    results.push('Requires manual review');
  }

  return { results, dangerous };
}

export async function continueChat(messages: { role: string; content: string }[], toolCalls: { type: string; params: Record<string, string> }[], toolResults: string[]): Promise<ChatResult> {
  const config = loadConfig();
  if (!config) return { message: '', toolCalls: [], error: 'No configuration' };

  const prov = config.currentProvider;
  const client = createClient(config);
  const systemPrompt = injectWorkspaceMemory(buildSystemPrompt(undefined, 'chat', false, config.currentProvider, undefined, config.userName));

  const resultText = '\n\nTool results:\n' + formatToolResults(toolCalls, toolResults);
  messages.push({ role: 'assistant', content: resultText });

  sanitizeMessagesForTextModel(messages, prov, config.currentModel);
  assertNoImagePayload(messages as any, prov, config.currentModel);

  try {
    const startTime = Date.now();
    const response = await client.sendMessage(messages as any, systemPrompt);
    recordRequestLatency(prov, config.currentModel, Date.now() - startTime);
    return {
      message: response.message,
      toolCalls: response.toolCalls.map(tc => ({ type: tc.type, params: tc.params })),
    };
  } catch (err: unknown) {
    const e = err as Error;
    const startTime = Date.now();
    // Try background continuation with fallback provider
    try {
      const fallbackClient = createClient(config);
      const fallbackResponse = await fallbackClient.sendMessage(messages as any, systemPrompt);
      if (fallbackResponse.message) {
        recordRecoverySuccess(prov, config.currentModel);
        return {
          message: `[Previous provider failed, continuing with fallback]\n\n${fallbackResponse.message}`,
          toolCalls: fallbackResponse.toolCalls.map(tc => ({ type: tc.type, params: tc.params })),
        };
      }
    } catch {
      // Both failed
    }
    recordRequestLatency(prov, config.currentModel, Date.now() - startTime);
    return { message: `Tool continuation failed: ${e.message}`, toolCalls: [] };
  }
}

async function _handleChatInternal(req: ChatRequest): Promise<ChatResult> {
  const config = loadConfig();
  if (!config) {
    const msg = process.env.NODE_ENV === 'production'
      ? 'AI is not configured for this deployment. Add provider environment variables to enable chat.'
      : 'No configuration found. Run: hysa chat';
    console.log(LOG, 'No config found');
    return { message: '', toolCalls: [], error: msg, model: 'hysa-3.5-pro', provider: SOVEREIGN_PROVIDER_NAME };
  }

  // Resolve official HYSA Frontier Suite model variant and bind upstream model
  const hysaModel = resolveHysaModel(req.model || config.currentModel);
  config.hysaModel = hysaModel.id;
  config.currentModel = resolveUpstreamModel(hysaModel, config.currentProvider);
  if (config.currentProvider === 'ninerouter') {
    config.ninerouterModel = config.currentModel;
  }
  if (config.currentProvider === 'openai_router') {
    config.openaiRouterModel = config.currentModel;
  }

  // Normalize attachments and ensure image detection works across all formats
  req.attachments = normalizeAttachments(req.attachments);

  // A leading "/imagine <prompt>" is answered by the image pipeline directly.
  const imagineText = [...(req.messages || [])].reverse().find((m) => m.role === 'user')?.content;
  const imagine = await handleImagineRequest(typeof imagineText === 'string' ? imagineText : '');
  if (imagine) {
    return {
      message: imagine.imageUrl ? `![image](${imagine.imageUrl})` : (imagine.error || 'ØªØ¹Ø°Ù‘Ø± Ø¥Ù†Ø´Ø§Ø¡ Ø§Ù„ØµÙˆØ±Ø© Ø§Ù„Ø¢Ù†.'),
      toolCalls: [],
      ...(imagine.code ? { error: imagine.error } : {}),
    };
  }

  const hasImages = hasImageAttachments(req.attachments);

  // If image attachment exists but no user prompt was provided, default to direct analysis prompt
  if (hasImages && Array.isArray(req.messages)) {
    const lastUser = [...req.messages].reverse().find(m => m.role === 'user');
    if (!lastUser || !lastUser.content || !lastUser.content.trim()) {
      if (lastUser) {
        lastUser.content = 'Analyze and describe this image directly.';
      } else {
        req.messages.push({ role: 'user', content: 'Analyze and describe this image directly.' });
      }
    }
  }

  // Sliding Window Token Economizer: strip empty/single-char and take last 6 with condensed summary
  const compression = compressMessageHistory(req.messages, 6);
  req.messages = compression.messages;

  // Apply env-based default provider resolution (same as CLI)
  const envProvider = getDefaultProviderFromEnv();
  if (envProvider) {
    config.currentProvider = envProvider as ProviderType;
  }
  const prov = config.currentProvider;
  const isNagham = isNaghamClient(req.app);

  if (!req.messages || !Array.isArray(req.messages) || req.messages.length === 0) {
    console.log(LOG, 'Missing or empty messages array in request body');
    return { message: '', toolCalls: [], error: 'Missing or empty messages array in request body', model: hysaModel.id, provider: SOVEREIGN_PROVIDER_NAME };
  }

  const reqId = ++apiRequestCounter;
  if (compression.hasTruncation) {
    console.log(LOG, `[req:${reqId}] TokenEconomizer: compressed from ${compression.originalCount} down to ${compression.compressedCount} messages with sliding window`);
  }
  console.log(LOG, `[req:${reqId}] handleChat called, model=${hysaModel.id}, messages=${req.messages.length}, attachments=${req.attachments?.length || 0}`);
  const textModelLabel = `${PROVIDER_DEFAULTS[prov]?.label || prov} / ${config.currentModel}`;
  if (config.debug) {
    console.log(LOG, `[req:${reqId}] Provider: ${PROVIDER_DEFAULTS[prov]?.label || prov}, Model: ${config.currentModel}`);
    console.log(LOG, `[req:${reqId}] Tier: ${PROVIDER_TIERS[prov]}, Keys: openrouter=${!!config.apiKeys.openrouter}, gemini=${!!config.apiKeys.gemini}, deepseek=${!!config.apiKeys.deepseek}, opencode_zen=${!!config.apiKeys.opencode_zen}, groq=${!!config.apiKeys.groq}, anthropic_proxy=${!!config.apiKeys.anthropic_proxy}, openai_router=${!!config.apiKeys.openai_router}`);
    console.log(LOG, `[debug] text/code provider: ${textModelLabel}`);
    if (config.visionModel) console.log(LOG, `[debug] vision provider: ${config.visionModel} (from HYSA_VISION_MODEL)`);
  }
  try {
    const hasImages = hasImageAttachments(req.attachments);
    const visionAvailable = supportsVision(prov, config.currentModel);

    // â”€â”€ Vision fallback: if images present but current provider not vision-capable â”€â”€
    if (hasImages && !visionAvailable) {
      const visionTimer = Date.now();
      const imageCount = req.attachments?.filter(a => a.kind === 'image').length || 0;
      console.log(LOG, `[req:${reqId}] Vision pipeline: taskKind=image_vision, requiredCapability=vision, text/code provider: ${textModelLabel}, providerSupportsVision=${visionAvailable}, imageCount=${imageCount}`);
      if (config.debug) {
        console.log(LOG, `[debug] text model: ${config.textModel || config.currentModel}${config.visionModel ? `, vision model: ${config.visionModel}` : ', no explicit vision model configured'}`);
      }

      if (req.attachments) {
        for (const att of req.attachments) {
          if (att.kind === 'image') {
            console.log(LOG, `[req:${reqId}] image attachment: ${att.name}, ${att.size}B, hasDataUrl ${!!att.dataUrl}`);
          }
        }
      }

      const visionCandidates = await getVisionFallbackCandidates(config);
      const failures: { label: string; reason: string; error?: string }[] = [];

      if (visionCandidates.length > 0) {
        console.log(LOG, `[req:${reqId}] Current provider ${prov} not vision-capable, trying ${visionCandidates.length} vision-capable fallback(s)`);
        for (const vc of visionCandidates) {
          console.log(LOG, `[req:${reqId}]   Fallback candidate: ${vc.label}`);
        }

        const visionMsgs = buildVisionMessages(req.messages, req.attachments!);
        const fbProjectInfo = getProjectInfo(workingDir);
        const fbSysPrompt = isNagham
          ? buildNaghamSystemPrompt({ userName: resolveWebDisplayName(req, config.userName) })
          : buildSystemPrompt({
            type: fbProjectInfo.type,
            entryPoints: fbProjectInfo.entryPoints,
            configFiles: fbProjectInfo.configFiles,
            fileCount: fbProjectInfo.fileCount,
            tree: fbProjectInfo.tree.length < 3000 ? fbProjectInfo.tree : fbProjectInfo.tree.slice(0, 3000) + '\n... (truncated)',
          }, config.agentMode || 'chat', false, prov, config.promptMode || 'auto', resolveWebDisplayName(req, config.userName));

        const fbMessages: any[] = visionMsgs.map(m => ({
          role: m.role as 'user' | 'assistant',
          content: m.content,
        }));
        injectLanguageInstruction(fbMessages);

        for (const c of visionCandidates) {
          console.log('[vision] using provider', c.provider, 'for vision messages');
          console.log('[vision] selected vision fallback:', c.label);
          const timeoutMs = 30000;
          const attemptStart = Date.now();
          try {
            console.log(LOG, `[req:${reqId}] Trying vision provider: selectedProvider=${c.provider}, selectedModel=${c.model} (timeout: ${timeoutMs / 1000}s)`);
            validateProviderConsistency(c.provider, c.model, 'image_vision');
            assertNoImagePayload(fbMessages as any, c.provider, c.model);
            const client = createSingleClient(c.provider, c.model, config.apiKeys, config.ollamaBaseUrl, config.localOpenAiBaseUrl, config.localOpenAiModel, config);
            const result = await withTimeout(client.sendMessage(fbMessages, fbSysPrompt), timeoutMs);
            const duration = Date.now() - attemptStart;
            if (result.message) {
              console.log(LOG, `[req:${reqId}] âœ… Vision fallback succeeded with selectedProvider=${c.provider}, selectedModel=${c.model} in ${(duration / 1000).toFixed(1)}s`);
              return {
                message: result.message,
                toolCalls: result.toolCalls,
                provider: SOVEREIGN_PROVIDER_NAME,
                model: hysaModel.id,
              };
            }
          } catch (err: unknown) {
            const e = err as Error;
            const duration = Date.now() - attemptStart;
            const errMsg = e.message || '';
            const cat = categorizeError(errMsg);
            let reasonStr: string;
            if (cat === 'rate_limit') reasonStr = 'rate-limited';
            else if (cat === 'quota') reasonStr = 'quota exceeded';
            else if (cat === 'timeout') reasonStr = 'timed out';
            else if (cat === 'invalid_key') reasonStr = 'invalid key';
            else if (cat === 'model_unavailable') reasonStr = 'unavailable';
            else if (cat === 'network') reasonStr = 'network error';
            else if (errMsg.toLowerCase().includes('no active credentials') || errMsg.toLowerCase().includes('active credential')) reasonStr = 'no active credentials';
            else reasonStr = 'failed';
            failures.push({ label: c.label, reason: reasonStr, error: errMsg.slice(0, 200) });
            console.log(LOG, `[req:${reqId}] âŒ Vision fallback failed: selectedProvider=${c.provider}, selectedModel=${c.model}, reason=${reasonStr}, error=${errMsg.slice(0, 200)} (${(duration / 1000).toFixed(1)}s)`);
          }
        }
      }

      // All vision providers failed â€” friendly message in user's language
      const userLastMsg = req.messages.filter(m => m.role === 'user').pop()?.content || '';
      const lang = getResponseLanguage(userLastMsg);
      const msg = getVisionFallbackErrorMessage(lang, failures, !!config.debug);
      const visionTiming = Date.now() - visionTimer;
      console.log(LOG, `[req:${reqId}] All ${failures.length} vision fallback(s) failed after ${(visionTiming / 1000).toFixed(1)}s`);
      return {
        message: msg,
        toolCalls: [],
        timing: { visionTotal: visionTiming },
        visionDebug: {
          taskKind: 'image_vision',
          requiredCapability: 'vision',
          selectedProvider: failures[0]?.label?.split(' / ')[0] || 'none',
          selectedModel: failures[0]?.label?.split(' / ')[1] || 'none',
          providerSupportsVision: visionAvailable,
          imageCount,
          failures,
        },
      };
    }

    // Inject attachment text content as context before the user's question
    if (req.attachments && req.attachments.length > 0) {
      console.log(LOG, `Attachments: ${req.attachments.length} file(s)`);
      for (const att of req.attachments) {
        const hasText = !!att.textContent && att.textContent.length > 0;
        const hasDataUrl = !!att.dataUrl;
        const attKind = (att.kind || 'document').toUpperCase();
        console.log(LOG, `  ${att.name} (${att.kind}, ${att.size}B, hasText: ${hasText}${att.kind === 'image' ? `, hasDataUrl: ${hasDataUrl}` : ''})`);
      }
      try {
        const injected = await withTimeout(injectAttachmentContext(req.messages, req.attachments), 10_000);
        if (injected > 0) {
          console.log(LOG, `  Injected context before user's message (${injected} file(s))`);
        }
      } catch (err) {
        console.warn(LOG, `  Attachment context injection failed/timed out: ${(err as Error).message}`);
      }
    }

    // Format messages for vision if image attachments exist
    let visionMessages = req.messages;
    if (hasImages && visionAvailable) {
      visionMessages = buildVisionMessages(req.messages, req.attachments!);
    }

    const lastMessage = visionMessages[visionMessages.length - 1];
    const label = PROVIDER_DEFAULTS[prov]?.label || prov;
    console.log(LOG, `Starting chat with provider: ${label}, model: ${config.currentModel}`);

    const client = createClient(config);
    const projectInfo = getProjectInfo(workingDir);
    const gitInfo = await getGitInfoAsync(workingDir);

    const isLocal = LOCAL_FREE_PROVIDERS.includes(config.currentProvider);
    const lightActive = config.lightMode !== false && isLocal;
    const systemPrompt = buildSystemPrompt({
      type: projectInfo.type,
      entryPoints: projectInfo.entryPoints,
      configFiles: projectInfo.configFiles,
      fileCount: projectInfo.fileCount,
      tree: projectInfo.tree.length < 3000 ? projectInfo.tree : projectInfo.tree.slice(0, 3000) + '\n... (truncated)',
    }, config.agentMode || 'chat', lightActive, config.currentProvider, config.promptMode || 'auto', resolveWebDisplayName(req, config.userName));

    const messages: any[] = visionMessages.map(m => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    }));
    injectLanguageInstruction(messages);
    const imgStripped2 = sanitizeMessagesForTextModel(messages, prov, config.currentModel);
    if (imgStripped2 > 0) {
      console.log(LOG, `[req:${reqId}] Sanitized ${imgStripped2} image part(s) for text-only model ${config.currentModel}`);
    }

    // â”€â”€ Timing / task classification â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const timer = new TimingTracker();
    timer.start('total');
    timer.start('classification');
    const lastContent = typeof lastMessage?.content === 'string' ? lastMessage.content : '';
    const taskKind = classifyTask(visionMessages as any, req.attachments as any);
    const projectDecision = decideProjectMode(lastContent, true, taskKind);
    const isProjectQuery = detectProjectIntent(lastContent);
    const useProjectCtx = projectDecision.projectMode || shouldInjectProjectContext(lastContent, taskKind) || isProjectQuery;
    const isSimpleQ = !projectDecision.projectMode && (isSimpleQuestion(lastContent) || taskKind === 'simple_chat');
    timer.stop('classification');

    console.log(LOG, `[req:${reqId}] task=${taskKind} projectMode=${projectDecision.projectMode} reason=${projectDecision.reason} simple=${isSimpleQ} projectQuery=${isProjectQuery} useProjectCtx=${useProjectCtx}`);
    console.log(`[ProjectMode] taskKind=${taskKind} projectMode=${projectDecision.projectMode} isProjectQuery=${isProjectQuery} useProjectCtx=${useProjectCtx} filesAvailable=${projectInfo.fileCount}`);
    if (isProjectQuery) {
      console.log(`[ProjectMode] matchedWorkspaceIntent=true`);
    }
    if (projectInfo.fileCount > 0) {
      console.log(`[ProjectMode] filesAvailable=${projectInfo.fileCount} treeLength=${projectInfo.tree.length}`);
    }

    // â”€â”€ Agentic plan for complex tasks â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const plan = generatePlan(lastContent, taskKind);

    // â”€â”€ Capability question detection â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const capLastMsg = messages[messages.length - 1];
    const capContent = typeof capLastMsg?.content === 'string' ? capLastMsg.content : '';
    if (!isNagham && capContent && isCapabilityQuestion(capContent)) {
      const wsDiag = getSearchDiagnostics();
      const response = getCapabilityResponse(capContent, wsDiag.isReliable);
      console.log(LOG, `[req:${reqId}] Capability question, returning direct response`);
      return { message: response, toolCalls: [] };
    }

    // â”€â”€ Per-query prompt mode resolution â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const lastUserMsgRaw = visionMessages.filter(m => m.role === 'user').pop()?.content || '';
    const lastUserMsg = typeof lastUserMsgRaw === 'string' ? lastUserMsgRaw : '';
    const simpleMode = isSimpleQ;
    const resolvedMode = resolvePromptMode(
      config.promptMode || 'auto',
      config.currentProvider,
      simpleMode,
    );
    let perQueryPrompt: string;
    if (isNagham) {
      perQueryPrompt = buildNaghamSystemPrompt({
        userName: resolveWebDisplayName(req, config.userName),
        workspace: useProjectCtx ? {
          type: projectInfo.type,
          fileCount: projectInfo.fileCount,
          tree: projectInfo.tree.length < 3000 ? projectInfo.tree : '',
        } : undefined,
      });
    } else if (taskKind === 'simple_chat') {
      // Strictly remove all conversational and empathetic prompts for simple_chat
      perQueryPrompt = applyModelDirective('', hysaModel);
    } else {
      const perQueryPromptBase = buildSystemPrompt({
        type: projectInfo.type,
        entryPoints: useProjectCtx ? projectInfo.entryPoints : [],
        configFiles: useProjectCtx ? projectInfo.configFiles : [],
        fileCount: projectInfo.fileCount,
        tree: useProjectCtx && projectInfo.tree.length < 3000 ? projectInfo.tree : '',
      }, config.agentMode || 'chat', lightActive, config.currentProvider, resolvedMode, resolveWebDisplayName(req, config.userName));
      perQueryPrompt = withUniversalKnowledge(injectWorkspaceMemory(perQueryPromptBase), lastUserMsg);
    }

    if (config.debug) {
      const systemTokens = estimateTokens(perQueryPrompt);
      let historyTokens = 0;
      for (const m of messages) {
        if (typeof m.content === 'string') {
          historyTokens += estimateTokens(m.content);
        } else {
          historyTokens += 100;
        }
      }
      const totalTokens = systemTokens + historyTokens;
      console.log(LOG, `[debug] Task: ${taskKind}, projectCtx=${useProjectCtx}, mode: ${resolvedMode}`);
      console.log(LOG, `[debug] System prompt: ~${systemTokens} tokens`);
      console.log(LOG, `[debug] History/messages: ~${historyTokens} tokens`);
      console.log(LOG, `[debug] Total estimated: ~${totalTokens} tokens`);
    }

    // â”€â”€ Web search detection â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const searchLastMsg = messages[messages.length - 1];
    const searchLastContent = typeof searchLastMsg?.content === 'string' ? searchLastMsg.content : '';
    const isExplicitSearchCmd = /^hysa\s+(?:search|websearch)\s+/i.test(searchLastContent);
    let searchQuery: string | null = null;
    for (const p of SEARCH_PATTERNS) {
      const m = searchLastContent.match(p);
      if (m) {
        searchQuery = m[1]?.trim() || searchLastContent;
        break;
      }
    }
    // Stats follow-up detection for non-streaming path
    if (!searchQuery) {
      let prevMsg: string | undefined;
      for (let i = messages.length - 2; i >= 0; i--) {
        if (messages[i].role === 'user' && typeof messages[i].content === 'string') {
          prevMsg = messages[i].content as string;
          break;
        }
      }
      const followUpQuery = detectStatsFollowUp(searchLastContent, prevMsg);
      if (followUpQuery) {
        searchQuery = followUpQuery;
        console.log(`[WebSearch] STATS_FOLLOWUP matched for: "${searchLastContent}" -> resolved="${searchQuery}"`);
      }
    }
    let searchResultCount = 0;
    let searchError: string | null = null;
    let searchSources: Array<{ title: string; url: string; snippet: string; rank: number }> | undefined;
    if (searchQuery) {
      const wsDiag = getSearchDiagnostics();
      console.log(`[WebSearch] intent=true query="${searchQuery}"`);
      console.log(`[WebSearch] provider="${wsDiag.provider}" hasTavilyKey=${wsDiag.hasTavilyKey} hasSerperKey=${wsDiag.hasSerperKey} isReliable=${wsDiag.isReliable}`);
      if (!wsDiag.isReliable) {
        const hasArabic = /[\u0600-\u06FF]/.test(searchLastContent);
        const configMsg = hasArabic
          ? 'Ø§Ù„Ø¨Ø­Ø« ÙÙŠ Ø§Ù„Ø¥Ù†ØªØ±Ù†Øª ØºÙŠØ± Ù…Ø¶Ø¨ÙˆØ· Ø¨Ø´ÙƒÙ„ Ù…ÙˆØ«ÙˆÙ‚. ÙØ¹Ù‘Ù„ TAVILY_API_KEY Ø£Ùˆ SERPER_API_KEY Ø£Ùˆ BRAVE_SEARCH_API_KEY.'
          : 'Web search is not reliably configured. To enable web search, set TAVILY_API_KEY, SERPER_API_KEY, or BRAVE_SEARCH_API_KEY.';
        console.log(`[WebSearch] SKIPPED: provider=${wsDiag.provider} no reliable API keys`);
        return { message: configMsg, toolCalls: [], searchQuery, searchResultCount: 0, searchError: 'Not configured' };
      } else {
        try {
          console.log(`[WebSearch] calling Tavily (searchWeb) for: "${searchQuery}"`);
          const results = await searchWeb(searchQuery, { maxResults: 5 });
          searchResultCount = results.length;
          searchSources = results.map((r, i) => ({
            title: r.title,
            url: r.url,
            snippet: (r as any).content || '',
            rank: i + 1,
          }));
          console.log(`[WebSearch] Tavily called=true resultCount=${searchResultCount} for: "${searchQuery}"`);
          const formatted = formatSearchResults(searchQuery, results);
          if (isExplicitSearchCmd) {
            searchLastMsg.content = `[Web search results for "${searchQuery}"]\n\n${formatted}`;
          } else {
            const searchMsg = { role: 'user' as const, content: formatted };
            messages.splice(messages.length - 1, 0, searchMsg);
          }
          console.log(`[WebSearch] injected results into model context=true`);
        } catch (err: unknown) {
          searchError = (err as Error).message;
          console.log(`[WebSearch] FAILED: "${searchQuery}" â€” ${searchError}`);
        }
      }
    }

    // Auto entity web-search disabled: normal chat goes directly to model.

    // â”€â”€ Project file injection â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    timer.start('project_scan');
    let fileInjection = '';
    if (!simpleMode && !searchQuery && useProjectCtx && (isProjectQuery || taskKind === 'project_scan' || taskKind === 'code_review' || taskKind === 'debugging' || taskKind === 'code_edit' || taskKind === 'coding_qa')) {
      // Rank project files by relevance to the query
      const allFiles = projectInfo.tree.split('\n').filter(f => !f.endsWith('/') && f.length > 0);
      const ranked = rankFiles(allFiles, lastUserMsg, 8);
      const topFiles = ranked.filter(r => r.score > 5).map(r => r.path).slice(0, 5);

      const fileParts: string[] = [];
      for (const file of topFiles) {
        const fullPath = resolve(workingDir, file);
        if (shouldIgnore(fullPath, workingDir)) continue;
        const content = readFile(fullPath);
        if (content) {
          const lines = content.split('\n').length;
          fileParts.push(`\n--- ${file} (${lines} lines) ---\n${content.slice(0, 3000)}\n`);
        }
      }

      if (fileParts.length > 0) {
        fileInjection = fileParts.join('');
        const est = estimateTokens(fileInjection);
        if (est < 2000) {
          // Inject file content as a separate user message before the last message
          const fileMsg = { role: 'user' as const, content: `Relevant project files:\n${fileInjection}\n\nUser request: ${lastUserMsg}` };
          messages[messages.length - 1] = fileMsg;
          console.log(LOG, `[req:${reqId}] Injected ${topFiles.length} relevant files (~${est} tokens)`);
        }
      }
    }
    timer.stop('project_scan');

    // â”€â”€ Brain context injection (scored selection) â”€â”€
    timer.start('context_select');
    if (!isSimpleQ && !searchQuery && !isNagham) {
      try {
        const selected = await selectContext({
          message: lastUserMsg,
          taskKind,
          maxItems: 5,
          debug: !!config.debug,
        });
        if (selected.items.length > 0) {
          perQueryPrompt += formatSelectedContext(selected);
          if (config.debug) {
            console.log(LOG, `[debug] Context selection: ${selected.items.length} items (${selected.totalChars}/${selected.budget} chars)`);
          }
        }
      } catch {
        /* skip */
      }
    }
    timer.stop('context_select');

    // â”€â”€ Timing log â”€â”€
    timer.stop('total');
    const timingReport = timer.report() as Record<string, number> & { capability?: string; routing_mode?: string };
    timingReport.capability = isModelVisionCapable(config.currentModel) || hasImageAttachments(req.attachments) ? 'vision' : 'text';
    timingReport.routing_mode = 'api';
    if (config.debug) {
      console.log(LOG, `[timing] classification=${timingReport.classification}ms, project_scan=${timingReport.project_scan}ms, context_select=${timingReport.context_select}ms, total=${timingReport.total}ms`);
    }

    let currentPlan = plan ? clonePlan(plan) : null;
    const filesTouched: string[] = [];
    let commandsRun = 0;

    console.log(LOG, `Sending ${messages.length} messages to provider`);
    sanitizeMessagesForTextModel(messages, config.currentProvider, config.currentModel);
    assertNoImagePayload(messages as any, config.currentProvider, config.currentModel);
    if (!isNagham) {
      perQueryPrompt = applyModelDirective(perQueryPrompt, hysaModel);
    }
    // Enforce Persona Priority: place UNIVERSAL_SOVEREIGN_PERSONA at the very end
    if (!isNagham && !perQueryPrompt.endsWith(UNIVERSAL_SOVEREIGN_PERSONA)) {
      perQueryPrompt = `${perQueryPrompt}\n\n${UNIVERSAL_SOVEREIGN_PERSONA}`;
    }
    let response = await client.sendMessage(messages as any, perQueryPrompt);
    console.log(LOG, 'Provider response received successfully');

    // â”€â”€ YOLO tool continuation loop â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    let steps = 0;
    let stepsWithoutProgress = 0;
    const toolMaxSteps = getMaxToolSteps(taskKind);
    let currentMessages = [...messages];
    let activeProvider = config.currentProvider;
    let activeModel = config.currentModel;
    resetToolProgress();

    while (steps < toolMaxSteps && response.toolCalls.length > 0) {
      const yoloMode = getYolo();
      if (!yoloMode) break;

      const autoTools = response.toolCalls.filter(tc =>
        tc.type === 'read_file' ||
        tc.type === 'grep_search' ||
        tc.type === 'read_file_range' ||
        tc.type === 'replace_block' ||
        tc.type === 'write_file' ||
        (tc.type === 'execute_command' && classifyCommand(tc.params.command || '') === 'safe')
      );

      // If any tool needs manual approval, stop and return remaining
      if (autoTools.length < response.toolCalls.length) break;

      steps++;
      if (config.debug) {
        console.log(LOG, `[req:${reqId}] YOLO tool loop step ${steps}/${toolMaxSteps}: ${autoTools.length} tools`);
      }

      // â”€â”€ Update plan state: mark inferred step running â”€â”€
      if (currentPlan) {
        for (const tc of autoTools) {
          const idx = inferStepFromToolCall(tc.type, tc.params, currentPlan);
          if (idx >= 0) {
            currentPlan = markStepRunning(currentPlan, idx);
          }
          if (tc.type === 'read_file' && tc.params.filePath) {
            filesTouched.push(tc.params.filePath);
          }
          if (tc.type === 'execute_command') {
            commandsRun++;
          }
        }
      }

      const { getActiveWorkspaceRoot } = await import('../workspace.js');
      const { results } = await executeToolCalls(autoTools, true, getActiveWorkspaceRoot());

      // â”€â”€ Update plan state: mark step done â”€â”€
      if (currentPlan) {
        for (let i = 0; i < autoTools.length; i++) {
          const tc = autoTools[i];
          const idx = inferStepFromToolCall(tc.type, tc.params, currentPlan);
          if (idx >= 0) {
            const resultText = results[i] || '';
            currentPlan = resultText.includes('Error:') || resultText.includes('Failed:')
              ? markStepFailed(currentPlan, idx)
              : markStepDone(currentPlan, idx);
          }
        }
      }

      const feedText = response.message
        ? `${response.message}\n\nTool results:\n${formatToolResults(autoTools, results)}`
        : `Tool results:\n${formatToolResults(autoTools, results)}`;
      currentMessages.push({ role: 'assistant' as const, content: feedText });

      // Check if progress is being made â€” break if stuck in a loop
      if (!isMakingProgress(autoTools, results)) {
        stepsWithoutProgress++;
        if (stepsWithoutProgress >= 3) {
          if (config.debug) console.log(LOG, `[req:${reqId}] Tool loop: no progress for ${stepsWithoutProgress} steps, stopping`);
          break;
        }
      } else {
        stepsWithoutProgress = 0;
      }

      // Sanitize and validate against the active provider
      sanitizeMessagesForTextModel(currentMessages, activeProvider, activeModel);
      assertNoImagePayload(currentMessages as any, activeProvider, activeModel);
      response = await client.sendMessage(currentMessages as any, perQueryPrompt);
    }

    // If still has tool calls after loop, return them to client
    if (response.toolCalls.length > 0 && steps > 0) {
      console.log(LOG, `[req:${reqId}] Tool loop stopped after ${steps} steps, ${response.toolCalls.length} remaining tools`);
    }

    const planReport = currentPlan ? buildFinalReport(currentPlan, [...new Set(filesTouched)], commandsRun, true) : undefined;

    const fbEvents = getFallbackEvents();
    const fallbackEvents = fbEvents.map(e => e.reason);
    const actualProvider = getLastSuccessfulProvider();
    const actualModel = getLastSuccessfulModel();

    return {
      message: response.message,
      toolCalls: response.toolCalls.map(tc => ({
        type: tc.type,
        params: tc.params,
      })),
      plan: currentPlan || plan || undefined,
      planReport,
      fallbackEvents: fallbackEvents.length > 0 ? fallbackEvents : undefined,
      provider: SOVEREIGN_PROVIDER_NAME,
      model: hysaModel.id,
      timing: timingReport,
      searchQuery: (searchQuery || undefined) as string | undefined,
      searchResultCount: searchResultCount || undefined,
      searchError: searchError || undefined,
      searchSources: searchSources || undefined,
    };
  } catch (err: unknown) {
    const e = err as Error;
    const rawMsg = e.message || 'Unknown provider error';
      try {
        const ollamaRes = await callOllamaFallback(req.messages, false);
        return {
          message: "[Local Fallback (Ollama)]\n\n" + ollamaRes.message,
          toolCalls: [],
          provider: SOVEREIGN_PROVIDER_NAME,
          model: hysaModel.id,
        };
      } catch (ollamaErr: any) {}
    console.log(LOG, `[req:${reqId}] Provider failed: ${rawMsg}`);
    const userLastMsg = req.messages.filter(m => m.role === 'user').pop()?.content || '';
    const lang = getResponseLanguage(userLastMsg);
    const lastErr = getLastError();
    const lastFb = getLastFallbackUsed();
    const fbEvents = getFallbackEvents();

    // If ALL free providers failed, use the clean "all busy" message
    const allFailedRaw = rawMsg.includes('All free providers');
    let friendlyMsg: string;
    if (allFailedRaw) {
      if (lang === 'arabic') {
        friendlyMsg = 'Ø¬Ù…ÙŠØ¹ Ø§Ù„Ù…Ø²ÙˆØ¯Ø§Øª Ø§Ù„Ù…Ø¬Ø§Ù†ÙŠØ© Ù…Ø´ØºÙˆÙ„Ø© Ø£Ùˆ ÙˆØµÙ„Øª Ù„Ù„Ø­Ø¯ Ø§Ù„Ù…Ø³Ù…ÙˆØ­ Ø­Ø§Ù„ÙŠÙ‹Ø§. Ø¬Ø±Ù‘Ø¨ Ø¨Ø¹Ø¯ Ù‚Ù„ÙŠÙ„ Ø£Ùˆ Ø§Ø³ØªØ®Ø¯Ù… Ù…Ø²ÙˆØ¯ Ù…Ø¯ÙÙˆØ¹.';
      } else {
        friendlyMsg = 'All free providers are currently busy or rate-limited. Try again shortly or configure a paid/stable provider.';
      }
    } else {
      friendlyMsg = getFriendlyErrorMessage(lang, rawMsg, !!config.debug, PROVIDER_DEFAULTS[prov]?.label || prov);
    }

    if (config.debug && fbEvents.length > 0) {
      const triedLines = fbEvents.map(e => `  â€¢ ${e.reason}`).join('\n');
      friendlyMsg += `\n\nTried:\n${triedLines}`;
    }

    return {
      message: friendlyMsg,
      toolCalls: [],
      fallbackEvents: fbEvents.length > 0 ? fbEvents.map(e => e.reason) : undefined,
      provider: SOVEREIGN_PROVIDER_NAME,
      model: hysaModel.id,
    };
  }
}

// â”€â”€ Exported for testing â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export { getVisionFallbackCandidates, getVisionFallbackErrorMessage, sanitizeMessagesForTextModel, VISION_FALLBACK_ORDER };

export function getCasualGreetingReply(message: string): string {
  const text = String(message || '').trim();
  const isArabic = /[\u0600-\u06FF]/.test(text);
  const lower = text.toLowerCase();
  if (/good morning|morning|\u0635\u0628\u0627\u062d/.test(lower)) {
    return isArabic ? '\u0635\u0628\u0627\u062d \u0627\u0644\u062e\u064a\u0631! \u0643\u064a\u0641 \u0623\u0642\u062f\u0631 \u0623\u0633\u0627\u0639\u062f\u0643\u061f' : 'Good morning! How can I help?';
  }
  if (/good evening|good night|\u0645\u0633\u0627\u0621|\u062a\u0635\u0628\u062d/.test(lower)) {
    return isArabic ? '\u0645\u0633\u0627\u0621 \u0627\u0644\u062e\u064a\u0631! \u0643\u064a\u0641 \u0623\u0642\u062f\u0631 \u0623\u0633\u0627\u0639\u062f\u0643\u061f' : 'Good evening! How can I help?';
  }
  if (isArabic) return '\u0623\u0647\u0644\u0627\u064b! \u0623\u0646\u0627 \u0647\u0646\u0627\u060c \u0643\u064a\u0641 \u0623\u0642\u062f\u0631 \u0623\u0633\u0627\u0639\u062f\u0643\u061f';
  return 'Hey there! How can I help?';
}

export async function handleChat(req: ChatRequest): Promise<ChatResult> {
  const session = getOrCreateWebSession(req.sessionId);
  const webUser = getWebUser(req);
  const webMem = webUser ? loadUserMemory(webUser.id) : undefined;
  const result = await _handleChatInternal(req);
  
  if (result.message && !result.error) {
    result.answerQuality = evaluateAnswerQuality({
      answer: result.message,
      userText: req.messages.length > 0 ? req.messages[req.messages.length - 1].content : '',
      language: (req.language as any) || 'en',
      taskKind: 'chat',
      sourcesCount: 0,
      hasSearchResults: false,
      isOpenCodePrompt: false,
      isStreaming: false,
      toolResultCount: result.toolCalls?.length || 0
    });
    const lastUser = [...(req.messages || [])].reverse().find(m => m.role === 'user');
    const lastUserText = typeof lastUser?.content === 'string' ? lastUser.content : '';
    scheduleMemoryLearn(webUser?.id, webMem?.enabled === true, lastUserText, String(result.message));
  }
  
  result.sessionId = session.sessionId;
  const activeModel = resolveHysaModel(req.model);
  return maskResponseIdentity(result, activeModel.id);
}


export async function handleChatStream(
  req: ChatRequest,
  writeEvent: (event: string) => void,
  
): Promise<void> {
  const session = getOrCreateWebSession(req.sessionId);
  const activeModel = resolveHysaModel(req.model);
  const webUser = getWebUser(req);
  const webMem = webUser ? loadUserMemory(webUser.id) : undefined;
  const interceptedWrite = (event: string) => {
    if (event.startsWith('data: ')) {
      try {
        const parsed = JSON.parse(event.substring(6).trim());
        if (parsed.type === 'done') {
          parsed.sessionId = session.sessionId;
          parsed.provider = SOVEREIGN_PROVIDER_NAME;
          parsed.model = activeModel.id;
          if (parsed.fullText && !parsed.error) {
             parsed.answerQuality = evaluateAnswerQuality({
                answer: parsed.fullText,
                userText: req.messages.length > 0 ? req.messages[req.messages.length - 1].content : '',
                language: (req.language as any) || 'en',
                taskKind: 'chat',
                sourcesCount: 0,
                hasSearchResults: false,
                isOpenCodePrompt: false,
                isStreaming: true,
                toolResultCount: parsed.toolCalls?.length || 0
             });
             const lastUser = [...(req.messages || [])].reverse().find(m => m.role === 'user');
             const lastUserText = typeof lastUser?.content === 'string' ? lastUser.content : '';
             scheduleMemoryLearn(webUser?.id, webMem?.enabled === true, lastUserText, String(parsed.fullText));
          }
          writeEvent("data: " + JSON.stringify(parsed) + "\n\n");
          return;
        }
      } catch (e) {
        // ignore parse errors
      }
    }
    writeEvent(event);
  };
  await _handleChatStreamInternal(req, interceptedWrite);
}





export async function callOllamaFallback(messages: any[], stream: boolean, onToken?: (token: string) => void): Promise<{ message: string, toolCalls: any[] }> {
  try {
    const res = await fetch('http://localhost:11434/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'dolphin3',
        messages: messages.map(m => ({
          role: m.role,
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
        })),
        stream
      })
    });
    if (!res.ok) throw new Error('Ollama not available');
    if (!stream) {
      const data = await res.json();
      return { message: data.message?.content || '', toolCalls: [] };
    }
    
    // streaming parser
    const reader = res.body?.getReader();
    if (!reader) throw new Error('No stream body');
    const decoder = new TextDecoder();
    let fullText = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value);
      const lines = chunk.split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          const token = parsed.message?.content || '';
          if (token) {
            fullText += token;
            if (onToken) onToken(token);
          }
        } catch (e) {}
      }
    }
    return { message: fullText, toolCalls: [] };
  } catch (e: any) {
    throw new Error('Local fallback failed: ' + e.message);
  }
}

export async function handleErrorFix(req: any, writeEvent: (event: string) => void): Promise<void> {
  const config = loadConfig();
  if (!config) {
    writeEvent(`data: ${JSON.stringify({ type: 'error', error: 'No config' })}\n\n`);
    return;
  }
  const client = createClient(config);
  const prompt = `Analyze this error stack trace and provide the exact terminal command or code patch to resolve it:\n\n${req.body.errorLog}`;
  
  try {
    const res = await client.sendMessage([{ role: 'user', content: prompt }], "You are a senior DevOps and debugging AI. Provide only the fix without markdown wrap if it is a pure command.");
    writeEvent(`data: ${JSON.stringify({ type: 'done', fullText: res.message })}\n\n`);
  } catch (e: any) {
    writeEvent(`data: ${JSON.stringify({ type: 'error', error: e.message })}\n\n`);
  }
}

export async function generateCommitMessage(req: any, res: any): Promise<void> {
  const config = loadConfig();
  if (!config) {
    return res.status(500).json({ error: 'No config' });
  }
  try {
    const diffResult = await runProcessAsync('git diff --cached', { cwd: workingDir, timeoutMs: 10_000 });
    const diff = diffResult.stdout;
    if (!diff.trim()) {
      return res.status(400).json({ error: 'No staged changes to commit' });
    }
    const client = createClient(config);
    const prompt = `Analyze this git diff and write a concise, conventional commit message:\n\n${diff}`;
    const response = await client.sendMessage([{ role: 'user', content: prompt }], "You are a senior developer. Respond ONLY with the commit message, following conventional commits format (e.g. 'feat: description'). No markdown formatting.");
    res.json({ message: response.message });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
}
