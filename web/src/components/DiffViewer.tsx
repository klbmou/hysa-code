import React from 'react';

export interface PendingAgentAction {
  actionId: string;
  tool: string;
  path: string;
  targetSnippet: string;
  replacementSnippet: string;
  status: 'pending' | 'approved' | 'rejected';
}

export interface DiffViewerProps {
  action: PendingAgentAction;
  onResolve?: (actionId: string, approved: boolean) => void | Promise<void>;
  isResolving?: boolean;
}

export default function DiffViewer({ action, onResolve, isResolving }: DiffViewerProps) {
  const targetLines = action.targetSnippet ? action.targetSnippet.split('\n') : [];
  const replacementLines = action.replacementSnippet ? action.replacementSnippet.split('\n') : [];

  return (
    <div className="my-3 w-full rounded-xl border border-[#37393b] bg-[#1a1b1d] overflow-hidden shadow-lg animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-[#202225] border-b border-[#2d2f31]">
        <div className="flex items-center gap-2.5 truncate">
          <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-950/50 text-amber-300 border border-amber-800/40 select-none">
            {action.tool === 'write_file' ? 'New File Proposal' : 'Agent Edit Proposal'}
          </span>
          <span className="font-mono text-xs text-neutral-300 truncate" title={action.path}>
            {action.path}
          </span>
        </div>
        <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider">
          {action.status}
        </div>
      </div>

      {/* Unified Diff View */}
      <div className="p-3 space-y-0.5 font-mono text-xs overflow-x-auto max-h-96 bg-[#161719]">
        {targetLines.map((line, idx) => (
          <div
            key={`del-${idx}`}
            className="flex items-start bg-red-950/40 text-red-200 border-l-2 border-red-500 px-3 py-0.5 whitespace-pre-wrap break-all select-text font-mono"
          >
            <span className="select-none text-red-400/70 w-5 flex-shrink-0">- </span>
            <span className="flex-1">{line || ' '}</span>
          </div>
        ))}

        {replacementLines.map((line, idx) => (
          <div
            key={`ins-${idx}`}
            className="flex items-start bg-emerald-950/40 text-emerald-200 border-l-2 border-emerald-500 px-3 py-0.5 whitespace-pre-wrap break-all select-text font-mono"
          >
            <span className="select-none text-emerald-400/70 w-5 flex-shrink-0">+ </span>
            <span className="flex-1">{line || ' '}</span>
          </div>
        ))}
      </div>

      {/* Action Bar */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-[#202225] border-t border-[#2d2f31]">
        <div className="text-[11px] text-neutral-400">
          {action.status === 'pending'
            ? action.tool === 'write_file'
              ? 'Review new file contents before creating on disk.'
              : 'Review proposed code changes before applying to disk.'
            : action.status === 'approved'
            ? action.tool === 'write_file'
              ? 'File created on disk.'
              : 'Changes approved and applied to file.'
            : 'Proposal rejected by user.'}
        </div>
        <div className="flex items-center gap-2">
          {action.status === 'pending' ? (
            <>
              <button
                type="button"
                disabled={isResolving}
                onClick={() => onResolve?.(action.actionId, false)}
                className="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-xs text-neutral-300 transition cursor-pointer disabled:opacity-50"
              >
                Reject
              </button>
              <button
                type="button"
                disabled={isResolving}
                onClick={() => onResolve?.(action.actionId, true)}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white transition cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
              >
                {isResolving ? (
                  <>
                    <span className="w-3 h-3 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                    <span>Applying...</span>
                  </>
                ) : (
                  action.tool === 'write_file' ? 'Approve & Create' : 'Approve & Apply'
                )}
              </button>
            </>
          ) : action.status === 'approved' ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400 font-medium px-2 py-1 rounded bg-emerald-950/30 border border-emerald-800/30">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <polyline points="20 6 9 17 4 12" />
              </svg>
              Applied
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-neutral-400 px-2 py-1 rounded bg-neutral-800/40 border border-neutral-700/30">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
              Rejected
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
