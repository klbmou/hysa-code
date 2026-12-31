import type { ActivityStepInfo } from '../App';

interface ActivityLogProps {
  steps: ActivityStepInfo[];
  streaming?: boolean;
}

// Intentionally minimal: never render legacy planning pills.
// While streaming with no tokens yet, show only a subtle Thinking line.
export default function ActivityLog({ steps, streaming }: ActivityLogProps) {
  const safeSteps = Array.isArray(steps) ? steps.filter((s): s is ActivityStepInfo => !!s && typeof s === 'object') : [];
  const hasActive = safeSteps.some(s => s.status === 'start');
  if (!streaming || !hasActive) return null;
  return (
    <div className="activity-log" dir="auto" aria-live="polite">
      <span className="thinking-line">Thinking...</span>
    </div>
  );
}
