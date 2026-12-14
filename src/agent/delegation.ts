import { executeMultiStepPlan } from './multi-step-agent.js';
import type { SubAgentTask, DelegationResult } from './types.js';

export type MultiStepPlanExecutor = (input: Parameters<typeof executeMultiStepPlan>[0]) => ReturnType<typeof executeMultiStepPlan>;

export class TaskGraphOrchestrator {
  private activeTasks: Map<string, SubAgentTask> = new Map();
  private results: Map<string, DelegationResult> = new Map();

  constructor(private readonly executor: MultiStepPlanExecutor = executeMultiStepPlan) {}

  /**
   * Executes a directed acyclic graph of tasks.
   */
  async executeGraph(tasks: SubAgentTask[]): Promise<DelegationResult[]> {
    tasks.forEach(t => {
      t.state = 'pending';
      this.activeTasks.set(t.id, t);
    });

    const completionPromises: Map<string, Promise<DelegationResult>> = new Map();

    const getCompletionPromise = (task: SubAgentTask): Promise<DelegationResult> => {
      if (completionPromises.has(task.id)) {
        return completionPromises.get(task.id)!;
      }

      const deps = task.dependencies || [];
      const depPromises = deps
        .filter(depId => this.activeTasks.has(depId))
        .map(depId => getCompletionPromise(this.activeTasks.get(depId)!));

      const promise = Promise.all(depPromises).then(async (depResults) => {
        // If any dependency failed, fail this task without running
        const failedDep = depResults.find(r => !r.success);
        if (failedDep) {
          task.state = 'failed';
          const res: DelegationResult = {
            taskId: task.id,
            role: task.role,
            success: false,
            summarizedContext: '',
            error: `Dependency ${failedDep.taskId} failed.`,
            iterationsUsed: 0
          };
          this.results.set(task.id, res);
          return res;
        }

        task.state = 'running';
        const res = await this.runIsolatedAgent(task, depResults);
        task.state = res.success ? 'resolved' : 'failed';
        this.results.set(task.id, res);
        return res;
      });

      completionPromises.set(task.id, promise);
      return promise;
    };

    const allPromises = tasks.map(t => getCompletionPromise(t));
    await Promise.all(allPromises);

    return Array.from(this.results.values());
  }

  private async runIsolatedAgent(task: SubAgentTask, depResults: DelegationResult[]): Promise<DelegationResult> {
    try {
      let depContext = '';
      if (depResults.length > 0) {
        depContext = `\n\nDependencies completed:\n` + depResults.map(r => `[${r.taskId}] Findings: ${r.summarizedContext}`).join('\n');
      }

      const result = await this.executor({
        userText: `[Role: ${task.role}] ${task.instruction}${depContext}`,
        source: 'test',
        maxIterations: 2, 
        filesMentioned: task.targetFiles
      });

      return {
        taskId: task.id,
        role: task.role,
        success: result.stoppedReason === 'completed',
        summarizedContext: JSON.stringify({
          executedActions: result.allExecutedActions.length,
          findings: result.toolContextForAi
        }),
        iterationsUsed: result.iterationsUsed
      };
    } catch (err: any) {
      return {
        taskId: task.id,
        role: task.role,
        success: false,
        summarizedContext: '',
        error: err.message,
        iterationsUsed: 0
      };
    }
  }
}
