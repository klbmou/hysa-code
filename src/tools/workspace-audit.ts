import type { ToolDefinition } from './types.js';
import { WorkspaceIndexer } from '../workspace/indexer.js';

export const workspaceAuditTool: ToolDefinition<{}> = {
  name: 'workspace_audit',
  description: 'Scans the repository and returns a comprehensive health report, dependencies, and code smell audit.',
  riskLevel: 'safe',
  approvalPolicy: 'auto',
  run: async (input, context) => {
    const cwd = context.cwd || process.cwd();
    const indexer = new WorkspaceIndexer(cwd);
    
    try {
      const health = await indexer.auditWorkspace();
      
      const summaryLines = [
        `### Workspace Health Audit`,
        `**Total Tracked Files:** ${health.totalFiles}`,
        `**Dependencies:** ${health.dependencies.length} prod, ${health.devDependencies.length} dev`,
        '',
        `#### Code Smells`,
        health.codeSmells.length > 0 ? health.codeSmells.map(s => `- ${s}`).join('\n') : 'No code smells detected! 🎉',
        '',
        `#### Core Directories`,
        ...Object.keys(health.structureMap).slice(0, 10).map(dir => `- **${dir}/** (${health.structureMap[dir].length} items)`),
        Object.keys(health.structureMap).length > 10 ? `- ...and ${Object.keys(health.structureMap).length - 10} more directories` : ''
      ];

      return {
        ok: true,
        summary: summaryLines.join('\n')
      };
    } catch (err: any) {
      return {
        ok: false,
        summary: `Failed to execute workspace audit: ${err.message}`
      };
    }
  }
};
