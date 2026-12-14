/**
 * HYSA Cognitive Pipeline — Triple Performance Tiers (Flash / Pro / Ultra)
 *
 * Simulates multi-tier model performance using a single fast upstream model
 * (the HYSA 3.5 Flash unit via 9Router / smart router) without extra API cost.
 * The tiers differ in the NUMBER OF ORCHESTRATION PASSES, not in upstream model:
 *
 *  - flash: single direct streaming pass (agentic main flow, no interception).
 *  - pro:   Query extraction -> live web search -> grounded synthesis.
 *  - ultra: Plan & draft -> Senior Code Reviewer critic -> refined final answer.
 *
 * Streams SSE events straight to the web client via the same `writeEvent`
 * transport used by the chat controller.
 */
import type { HysaConfig } from '../config/keys.js';
import type { AIClient, Message, StreamEvent } from './types.js';
import { createClient } from './client.js';
import { sanitizeStreamToken } from './tools.js';
import { searchWeb, formatSearchResults, getSearchDiagnostics } from '../tools/web-search.js';
import type { SearchResult } from '../tools/web-search.js';
import { SOVEREIGN_PROVIDER_NAME, resolveHysaModel, resolveUpstreamModel } from '../server/modelRouter.js';
import { enhanceCodeOutput } from './enhancer.js';
import type { EnhancementReport } from './enhancer.js';
import { getUniversalKnowledgePrompt, hasKnowledgeBlock } from '../knowledge/knowledge-manager.js';

export type CognitiveMode = 'flash' | 'pro' | 'ultra';

export const COGNITIVE_MODE_LABELS: Record<CognitiveMode, string> = {
  flash: 'Flash',
  pro: 'Pro',
  ultra: 'Ultra',
};

export const COGNITIVE_MODE_IDS: CognitiveMode[] = ['flash', 'pro', 'ultra'];

export interface PipelineSearchContext {
  query: string;
  resultCount: number;
  sources: { title: string; url: string; snippet: string; rank: number }[];
  error?: string;
}

export interface PipelineStage {
  stage: string;
  label: string;
}

export const PIPELINE_STAGES: Record<CognitiveMode, PipelineStage[]> = {
  flash: [],
  pro: [
    { stage: 'extracting', label: 'Extracting search query...' },
    { stage: 'searching', label: 'Searching the web...' },
    { stage: 'synthesizing', label: 'Synthesizing sources...' },
    { stage: 'complete', label: 'Complete' },
  ],
  ultra: [
    { stage: 'planning', label: 'Planning...' },
    { stage: 'refining', label: 'Refining & Verifying...' },
    { stage: 'complete', label: 'Complete' },
  ],
};

export interface CognitivePipelineOptions {
  config: HysaConfig;
  messages: Message[];
  systemPrompt: string;
  writeEvent: (event: string) => void;
  signal?: AbortSignal;
}

export interface CognitivePipelineResult {
  message: string;
  searchContext?: PipelineSearchContext;
  selfCorrection?: { drafts: number; refinedFrom: number; refinedTo: number };
  timing?: Record<string, number>;
  enhancement?: {
    enabled: boolean;
    gameDetected: boolean;
    report?: EnhancementReport;
  };
}

type SseWriter = (event: string) => void;

function emitJson(writeEvent: SseWriter, payload: Record<string, unknown>): void {
  writeEvent(`data: ${JSON.stringify(payload)}\n\n`);
}

function emitStage(writeEvent: SseWriter, stage: string): void {
  emitJson(writeEvent, { type: 'stage', stage });
}

function emitToken(writeEvent: SseWriter, delta: string): void {
  const safe = sanitizeStreamToken(delta);
  if (safe) {
    emitJson(writeEvent, { type: 'token', text: safe });
  }
}

function emitDone(writeEvent: SseWriter, fullText: string, extras?: Record<string, unknown>): void {
  emitJson(writeEvent, {
    type: 'done',
    fullText,
    toolCalls: [],
    provider: SOVEREIGN_PROVIDER_NAME,
    ...extras,
  });
}

function emitError(writeEvent: SseWriter, message: string): void {
  emitJson(writeEvent, { type: 'error', message });
  emitDone(writeEvent, message);
}

function lastUserText(messages: Message[]): string {
  return messages.filter(m => m.role === 'user').pop()?.content || '';
}

/**
 * Appends the Universal Knowledge Engine rulebooks (canvas-game-rules /
 * web-app-rules / clean-code-architecture, selected by request intent) to a
 * system prompt. Idempotent: skips when the prompt already carries the
 * `[UNIVERSAL ARCHITECTURAL CONSTITUTION ...]` block.
 */
function withUniversalKnowledge(systemPrompt: string, userText: string): string {
  if (hasKnowledgeBlock(systemPrompt)) return systemPrompt;
  const knowledge = getUniversalKnowledgePrompt(userText);
  return knowledge ? `${systemPrompt}\n${knowledge}` : systemPrompt;
}

interface EnhancingResult {
  message: string;
  enhancement: CognitivePipelineResult['enhancement'];
}

/**
 * Runs the deterministic code enhancer on pipeline output. When text is
 * changed, emits an `enhancement` metadata event describing what was injected.
 * The enriched text is returned via the pipeline result -> `done.fullText`;
 * the client replaces its streamed (pre-enhancement) preview with this final
 * value. No duplicate token stream is emitted.
 */
function applyEnhancement(message: string, writeEvent: SseWriter): EnhancingResult {
  const result = enhanceCodeOutput(message);
  if (!result.enhanced) {
    return { message, enhancement: { enabled: true, gameDetected: result.report.gameDetected } };
  }
  emitJson(writeEvent, {
    type: 'enhancement',
    gameDetected: result.report.gameDetected,
    theme: result.report.theme,
    injectedFonts: result.report.injectedFonts,
    injectedDesignTokens: result.report.injectedDesignTokens,
    injectedParticles: result.report.injectedParticles,
    injectedScreenShake: result.report.injectedScreenShake,
    injectedAudio: result.report.injectedAudio,
    injectedOverlays: result.report.injectedOverlays,
  });
  return { message: result.text, enhancement: { enabled: true, gameDetected: result.report.gameDetected, report: result.report } };
}

/**
 * Resolves the cognitive pipeline tier from an optional explicit mode.
 * Only `'pro'` and `'ultra'` trigger orchestration interception; everything
 * else (undefined / invalid / `'flash'`) keeps the existing single-pass flow.
 */
export function normalizeCognitiveMode(mode?: string | null): CognitiveMode {
  const m = (mode || '').toLowerCase().trim();
  if (m === 'pro') return 'pro';
  if (m === 'ultra') return 'ultra';
  return 'flash';
}

export function shouldIntercept(mode: CognitiveMode): boolean {
  return mode === 'pro' || mode === 'ultra';
}

/**
 * Returns a config copy pinned to the fast Flash upstream model so every
 * orchestration pass runs through the same cheap model — simulating multiple
 * tier behaviors without escalating API cost. The smart router forces
 * `config.currentModel` as its first attempt, so pinning the flash upstream
 * (e.g. `gemini-2.5-flash` / `deepseek-chat`) guarantees flash-grade passes.
 */
export function createPipelineConfig(config: HysaConfig): HysaConfig {
  const flashModel = resolveHysaModel('hysa-3.5-flash');
  const flashUpstream = resolveUpstreamModel(flashModel, config.currentProvider);
  const pipelineConfig: HysaConfig = { ...config };
  pipelineConfig.currentModel = flashUpstream;
  pipelineConfig.ninerouterModel = flashUpstream;
  pipelineConfig.openaiRouterModel = flashUpstream;
  return pipelineConfig;
}

/**
 * Creates the pipeline client: a Fast-Flash-pinned client for pro/ultra
 * orchestration passes. Deterministic test provider is preserved via
 * createClient()'s HYSA_E2E_TEST_PROVIDER interception.
 */
export function createPipelineClient(config: HysaConfig, signal?: AbortSignal): AIClient {
  return createClient(createPipelineConfig(config), signal);
}

/**
 * Runs a single non-streaming Flash pass returning plain text.
 * Used for internal orchestration steps (query extraction, drafts, reviews).
 */
export async function runFlashPass(
  client: AIClient,
  messages: Message[],
  systemPrompt: string,
  signal?: AbortSignal,
): Promise<string> {
  const result = await client.sendMessage(messages, systemPrompt, signal);
  return result.message || '';
}

/**
 * Pro Pipeline — Live Context & Web Retrieval
 * 1. Flash extracts a clean search query.
 * 2. Live web search (Tavily/Serper/Brave/DDG via searchWeb).
 * 3. Flash synthesizes a grounded, source-backed answer (streamed).
 */
export async function runProPipeline(opts: CognitivePipelineOptions): Promise<CognitivePipelineResult> {
  const { config, messages, systemPrompt, writeEvent, signal } = opts;
  const started = Date.now();
  const client = createPipelineClient(config, signal);
  const userText = lastUserText(messages);
  const groundedSystem = withUniversalKnowledge(systemPrompt, userText);

  // ── Step 1: Query extraction (Flash) ───────────────
  emitStage(writeEvent, 'extracting');
  let searchQuery = userText.trim();
  try {
    const extractSystem =
      'You are a search query extraction engine. Output ONLY the raw, concise web search query for the given request. No explanation, no quotes.';
    const extracted = await runFlashPass(
      client,
      [{ role: 'user', content: `Generate a concise web search query for:\n${userText}` }],
      extractSystem,
      signal,
    );
    const candidate = extracted.trim();
    if (candidate.length > 2 && candidate.length <= 500) {
      searchQuery = candidate;
    }
  } catch {
    // Extraction failure is non-fatal — fall back to the raw user message.
  }

  // ── Step 2: Web search execution ──────────────────
  emitStage(writeEvent, 'searching');
  const diag = getSearchDiagnostics();
  emitJson(writeEvent, { type: 'search_start', query: searchQuery });

  let results: SearchResult[] = [];
  let searchError: string | undefined;
  const sources: PipelineSearchContext['sources'] = [];

  if (!diag.isReliable) {
    searchError = 'Web search is not reliably configured. Set TAVILY_API_KEY, SERPER_API_KEY, or BRAVE_SEARCH_API_KEY.';
    emitJson(writeEvent, { type: 'search_error', message: searchError });
  } else {
    try {
      results = await searchWeb(searchQuery, { maxResults: 5 });
      results.slice(0, 5).forEach((r, i) => {
        sources.push({ title: r.title, url: r.url, snippet: r.snippet || '', rank: i + 1 });
      });
      emitJson(writeEvent, {
        type: 'search_done',
        query: searchQuery,
        resultCount: results.length,
        sources,
      });
    } catch (err) {
      searchError = (err as Error).message;
      emitJson(writeEvent, { type: 'search_error', message: searchError });
    }
  }

  // ── Step 3: Grounded synthesis (Flash, streamed) ──
  emitStage(writeEvent, 'synthesizing');
  const formatted = formatSearchResults(searchQuery, results);
  const synthesisInstruction = `Use the following web search results to answer the user's question. Base your answer on these results, cite sources inline as [Source: title](url), and do not invent facts beyond what the results support.\n\n${formatted}`;
  const synthesisMessages: Message[] = [...messages, { role: 'user', content: synthesisInstruction }];
  const synthesisSystem = `${groundedSystem}\n\n## Pipeline Mode: PRO (Web Retrieval)\nAnswer from the web search context above.`;

  let answer = '';
  try {
    if (client.sendMessageStream) {
      await client.sendMessageStream(synthesisMessages, synthesisSystem, (event: StreamEvent) => {
        if (event.type === 'token') {
          answer += event.text;
          emitToken(writeEvent, event.text);
        }
      }, signal);
    } else {
      const result = await runFlashPass(client, synthesisMessages, synthesisSystem, signal);
      answer = result;
      emitToken(writeEvent, answer);
    }
  } catch (err) {
    emitError(writeEvent, `Pro pipeline synthesis failed: ${(err as Error).message}`);
    throw err;
  }

  const searchContext: PipelineSearchContext = {
    query: searchQuery,
    resultCount: results.length,
    sources,
    error: searchError,
  };

  const enhancing = applyEnhancement(answer, writeEvent);
  const finalAnswer = enhancing.message;

  emitDone(writeEvent, finalAnswer, {
    model: 'hysa-3.5-pro',
    searchQuery: searchContext.query,
    searchResultCount: searchContext.resultCount,
    searchSources: searchContext.sources,
    searchError: searchContext.error,
    enhancement: enhancing.enhancement,
    timing: { proTotal: Date.now() - started },
  });
  return {
    message: finalAnswer,
    searchContext,
    enhancement: enhancing.enhancement,
    timing: { proTotal: Date.now() - started },
  };
}

/**
 * Ultra Pipeline — Sequential Planning & Critic Self-Correction
 * 1. Flash drafts an internal plan + first-pass solution.
 * 2. Flash, acting as a Senior Code Reviewer, critiques and polishes the draft.
 * 3. The refined answer is streamed to the user.
 */
export async function runUltraPipeline(opts: CognitivePipelineOptions): Promise<CognitivePipelineResult> {
  const { config, messages, systemPrompt, writeEvent, signal } = opts;
  const started = Date.now();
  const client = createPipelineClient(config, signal);
  const userText = lastUserText(messages);
  const groundedSystem = withUniversalKnowledge(systemPrompt, userText);

  const planSystem = `${groundedSystem}\n\n## Pipeline Mode: ULTRA (Step 1 — Planning & Drafting)\nFirst produce a brief 'step_by_step_plan' as bullet points. Then draft the complete solution following that plan. Be thorough; consider edge cases, imports, and error handling.`;
  const reviewerSystem = `${groundedSystem}\n\n## Pipeline Mode: ULTRA (Step 2 — Senior Code Reviewer)\nCritique and upgrade this application. Critique the draft for edge cases, missing imports, syntax errors, and completeness. Is the UI visually impressive? Are the controls fluid? For any HTML/CSS/JS or game/app output, add smooth animations, polished dark-mode styling, a modern design-token color system, particle effects, screen shake, Web Audio feedback, and a complete Start menu / Game Over overlay state machine. Handle all edge cases. Produce the final polished answer. Return only the final answer.`;

  // ── Step 1: Plan & draft ───────────────────────────
  emitStage(writeEvent, 'planning');
  let draft = '';
  try {
    draft = await runFlashPass(client, messages, planSystem, signal);
  } catch (err) {
    emitError(writeEvent, `Ultra pipeline planning failed: ${(err as Error).message}`);
    throw err;
  }

  // ── Step 2: Critic & refinement ────────────────────
  emitStage(writeEvent, 'refining');
  let finalAnswer = '';
  try {
    const reviewMessages: Message[] = [
      { role: 'user', content: `Original request:\n${userText}\n\nDraft to review and refine:\n${draft}` },
    ];
    finalAnswer = await runFlashPass(client, reviewMessages, reviewerSystem, signal);
  } catch (err) {
    emitError(writeEvent, `Ultra pipeline review failed: ${(err as Error).message}`);
    throw err;
  }

  if (!finalAnswer.trim()) {
    finalAnswer = draft;
  }

  emitStage(writeEvent, 'complete');
  const enhancing = applyEnhancement(finalAnswer, writeEvent);
  const polishedAnswer = enhancing.message;

  emitDone(writeEvent, polishedAnswer, {
    model: 'hysa-3.5-ultra',
    selfCorrectionLogs: { drafts: 1, refinedFrom: draft.length, refinedTo: finalAnswer.length },
    enhancement: enhancing.enhancement,
    timing: { ultraTotal: Date.now() - started },
  });

  return {
    message: polishedAnswer,
    selfCorrection: { drafts: 1, refinedFrom: draft.length, refinedTo: finalAnswer.length },
    enhancement: enhancing.enhancement,
    timing: { ultraTotal: Date.now() - started },
  };
}

/**
 * Dispatches a chat request into the correct cognitive pipeline.
 * Returns `false` when the request should continue through the existing
 * single-pass main flow (flash mode or no explicit mode).
 */
export async function dispatchCognitivePipeline(
  mode: CognitiveMode,
  opts: CognitivePipelineOptions,
): Promise<CognitivePipelineResult> {
  if (mode === 'ultra') {
    return runUltraPipeline(opts);
  }
  return runProPipeline(opts);
}