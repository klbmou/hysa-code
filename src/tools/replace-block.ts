import type { ToolDefinition, ToolRunContext } from './types.js';
import { executeReplaceBlock, type ReplaceBlockParams } from '../ai/tools.js';

export interface ReplaceBlockToolInput {
  path: string;
  target_snippet: string;
  replacement_snippet: string;
}

export const replaceBlockTool: ToolDefinition<ReplaceBlockToolInput, string> = {
  name: 'replace_block',
  description: 'Surgically replace an exact code block in a file (requires approval)',
  riskLevel: 'review',
  approvalPolicy: 'requires_approval',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Relative path of the file to modify' },
      target_snippet: { type: 'string', description: 'Exact block of code to find and replace' },
      replacement_snippet: { type: 'string', description: 'New code block to insert' },
    },
    required: ['path', 'target_snippet', 'replacement_snippet'],
  },
  async run(input: ReplaceBlockToolInput, context: ToolRunContext) {
    const cwd = context.cwd || process.cwd();

    if (context.dryRun) {
      return {
        ok: true,
        output: `[DRY-RUN] Would replace snippet in ${input.path}`,
        summary: `[DRY-RUN] Would replace snippet in ${input.path}`,
        proposedAction: {
          path: input.path,
          target_snippet: input.target_snippet,
          replacement_snippet: input.replacement_snippet,
        },
        requiresApproval: true,
        approvalReason: 'Modifying file content requires user approval',
      };
    }

    if (!context.approved) {
      return {
        ok: false,
        error: 'replace_block requires approval. Pass approved=true or dryRun=true to preview.',
        summary: 'replace_block requires approval',
        requiresApproval: true,
        approvalReason: 'Modifying file content requires user approval',
        proposedAction: {
          path: input.path,
          target_snippet: input.target_snippet,
          replacement_snippet: input.replacement_snippet,
        },
      };
    }

    const result = executeReplaceBlock(input, cwd);
    if (result.startsWith('Error:')) {
      return { ok: false, error: result, summary: result };
    }
    return { ok: true, output: result, summary: result };
  },
};
