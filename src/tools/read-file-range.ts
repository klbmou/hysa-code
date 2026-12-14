import type { ToolDefinition, ToolRunContext } from './types.js';
import { executeReadFileRange, type ReadFileRangeParams } from '../ai/tools.js';

export interface ReadFileRangeToolInput {
  path: string;
  start_line?: number;
  end_line?: number;
  skeleton?: boolean;
}

export const readFileRangeTool: ToolDefinition<ReadFileRangeToolInput, string> = {
  name: 'read_file_range',
  description: 'Read a window of lines (capped at 150) or structural skeleton from a file',
  riskLevel: 'safe',
  approvalPolicy: 'auto',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative path of the file to read' },
      start_line: { type: 'integer', description: 'Starting line number (1-indexed, default 1)' },
      end_line: { type: 'integer', description: 'Ending line number (inclusive, capped at start_line + 150)' },
      skeleton: { type: 'boolean', description: 'When true, extract top-level declarations with collapsed bodies' },
    },
    required: ['path'],
  },
  async run(input: ReadFileRangeToolInput, context: ToolRunContext) {
    const cwd = context.cwd || process.cwd();
    const result = executeReadFileRange(input, cwd);
    if (result.startsWith('Error:')) {
      return { ok: false, error: result, summary: result };
    }
    return { ok: true, output: result, summary: `read_file_range completed for ${input.path}` };
  },
};
