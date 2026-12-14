import type { PersonaErrorCode, PersonaLanguage } from './types.js';

/**
 * Stock openers that make a persona sound robotic. Matched case-insensitively
 * at the start of the reply (after trimming leading whitespace/punctuation).
 */
export const DEFAULT_STOCK_OPENERS: string[] = [
  'بالطبع!',
  'بالطبع،',
  'بالتأكيد!',
  'بالتأكيد،',
  'بكل سرور!',
  'حسناً!',
  'حسنا،',
  'As an AI language model',
  "I'm a large language model",
  'I am a large language model',
  'As a large language model',
  'As a language model',
  'As an AI',
  "I'm an AI",
  'I am an AI',
  'Certainly!',
  'Certainly,',
  'Of course!',
  'Of course,',
  'Sure thing!',
  'I would be happy to help with that.',
  'I would be happy to',
  "I'd be happy to",
];

const PROVIDER_NAMES = [
  '9router',
  'openrouter',
  'openai',
  'anthropic',
  'gemini',
  'google',
  'groq',
  'deepseek',
  'ollama',
  'llama.cpp',
  'pollinations',
  'llm7',
  'puter',
  'opencode zen',
  'openrouter',
  'hysa ai',
];

const LEAK_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'stack_trace', re: /\bat\s+[\w$.]+\s*\([^)\n]*:\d+:\d+\)/ },
  { name: 'error_prefix', re: /^\s*Error:\s/m },
  { name: 'status_code', re: /\b(429|500|502|503|504)\b/ },
  { name: 'json_error', re: /"(error|stack|code)"\s*:/ },
  { name: 'file_path_win', re: /[A-Za-z]:\\[^\s"'<>|]+/ },
  { name: 'file_path_nix', re: /(^|\s)\/(?:home|usr|tmp|var|opt|root)\/[^\s"'<>|]+/ },
  { name: 'node_internal', re: /\b(node:internal|ERR_[A-Z_]+|UnhandledPromiseRejection)\b/ },
];

const FRIENDLY: Record<PersonaErrorCode, { arabic: string; english: string }> = {
  NAGHAM_UNAUTHORIZED: {
    arabic: 'لا أستطيع الوصول الآن. تأكدي أن المفتاح صحيح.',
    english: 'I cannot reach the service right now. Please check the key.',
  },
  NAGHAM_RATE_LIMITED: {
    arabic: 'طلبات كثيرة بسرعة. انتظر لحظة قصيرة ثم جرّب مرة أخرى.',
    english: 'Too many requests. Wait a moment and try again.',
  },
  NAGHAM_BUSY: {
    arabic: 'مشغولة قليلًا الآن. جرّب بعد لحظات.',
    english: 'I am busy right now. Try again in a moment.',
  },
  NAGHAM_TIMEOUT: {
    arabic: 'استغرق الرد وقتًا أطول من المتوقع. جرّب مرة أخرى.',
    english: 'The reply took too long. Please try again.',
  },
  NAGHAM_PROVIDER_DOWN: {
    arabic: 'الخدمة غير متاحة مؤقتًا. جرّب بعد قليل.',
    english: 'The service is temporarily unavailable. Try again shortly.',
  },
  NAGHAM_EMPTY_REPLY: {
    arabic: 'لم يصلني رد هذه المرة. أعيدي السؤال من فضلك.',
    english: 'I did not get a reply this time. Please rephrase and retry.',
  },
  NAGHAM_BAD_REQUEST: {
    arabic: 'لم أفهم الطلب. اكتبي رسالة أوضح.',
    english: 'I did not understand the request. Please make it clearer.',
  },
  NAGHAM_NOT_FOUND: {
    arabic: 'هذا المسار غير موجود.',
    english: 'That path does not exist.',
  },
  NAGHAM_INTERNAL: {
    arabic: 'حدث خطأ غير متوقع. جرّب مرة أخرى بعد لحظة.',
    english: 'Something unexpected happened. Try again in a moment.',
  },
};

export function friendlyErrorMessage(
  code: PersonaErrorCode,
  language: PersonaLanguage = 'arabic',
  requestId?: string,
): string {
  const base = FRIENDLY[code] || FRIENDLY.NAGHAM_INTERNAL;
  const text = language === 'english' ? base.english : base.arabic;
  return requestId ? `${text} (المرجع: ${requestId})` : text;
}

function stripStockOpeners(text: string, openers: string[]): string {
  let out = text.trimStart();
  let changed = true;
  while (changed) {
    changed = false;
    for (const opener of openers) {
      if (!opener) continue;
      if (out.toLowerCase().startsWith(opener.toLowerCase())) {
        out = out.slice(opener.length).trimStart();
        // Drop leftover separator punctuation after a stripped opener.
        out = out.replace(/^[,:;،؛.\-–—]+\s*/, '');
        changed = true;
      }
    }
  }
  return out;
}

export interface SanitizeOptions {
  openers?: string[];
  secretPatterns?: RegExp[];
}

export interface SanitizeResult {
  text: string;
  leaked: boolean;
  leakReasons: string[];
}

/** Detect internal leaks (stack traces, status codes, provider names, paths, secrets). */
export function detectLeaks(text: string, secretPatterns: RegExp[] = []): string[] {
  const reasons: string[] = [];
  const lower = text.toLowerCase();
  for (const provider of PROVIDER_NAMES) {
    if (lower.includes(provider)) reasons.push(`provider:${provider}`);
  }
  for (const { name, re } of LEAK_PATTERNS) {
    if (re.test(text)) reasons.push(name);
  }
  for (const pattern of secretPatterns) {
    if (new RegExp(pattern.source, pattern.flags.replace('g', '')).test(text)) {
      reasons.push('secret');
      break;
    }
  }
  return reasons;
}

/**
 * Clean a persona reply: strip stock openers and, if it leaks internals,
 * replace it with a friendly message. Never returns a partial raw error.
 */
export function sanitizeReply(
  text: string,
  options: SanitizeOptions & {
    language?: PersonaLanguage;
    requestId?: string;
    fallbackCode?: PersonaErrorCode;
  } = {},
): SanitizeResult {
  const openers = options.openers ?? DEFAULT_STOCK_OPENERS;
  const stripped = stripStockOpeners(text || '', openers);
  const reasons = detectLeaks(stripped, options.secretPatterns);

  if (reasons.length > 0) {
    return {
      text: friendlyErrorMessage(
        options.fallbackCode ?? 'NAGHAM_INTERNAL',
        options.language ?? 'arabic',
        options.requestId,
      ),
      leaked: true,
      leakReasons: reasons,
    };
  }

  const finalText = stripped || friendlyErrorMessage('NAGHAM_EMPTY_REPLY', options.language ?? 'arabic', options.requestId);
  return { text: finalText, leaked: false, leakReasons: [] };
}

/** Map an arbitrary error message to a persona error code. */
export function categorizePersonaFailure(message: string): PersonaErrorCode {
  const m = (message || '').toLowerCase();
  if (/429|rate limit|too many/.test(m)) return 'NAGHAM_RATE_LIMITED';
  if (/timeout|timed out|etimedout|abort/.test(m)) return 'NAGHAM_TIMEOUT';
  if (/401|403|unauthorized|invalid api key|invalid key/.test(m)) return 'NAGHAM_UNAUTHORIZED';
  if (/503|502|500|unavailable|econnrefused|econnreset|fetch failed|network/.test(m)) return 'NAGHAM_PROVIDER_DOWN';
  if (/empty|no content|no response/.test(m)) return 'NAGHAM_EMPTY_REPLY';
  if (/busy|concurren/.test(m)) return 'NAGHAM_BUSY';
  if (/bad request|400|invalid/.test(m)) return 'NAGHAM_BAD_REQUEST';
  return 'NAGHAM_INTERNAL';
}
