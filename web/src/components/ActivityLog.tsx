import { useEffect, useMemo, useState } from 'react';
import type { ActivityStepInfo } from '../App';

interface ActivityLogProps {
  steps: ActivityStepInfo[];
  streaming?: boolean;
}

const REVEAL_MS = 450;

function stripDots(label: string): string {
  return label.replace(/\.{2,}$/, '').trim();
}

export default function ActivityLog({ steps, streaming }: ActivityLogProps) {
  const [expanded, setExpanded] = useState(false);
  const [revealed, setRevealed] = useState(1);
  const count = steps.length;

  useEffect(() => {
    setRevealed(r => Math.min(r, Math.max(count, 1)));
  }, [count]);

  useEffect(() => {
    if (!streaming) {
      setRevealed(count);
      return;
    }
    if (revealed >= count || count === 0) return;
    const t = setTimeout(() => setRevealed(r => Math.min(count, r + 1)), REVEAL_MS);
    return () => clearTimeout(t);
  }, [streaming, revealed, count]);

  const activeStep = useMemo(
    () => steps.find(s => s.status === 'start') || steps[steps.length - 1] || null,
    [steps]
  );
  const allDone = steps.length > 0 && steps.every(s => s.status === 'done');
  const headerLabel = activeStep ? stripDots(activeStep.label) : '';
  const headerIcon = allDone ? '✅' : '🔄';
  const visible = streaming ? Math.max(1, Math.min(count, revealed)) : count;

  if (steps.length === 0) return null;

  return (
    <div className={`activity-log${streaming ? ' activity-log-streaming' : ''}`} dir="rtl">
      <button
        type="button"
        className="activity-pill"
        onClick={() => setExpanded(e => !e)}
        aria-expanded={expanded}
      >
        <span className={`activity-pill-icon${allDone ? '' : ' activity-spinning'}`}>{headerIcon}</span>
        <span className="activity-pill-label">{headerLabel}</span>
        <span className="activity-pill-chevron">{expanded ? '▾' : '▸'}</span>
      </button>

      {expanded && (
        <ul className="activity-list">
          {steps.slice(0, visible).map(st => {
            const inProgress = streaming && st.status === 'start';
            return (
              <li key={st.step} className={`activity-row${allDone ? ' activity-row-done' : ''}`}>
                <span className={`activity-step-icon${inProgress ? ' activity-spinning' : ''}`}>
                  {allDone || st.status === 'done' ? '✅' : inProgress ? '🔄' : '•'}
                </span>
                <span className="activity-step-label">{stripDots(st.label)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}