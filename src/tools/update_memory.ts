import type { ToolDefinition } from './types.js';
import {
  applyWorkspaceMemoryUpdate,
  ensureMemoryFile,
  getMemoryFilePath,
} from '../memory/memory-manager.js';
import type { MemoryUpdateType } from '../memory/memory-manager.js';

export interface UpdateWorkspaceMemoryInput {
  type?: MemoryUpdateType;
  content?: string;
  issue?: string;
  solution?: string;
  date?: string;
}

const MEMORY_UPDATE_TYPES: MemoryUpdateType[] = [
  'tech_stack',
  'architectural_rule',
  'resolved_bug',
  'preference',
  'project_name',
];

const TOOL_NAME = 'update_workspace_memory';

export const updateWorkspaceMemoryTool: ToolDefinition<UpdateWorkspaceMemoryInput> = {
  name: TOOL_NAME,
  description:
    'Appends structured entries to the persistent HYSA workspace long-term memory file (.hysa/memory.json) for the active project. Use after completing complex tasks to record architectural rules or decisions (type=architectural_rule), resolved bugs (type=resolved_bug with issue + solution), tech stack additions (type=tech_stack), user preferences (type=preference), or the project name (type=project_name). Appends only and de-duplicates; never overwrites existing entries.',
  riskLevel: 'safe',
  approvalPolicy: 'auto',
  run: async (input, context) => {
    const cwd = context.cwd || process.cwd();
    const type = input.type || 'architectural_rule';

    if (!MEMORY_UPDATE_TYPES.includes(type)) {
      return {
        ok: false,
        error: `Unknown memory update type: "${type}"`,
        summary: `Unknown memory update type: "${type}"`,
      };
    }

    if (type === 'resolved_bug') {
      if (!input.issue?.trim() || !input.solution?.trim()) {
        return {
          ok: false,
          error: 'resolved_bug requires both "issue" and "solution"',
          summary: 'resolved_bug requires both "issue" and "solution"',
        };
      }
    } else if (!input.content || !input.content.trim()) {
      return {
        ok: false,
        error: `"content" is required for memory update type "${type}"`,
        summary: `"content" is required for memory update type "${type}"`,
      };
    }

    const path = getMemoryFilePath(cwd);

    if (context.dryRun) {
      return {
        ok: true,
        summary: `Dry run: would append "${type}" entry to workspace memory at ${path}`,
        proposedAction: {
          tool: TOOL_NAME,
          input: {
            type,
            content: input.content,
            issue: input.issue,
            solution: input.solution,
            date: input.date,
          },
        },
      };
    }

    const { created } = ensureMemoryFile(cwd);
    const memory = applyWorkspaceMemoryUpdate(
      { type, content: input.content, issue: input.issue, solution: input.solution, date: input.date },
      cwd,
    );
    const stored = type === 'resolved_bug' ? `${input.issue} → ${input.solution}` : input.content;
    return {
      ok: true,
      output: { type, path, created, memory },
      summary: `Workspace memory updated (${type}${created ? ', file created' : ''}): ${stored} → ${path}`,
    };
  },
};