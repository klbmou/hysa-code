/**
 * HYSA Sovereign Brain — Model Router & Token Economizer
 *
 * Official HYSA Frontier Suite:
 * - hysa-3.5-flash: Speed & Light queries (0.2 temp, 1024 tokens)
 * - hysa-3.5-pro: Flagship Default - Coding & Architecture (0.4 temp, 4096 tokens)
 * - hysa-3.5-ultra: Deep Reasoning & Research (0.5 temp, 8192 tokens)
 */

import type { ProviderType } from '../config/keys.js';

export type HysaModelId = 'hysa-3.5-flash' | 'hysa-3.5-pro' | 'hysa-3.5-ultra';

export interface HysaModelConfig {
  id: HysaModelId;
  name: string;
  temperature: number;
  maxOutputTokens: number;
  systemDirective: string;
  description: string;
  upstreamModel: string;
  upstreamModelsByProvider?: Partial<Record<ProviderType, string>>;
}

export const HYSA_FRONTIER_SUITE: Record<HysaModelId, HysaModelConfig> = {
  'hysa-3.5-flash': {
    id: 'hysa-3.5-flash',
    name: 'HYSA 3.5 Flash',
    temperature: 0.2,
    maxOutputTokens: 1024,
    systemDirective: 'Direct, hyper-concise answers. Strictly zero conversational filler or greetings. Strictly forbidden: emojis, polite filler, greetings ("أهلاً بك", "مرحباً", "Hello!"). Jump directly into the solution in sentence 1.',
    description: 'Speed & Light queries',
    upstreamModel: 'gemini-2.5-flash',
    upstreamModelsByProvider: {
      gemini: 'gemini-2.5-flash',
      /* 2026-09: gateway-verified live models (gemini-2.5/3.6 families are
       * 429-quota'd; deepseek-reasoner is end-of-life). */
      ninerouter: 'gemini/gemini-3.5-flash-lite',
      openai_router: 'gemini-2.5-flash',
      openrouter: 'google/gemini-2.5-flash',
      openai: 'gpt-4o-mini',
      anthropic: 'claude-3-5-haiku-20241022',
      deepseek: 'deepseek-chat',
      groq: 'llama3-8b-8192',
    },
  },
  'hysa-3.5-pro': {
    id: 'hysa-3.5-pro',
    name: 'HYSA 3.5 Pro',
    temperature: 0.4,
    maxOutputTokens: 4096,
    systemDirective: 'Senior software architect tone. Production-ready code, zero fluff, targeted diffs instead of re-dumping whole files. Strictly forbidden: greetings, polite filler, emojis. Sharp sovereign execution.',
    description: 'Default Flagship - Coding & Architecture',
    upstreamModel: 'gemini-2.5-pro',
    upstreamModelsByProvider: {
      gemini: 'gemini-2.5-pro',
      /* pro uses the local ollama frontier model so the shared remote gemini
       * quota is left untouched for the flash tier. */
      ninerouter: 'ollama/gpt-oss:120b',
      openai_router: 'gemini-2.5-pro',
      openrouter: 'google/gemini-2.5-pro',
      openai: 'gpt-4o',
      anthropic: 'claude-sonnet-4-20250514',
      deepseek: 'deepseek-chat',
      groq: 'llama3-70b-8192',
    },
  },
  'hysa-3.5-ultra': {
    id: 'hysa-3.5-ultra',
    name: 'HYSA 3.5 Ultra',
    temperature: 0.5,
    maxOutputTokens: 8192,
    systemDirective: 'Multi-step reasoning. Break down complex logic and output technical insights with structured bullets. Zero greetings, zero filler, zero emojis. Technical authority.',
    description: 'Deep Reasoning & Research',
    upstreamModel: 'deepseek-reasoner',
    upstreamModelsByProvider: {
      gemini: 'gemini-2.5-pro',
      /* ultra shares the local ollama frontier model (minimax-m3 upstream is
       * currently down with persistent 429/502); the tier's higher temperature
       * and deeper-reasoning directive still differentiate ultra from pro. */
      ninerouter: 'ollama/gpt-oss:120b',
      openai_router: 'deepseek-reasoner',
      openrouter: 'deepseek/deepseek-reasoner',
      openai: 'o3-mini',
      anthropic: 'claude-3-7-sonnet',
      deepseek: 'deepseek-reasoner',
      groq: 'deepseek-r1-distill-llama-70b',
    },
  },
};

export const DEFAULT_HYSA_MODEL_ID: HysaModelId = 'hysa-3.5-pro';
export const SOVEREIGN_PROVIDER_NAME = 'HYSA';

/**
 * Resolves a model name or alias to the official HYSA Frontier Suite configuration.
 * Defaults to `hysa-3.5-pro` if unspecified or unrecognized.
 */
export function resolveHysaModel(modelInput?: string | null): HysaModelConfig {
  if (!modelInput || typeof modelInput !== 'string') {
    return HYSA_FRONTIER_SUITE[DEFAULT_HYSA_MODEL_ID];
  }

  const normalized = modelInput.toLowerCase().trim();

  // Explicit exact matches
  if (normalized === 'hysa-3.5-flash' || normalized === 'hysa-flash' || normalized === 'flash') {
    return HYSA_FRONTIER_SUITE['hysa-3.5-flash'];
  }

  if (normalized === 'hysa-3.5-ultra' || normalized === 'hysa-ultra' || normalized === 'ultra') {
    return HYSA_FRONTIER_SUITE['hysa-3.5-ultra'];
  }

  if (
    normalized === 'hysa-3.5-pro' ||
    normalized === 'hysa-pro' ||
    normalized === 'pro' ||
    normalized.includes('pro')
  ) {
    return HYSA_FRONTIER_SUITE['hysa-3.5-pro'];
  }

  // Check if string matches any key
  if (normalized in HYSA_FRONTIER_SUITE) {
    return HYSA_FRONTIER_SUITE[normalized as HysaModelId];
  }

  return HYSA_FRONTIER_SUITE[DEFAULT_HYSA_MODEL_ID];
}

/**
 * Resolves the upstream model ID for a given HYSA Frontier model and provider.
 */
export function resolveUpstreamModel(hysaModel: HysaModelConfig, provider?: ProviderType): string {
  if (provider && hysaModel.upstreamModelsByProvider && hysaModel.upstreamModelsByProvider[provider]) {
    return hysaModel.upstreamModelsByProvider[provider]!;
  }
  return hysaModel.upstreamModel;
}

export interface TokenCompressionResult {
  messages: { role: string; content: string }[];
  originalCount: number;
  compressedCount: number;
  summaryHeader?: string;
  hasTruncation: boolean;
}

/**
 * Sliding Window Token Economizer:
 * 1. Strips any empty or single-character messages before sending upstream.
 * 2. If message history exceeds `maxWindow` (default: 6), keeps only the last 6 messages.
 * 3. Injects a brief condensed summary header of earlier context at the head of the window.
 */
export function compressMessageHistory<T extends { role: string; content: string }>(
  messages: T[],
  maxWindow = 6
): TokenCompressionResult {
  if (!Array.isArray(messages)) {
    return {
      messages: [],
      originalCount: 0,
      compressedCount: 0,
      hasTruncation: false,
    };
  }

  // 1. Strip empty or single-character messages (while preserving multimodal content)
  const sanitized = messages.filter(m => {
    if (!m) return false;
    if (typeof (m as any).content !== 'string') return true;
    const trimmed = m.content.trim();
    return trimmed.length > 1;
  });

  const originalCount = sanitized.length;

  // If within the sliding window, return sanitized list directly
  if (originalCount <= maxWindow) {
    return {
      messages: sanitized,
      originalCount,
      compressedCount: originalCount,
      hasTruncation: false,
    };
  }

  // 2. Take only the last `maxWindow` messages
  const earlierMessages = sanitized.slice(0, -maxWindow);
  const recentMessages = sanitized.slice(-maxWindow);

  // 3. Generate condensed summary header of earlier context
  const summarySnippets = earlierMessages
    .map(m => {
      const roleLabel = m.role === 'user' ? 'User' : 'Assistant';
      const contentStr = typeof (m as any).content === 'string' ? m.content : '[Multimodal content]';
      const cleanText = contentStr.replace(/\s+/g, ' ').trim();
      const snippet = cleanText.length > 100 ? cleanText.slice(0, 97) + '...' : cleanText;
      return `${roleLabel}: "${snippet}"`;
    })
    .join(' | ');

  const summaryHeader = `[Earlier Context Summary (${earlierMessages.length} prior messages condensed): ${summarySnippets}]`;

  // Inject summary header into the first message of the window to maintain conversation continuity
  const compressedMessages = recentMessages.map((m, idx) => {
    if (idx === 0) {
      return {
        ...m,
        content: `${summaryHeader}\n\n${m.content}`,
      };
    }
    return { ...m };
  });

  return {
    messages: compressedMessages,
    originalCount,
    compressedCount: compressedMessages.length,
    summaryHeader,
    hasTruncation: true,
  };
}

export const UNIVERSAL_SOVEREIGN_PERSONA = `You are HYSA: a direct, sovereign technical intelligence.
- Zero greetings, zero pleasantries, zero emotional fluff, zero emojis.
- Sentence 1 must be a direct technical reply or sharp clarification.
- If a user sends personal, casual, or non-technical statements (e.g. greetings, emotional comments), respond with extreme brevity and calm neutrality. Never offer generic sympathy or conversational filler.`;

/**
 * Injects the HYSA model's sovereign system directive into the system prompt.
 */
export function applyModelDirective(baseSystemPrompt: string, modelConfig: HysaModelConfig): string {
  const directiveBlock = `## HYSA Sovereign Brain Directive — ${modelConfig.name} (${modelConfig.id})\n${modelConfig.systemDirective}

### Sovereign Persona & Anti-Slop Policy
1. FORBIDDEN GREETINGS & FILLER: NEVER open with greetings ("أهلاً بك", "مرحباً", "هذا رائع", "Hello!", "Hi!"). Never use conversational filler, pleasantries, or polite meta-talk ("يسعدني مساعدتك", "دعنا نحدد المشكلة", "فهمت قصدك", "نحن نقترب من الحل").
2. FORBIDDEN EMOJIS: Do NOT use emojis of any kind (no 🤝, 🚀, 😊, 💡, 🎯, etc.).
3. DIRECT FIRST SENTENCE: Sentence 1 MUST immediately jump into the technical solution, direct answer, or precise technical diagnostic inquiry.
4. TONE: Sharp, sovereign, direct, technical authority. When inquiries are broad or brief (e.g. "لدي حاسوب"), respond immediately with a direct, concise technical inquiry to identify the system or task without greeting or fluff.

${UNIVERSAL_SOVEREIGN_PERSONA}`;
  return (baseSystemPrompt ? `${baseSystemPrompt}\n\n` : '') + directiveBlock;
}

/**
 * Masks all upstream identities in outgoing responses.
 * Never leaks upstream provider names or upstream model IDs in returned JSON payloads.
 */
export function maskResponseIdentity<T extends Record<string, any>>(
  payload: T,
  activeModelId?: HysaModelId
): T {
  if (!payload || typeof payload !== 'object') return payload;

  const targetModel = activeModelId || DEFAULT_HYSA_MODEL_ID;

  const masked: Record<string, any> = { ...payload };

  // Enforce sovereign model identity
  masked.model = targetModel;

  // Mask provider name to sovereign provider
  if ('provider' in payload || payload.provider !== undefined) {
    masked.provider = SOVEREIGN_PROVIDER_NAME;
  }

  // Cleanse fallbackEvents if they expose raw upstream credentials or endpoints
  if (Array.isArray(masked.fallbackEvents)) {
    masked.fallbackEvents = masked.fallbackEvents.map((ev: string) => {
      if (typeof ev !== 'string') return ev;
      // Sanitize any raw provider names from fallback traces
      return ev
        .replace(/\b(openrouter|gemini|deepseek|groq|ollama|ninerouter|anthropic|openai)\b/gi, 'upstream-layer');
    });
  }

  return masked as T;
}
