import type { ToolDefinition, ToolRunContext } from './types.js';
import { executeGrepSearch, type GrepSearchParams } from '../ai/tools.js';

export interface GrepSearchToolInput {
  query: string;
  path?: string;
  extension?: string;
}

export const grepSearchTool: ToolDefinition<GrepSearchToolInput, string> = {
  name: 'grep_search',
  description: 'Search workspace files for a string or regex pattern (capped at 30 matches)',
  riskLevel: 'safe',
  approvalPolicy: 'auto',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Substring or regular expression to search for across files' },
      path: { type: 'string', description: 'Optional relative directory path to search within' },
      extension: { type: 'string', description: 'Optional file extension filter, e.g. ".ts"' },
    },
    required: ['query'],
  },
  async run(input: GrepSearchToolInput, context: ToolRunContext) {
    const cwd = context.cwd || process.cwd();
    const result = executeGrepSearch(input, cwd);
    if (result.startsWith('Error:')) {
      return { ok: false, error: result, summary: result };
    }
    return { ok: true, output: result, summary: `grep_search completed for query "${input.query}"` };
  },
};
