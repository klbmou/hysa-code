import { useEffect, useMemo, useState } from 'react';
import type { ActivityStepInfo } from '../App';

interface ActivityLogProps {
  steps: ActivityStepInfo[];
  streaming?: boolean;
}

const REVEAL_MS = 450;

function stripDots(label: string): string {
  return String(label || '').replace(/\.{2,}$/, '').trim();
}

export default function ActivityLog({ steps, streaming }: ActivityLogProps) {
  const safeSteps = Array.isArray(steps) ? steps.filter((s): s is ActivityStepInfo => !!s && typeof s === 'object') : [];
  const [expanded, setExpanded] = useState(false);
  const [revealed, setRevealed] = useState(1);
  const count = safeSteps.length;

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
    () => safeSteps.find(s => s.status === 'start') || safeSteps[safeSteps.length - 1] || null,
    [safeSteps]
  );
  const allDone = safeSteps.length > 0 && safeSteps.every(s => s.status === 'done');
  const headerLabel = activeStep ? stripDots(activeStep.label || '') : '';
  const headerIcon = allDone ? '✓' : '…';
  const visible = streaming ? Math.max(1, Math.min(count, revealed)) : count;

  if (safeSteps.length === 0) return null;

  return (
    <div className={`activity-log${streaming ? ' activity-log-streaming' : ''}`} dir="auto">
      <button type="button" className="activity-pill" onClick={() => setExpanded(e => !e)} aria-expanded={expanded}>
        <span className={`activity-pill-icon${allDone ? '' : ' activity-spinning'}`}>{headerIcon}</span>
        <span className="activity-pill-label">{headerLabel}</span>
        <span className="activity-pill-chevron">{expanded ? '▴' : '▾'}</span>
      </button>
      {expanded && (
        <ul className="activity-list">
          {safeSteps.slice(0, visible).map((st: ActivityStepInfo, idx: number) => {
            const inProgress = !!streaming && st.status === 'start';
            return (
              <li key={String(st.step || idx)} className={`activity-row${allDone ? ' activity-row-done' : ''}`}>
                <span className={`activity-step-icon${inProgress ? ' activity-spinning' : ''}`}>{allDone || st.status === 'done' ? '✓' : inProgress ? '…' : '•'}</span>
                <span className="activity-step-label">{stripDots(st.label || '')}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
