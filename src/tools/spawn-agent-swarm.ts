import type { ToolDefinition, ToolRunContext } from './types.js';
import type { SubAgentTask } from '../agent/types.js';

export interface SpawnSwarmInput {
  tasks: SubAgentTask[];
}

export const spawnAgentSwarmTool: ToolDefinition<SpawnSwarmInput> = {
  name: 'spawn_agent_swarm',
  description: 'Spawns a directed acyclic graph of sub-agents to execute tasks with dependencies. Use this to divide complex work into a graph of dependent modules.',
  riskLevel: 'safe',
  approvalPolicy: 'auto',
  run: async (input, context) => {
    if (!input.tasks || input.tasks.length === 0) {
      return { ok: false, summary: 'No tasks provided for swarm' };
    }
    
    const { TaskGraphOrchestrator } = await import('../agent/delegation.js');
    const orchestrator = new TaskGraphOrchestrator();
    const results = await orchestrator.executeGraph(input.tasks);
    
    const summary = results.map(r => 
      `[${r.taskId}] ${r.role} (${r.success ? 'Success' : 'Failed'}): ${r.summarizedContext || r.error}`
    ).join('\n');

    return {
      ok: true,
      summary: `Executed graph of ${input.tasks.length} agents.\n${summary}`
    };
  }
};
