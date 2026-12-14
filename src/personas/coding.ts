import type { Persona } from './types.js';
import { buildSystemPrompt } from '../prompts/system.js';

/**
 * The default coding assistant persona. Its prompt is the existing coding
 * system prompt, so the coding route keeps its current behavior.
 */
export const codingPersona: Persona = {
  id: 'coding',
  displayName: 'HYSA Code',
  buildSystemPrompt(options) {
    return buildSystemPrompt(undefined, undefined, undefined, undefined, undefined, options?.userName);
  },
  allowedTools: [
    'read_file',
    'edit_file',
    'write_file',
    'replace_block',
    'read_file_range',
    'grep_search',
    'list_files',
    'execute_command',
    'list_symbols',
    'find_references',
    'search_imports',
    'summarize_file',
    'explain_function',
  ],
  allowPlanner: true,
  allowProjectContext: true,
  allowWebSearch: true,
  defaultLanguage: 'english',
  rateLimits: {
    perKeyMaxRequests: 60,
    perIpMaxRequests: 60,
    windowMs: 60_000,
    maxConcurrency: 8,
    requestTimeoutMs: 120_000,
  },
  modelPolicy: {
    preferredModel: 'auto',
    allowFallback: true,
  },
  errorStyle: {
    language: 'english',
    includeRequestId: true,
  },
};
