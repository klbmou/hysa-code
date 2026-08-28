import React from 'react';
import { FileItem, EXT_COLORS, EXT_LABELS, formatSize } from '../utils/fileHelpers';

interface FileTreeProps {
  files: FileItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onUploadClick: () => void;
}

export function FileTree({ files, selectedId, onSelect, onRemove, onUploadClick }: FileTreeProps) {
  const statusDotClass = (f: FileItem) => {
    if (f.status === 'too_large') return 'too-large';
    if (f.status === 'coming_soon') return 'coming-soon';
    return 'ready';
  };

  const statusLabel = (f: FileItem) => {
    if (f.status === 'too_large') return 'Too large';
    if (f.status === 'coming_soon') return 'Coming soon';
    return 'Ready';
  };

  return (
    <aside className="fp-sidebar">
      <div className="fp-sidebar-header">
        <div className="fp-sidebar-title">Files</div>
        <button className="fp-add-btn" onClick={onUploadClick} title="Add file">
          + Add file
        </button>
      </div>
      {files.length > 0 ? (
        <div className="fp-file-list">
          {files.map(item => (
            <div
              key={item.id}
              className={p-file-item + (item.id === selectedId ? ' active' : '')}
              onClick={() => onSelect(item.id)}
            >
              <div className="fp-file-item-left">
                <span className="fp-file-ext" style={{ color: EXT_COLORS[item.ext] || 'var(--text-dim)' }}>
                  {EXT_LABELS[item.ext] || '?'}
                </span>
              </div>
              <div className="fp-file-item-body">
                <div className="fp-file-item-name">{item.name}</div>
                <div className="fp-file-item-meta">
                  <span className={p-status-dot  + statusDotClass(item)} />
                  {formatSize(item.size)} • {statusLabel(item)}
                </div>
              </div>
              <button
                className="fp-file-remove"
                onClick={(e) => { e.stopPropagation(); onRemove(item.id); }}
                title="Remove file"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="fp-sidebar-empty">
          <div className="fp-sidebar-empty-icon">+</div>
          <div className="fp-sidebar-empty-text">No files yet</div>
          <button className="fp-add-btn fp-add-btn-inline" onClick={onUploadClick}>
            + Add file
          </button>
          <div className="fp-sidebar-empty-hint">
            Drop files anywhere<br />or click Add file
          </div>
        </div>
      )}
    </aside>
  );
}
