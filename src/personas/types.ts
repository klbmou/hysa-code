export type PersonaLanguage = 'arabic' | 'english';

export const PERSONA_ERROR_CODES = {
  UNAUTHORIZED: 'NAGHAM_UNAUTHORIZED',
  RATE_LIMITED: 'NAGHAM_RATE_LIMITED',
  BUSY: 'NAGHAM_BUSY',
  TIMEOUT: 'NAGHAM_TIMEOUT',
  PROVIDER_DOWN: 'NAGHAM_PROVIDER_DOWN',
  EMPTY_REPLY: 'NAGHAM_EMPTY_REPLY',
  BAD_REQUEST: 'NAGHAM_BAD_REQUEST',
  NOT_FOUND: 'NAGHAM_NOT_FOUND',
  INTERNAL: 'NAGHAM_INTERNAL',
} as const;

export type PersonaErrorCode = (typeof PERSONA_ERROR_CODES)[keyof typeof PERSONA_ERROR_CODES];

/**
 * A persona is a server-side definition of who is answering. It is resolved
 * from the authenticated key or the route, never from a client-supplied
 * system prompt.
 */
export interface Persona {
  /** Stable identifier, also used as the route/app id. */
  id: string;
  /** Human-readable display name. */
  displayName: string;
  /** Builds the system prompt for this persona. */
  buildSystemPrompt(options?: PersonaPromptOptions): string;
  /** Tool names this persona may use. Empty means no tools at all. */
  allowedTools: string[];
  /** Whether the agent planner may run for this persona. */
  allowPlanner: boolean;
  /** Whether project context (tree, git, files) may be injected. */
  allowProjectContext: boolean;
  /** Whether the persona may trigger web search. */
  allowWebSearch: boolean;
  /** Default response language. */
  defaultLanguage: PersonaLanguage;
  /** Rate limits for this persona's endpoints. */
  rateLimits: PersonaRateLimits;
  /** Model policy: which model preference the persona asks for. */
  modelPolicy: PersonaModelPolicy;
  /** How errors are surfaced to the user. */
  errorStyle: PersonaErrorStyle;
  /** True when the persona text or traits still need the owner's review. */
  needsOwnerReview?: boolean;
}

export interface PersonaPromptOptions {
  userName?: string;
  workspace?: {
    type?: string;
    fileCount?: number;
    tree?: string;
  };
}

export interface PersonaRateLimits {
  /** Requests per window per key. */
  perKeyMaxRequests: number;
  /** Requests per window per IP. */
  perIpMaxRequests: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /** Maximum concurrent in-flight requests. */
  maxConcurrency: number;
  /** Upstream request timeout in milliseconds. */
  requestTimeoutMs: number;
}

export interface PersonaModelPolicy {
  /** Model preference passed to the router (e.g. 'auto'). */
  preferredModel: string;
  /** Allow the provider fallback chain. */
  allowFallback: boolean;
}

export interface PersonaErrorStyle {
  /** Language used for friendly error messages. */
  language: PersonaLanguage;
  /** Include a request id in error messages. */
  includeRequestId: boolean;
}
