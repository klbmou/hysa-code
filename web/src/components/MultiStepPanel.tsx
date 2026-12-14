import React from 'react';
import type { AgentMultiStepResponse, AgentDecision } from '../lib/agent-api.js';

interface MultiStepPanelProps {
  task: string;
  running: boolean;
  result?: AgentMultiStepResponse;
  error?: string;
  onRun: () => void;
  hasPlanActions: boolean;
}

const DECISION_LABEL: Record<AgentDecision, string> = {
  CONTINUE: 'Continue',
  COMPLETE: 'Complete',
  STOP: 'Stop',
  BLOCKED: 'Blocked',
  REPLAN: 'Replan',
};

const DECISION_COLOR: Record<AgentDecision, string> = {
  CONTINUE: '#60a5fa',
  COMPLETE: '#22c55e',
  STOP: '#eab308',
  BLOCKED: '#ef4444',
  REPLAN: '#a78bfa',
};

const OBSERVATION_COLOR: Record<string, string> = {
  approval_required: 'b3b300',
  dry_run: 'eab308',
  blocked: 'ef4444',
  file_read_success: '22c55e',
  file_read_empty: '#9aa0a6',
  file_empty: '#9aa0a6',
  command_success: '22c55e',
  command_empty_output: '#9aa0a6',
  command_failed: 'ef4444',
  write_file_success: '22c55e',
  write_file_skipped: 'b3b300',
  list_files_success: '22c55e',
  list_files_empty: '#9aa0a6',
  tool_error: 'ef4444',
  no_actions: '#9aa0a6',
  os_action_success: '22c55e',
  os_action_failed: 'ef4444',
};

const STOPPED_LABEL: Record<string, string> = {
  completed: 'Completed',
  max_iterations: 'Max iterations reached',
  max_actions: 'Max actions reached',
  blocked: 'Blocked by safety policy',
  approval_required: 'Approval required',
  no_new_actions: 'No new actions',
  repeated_action: 'Repeated action detected',
  replanned: 'Replanned / task complete',
};

function observationColor(type: string): string {
  return OBSERVATION_COLOR[type] || '#60a5fa';
}

export default function MultiStepPanel({ task, running, result, error, onRun, hasPlanActions }: MultiStepPanelProps) {
  return (
    <div className="multi-step-panel">
      <div className="tool-plan-header">
        <span className="tool-plan-title">Agent Run (multi-step)</span>
        {running && <span className="multi-step-running">Running agent loop…</span>}
        {result && !running && (
          <span
            className={`multi-step-stopped ${result.blocked ? 'blocked' : result.pendingApproval ? 'approval' : 'done'}`}
          >
            {STOPPED_LABEL[result.stoppedReason] || result.stoppedReason}
          </span>
        )}
      </div>

      {task && <div className="multi-step-task">Task: {task}</div>}

      {running && (
        <div className="multi-step-note">
          Deterministic agent loop — safe steps run in dry-run, write/command actions only show as approval-required.
        </div>
      )}

      {error && (
        <div className="tool-plan-error">Agent run failed: {error}</div>
      )}

      {result && (
        <div className="multi-step-steps">
          {result.steps.length === 0 && (
            <div className="multi-step-empty">No steps produced — no tool actions proposed for this task.</div>
          )}
          {result.steps.map(step => (
            <div className="multi-step-iteration" key={step.iteration}>
              <div className="multi-step-iteration-header">
                <span className="multi-step-iteration-label">Iteration {step.iteration + 1}</span>
                <span
                  className="multi-step-decision"
                  style={{ color: DECISION_COLOR[step.decision] || '#999' }}
                >
                  {DECISION_LABEL[step.decision] || step.decision}
                </span>
                <span className="multi-step-action-count">{step.executedActions.length} action(s)</span>
              </div>

              {step.executedActions.length > 0 && (
                <div className="multi-step-actions">
                  {step.executedActions.map(a => (
                    <div className="multi-step-action" key={`${step.iteration}-${a.actionId}`}>
                      <span className={`multi-step-action-dot ${a.ok ? 'ok' : 'err'}`} />
                      <span className="multi-step-action-tool">{a.toolName}</span>
                      <span className="multi-step-action-summary">
                        {a.ok ? (a.summary || 'OK') : (a.error || a.summary || 'Failed')}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {step.observations.length > 0 && (
                <div className="multi-step-observations">
                  {step.observations.map((o, i) => (
                    <span
                      className="multi-step-observation"
                      key={`${step.iteration}-obs-${i}`}
                      style={{ color: observationColor(o.type) }}
                    >
                      {o.type}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {result && result.pendingApproval && (
        <div className="multi-step-approval-note">
          {hasPlanActions
            ? 'Write/command steps were NOT executed. Approve the actions in "Agent Actions" above and execute them there, then re-run the agent loop if needed.'
            : 'Approval-sensitive steps were NOT executed. Ask the task with explicit file/command intent to review proposed actions.'}
        </div>
      )}
      {result && result.blocked && (
        <div className="multi-step-blocked-note">All proposed actions were blocked by safety policy.</div>
      )}

      {!running && (
        <div className="tool-plan-footer">
          {!result && <span className="tool-plan-hint">Preview the deterministic agent loop for this task (safe steps only, nothing executes without consent).</span>}
          <button className="btn-execute" onClick={onRun}>
            {result ? 'Re-run agent loop' : 'Run agent loop (preview)'}
          </button>
        </div>
      )}
    </div>
  );
}