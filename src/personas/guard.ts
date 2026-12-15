import type { PersonaErrorCode, PersonaLanguage } from './types.js';
import { detectSecrets } from '../utils/secrets.js';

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

/**
 * Error-shaped content that must never reach a user as model output.
 * Deliberately narrow: normal prose (prices like "500", brand names like
 * "Google") must pass through untouched.
 */
const OUTPUT_LEAK_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'stack_trace', re: /\bat\s+[\w$.<>]+\s*\([^)\n]*:\d+:\d+\)/ },
  { name: 'error_prefix', re: /^\s*(?:Error|TypeError|RangeError|SyntaxError|ReferenceError|AggregateError|Unhandled|FATAL|Traceback)\b[^\n]*:/m },
  { name: 'json_error', re: /"(error|stack|code)"\s*:/ },
  { name: 'file_path_win', re: /[A-Za-z]:\\[^\s"'<>|]+/ },
  { name: 'file_path_nix', re: /(^|\s)\/(?:home|usr|tmp|var|opt|root)\/[^\s"'<>|]+/ },
  { name: 'node_internal', re: /\b(node:internal|ERR_[A-Z_]+|UnhandledPromiseRejection)\b/ },
];

/**
 * Leaks that only matter for INTERNAL error text (never for model output):
 * provider/model names and bare HTTP status codes.
 */
const ERROR_LEAK_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'status_code', re: /\b(429|500|502|503|504)\b/ },
];

const FRIENDLY: Record<PersonaErrorCode, { arabic: string; english: string }> = {
  NAGHAM_UNAUTHORIZED: {
    arabic: 'لا أستطيع الوصول الآن. المفتاح غير صالح أو مفقود.',
    english: 'I cannot reach the service right now. Please check the key.',
  },
  NAGHAM_RATE_LIMITED: {
    arabic: 'طلبات كثيرة بسرعة. ستتوفر الخدمة بعد لحظات قصيرة.',
    english: 'Too many requests. Wait a moment and try again.',
  },
  NAGHAM_BUSY: {
    arabic: 'مشغولة قليلًا الآن. يمكن المحاولة بعد لحظات.',
    english: 'I am busy right now. Try again in a moment.',
  },
  NAGHAM_TIMEOUT: {
    arabic: 'استغرق الرد وقتًا أطول من المتوقع. يمكن إعادة المحاولة.',
    english: 'The reply took too long. Please try again.',
  },
  NAGHAM_PROVIDER_DOWN: {
    arabic: 'الخدمة غير متاحة مؤقتًا. يمكن المحاولة بعد قليل.',
    english: 'The service is temporarily unavailable. Try again shortly.',
  },
  NAGHAM_EMPTY_REPLY: {
    arabic: 'لم يصلني رد هذه المرة. يمكن إعادة صياغة السؤال والمحاولة.',
    english: 'I did not get a reply this time. Please rephrase and retry.',
  },
  NAGHAM_BAD_REQUEST: {
    arabic: 'لم أفهم الطلب. الرجاء إرسال رسالة أوضح.',
    english: 'I did not understand the request. Please make it clearer.',
  },
  NAGHAM_NOT_FOUND: {
    arabic: 'هذا المسار غير موجود.',
    english: 'That path does not exist.',
  },
  NAGHAM_INTERNAL: {
    arabic: 'حدث خطأ غير متوقع. يمكن المحاولة بعد لحظة.',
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

export function stripStockOpeners(text: string, openers: string[]): string {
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

/**
 * Detect leaks in MODEL OUTPUT: only error-shaped content (stack traces,
 * "Error:" prefixes, JSON error blobs, absolute file paths, internal node
 * markers) and secret-looking strings. Provider names and bare status codes
 * are intentionally NOT flagged here - a normal answer may mention "Google"
 * or a price of "500".
 */
export function detectLeaks(text: string, secretPatterns: RegExp[] = []): string[] {
  const reasons: string[] = [];
  for (const { name, re } of OUTPUT_LEAK_PATTERNS) {
    if (re.test(text)) reasons.push(name);
  }
  if (detectSecrets(text).length > 0) reasons.push('secret');
  for (const pattern of secretPatterns) {
    if (reasons.includes('secret')) break;
    if (new RegExp(pattern.source, pattern.flags.replace('g', '')).test(text)) {
      reasons.push('secret');
    }
  }
  return reasons;
}

/**
 * Detect leaks in INTERNAL ERROR MESSAGES (provider names, status codes and
 * the output patterns). Used to decide whether an error text is safe to show;
 * never applied to a normal model reply.
 */
export function detectErrorLeaks(text: string, secretPatterns: RegExp[] = []): string[] {
  const reasons = detectLeaks(text, secretPatterns);
  const lower = text.toLowerCase();
  for (const provider of PROVIDER_NAMES) {
    if (lower.includes(provider)) reasons.push(`provider:${provider}`);
  }
  for (const { name, re } of ERROR_LEAK_PATTERNS) {
    if (re.test(text)) reasons.push(name);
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
