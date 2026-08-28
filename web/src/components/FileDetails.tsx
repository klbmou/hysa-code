import React from 'react';
import { Editor } from '@monaco-editor/react';
import { FileItem, formatSize, EXT_LABELS } from '../utils/fileHelpers';

interface FileDetailsProps {
  files: FileItem[];
  selected: FileItem | null;
  error: string | null;
  setError: (err: string | null) => void;
  loading: boolean;
  result: string | null;
  customQuestion: string;
  setCustomQuestion: (q: string) => void;
  handleCustomQuestion: () => void;
  sendToAI: (prompt: string) => void;
  onUploadClick: () => void;
}

export function FileDetails({
  files, selected, error, setError, loading, result,
  customQuestion, setCustomQuestion, handleCustomQuestion, sendToAI, onUploadClick
}: FileDetailsProps) {
  return (
    <main className="fp-main">
      {error && (
        <div className="fp-error-bar">
          <span>{error}</span>
          <button className="fp-error-close" onClick={() => setError(null)}>�</button>
        </div>
      )}

      {!selected ? (
        <div className="fp-welcome">
          {files.length === 0 ? (
            <>
              <div className="fp-welcome-icon">??</div>
              <div className="fp-welcome-title">Add a file to summarize, explain, or ask questions.</div>
              <div className="fp-welcome-hint">Supports text files now � Images, PDF &amp; DOCX coming soon</div>
              <button className="fp-welcome-btn" onClick={onUploadClick}>
                + Add file
              </button>
            </>
          ) : (
            <div className="fp-welcome">
              <div className="fp-welcome-title-sm">Select a file to preview or analyze</div>
            </div>
          )}
        </div>
      ) : selected.status === 'too_large' ? (
        <div className="fp-preview-card">
          <div className="fp-preview-card-icon">??</div>
          <div className="fp-preview-card-title">{selected.name}</div>
          <div className="fp-preview-card-desc">{selected.error || 'File is too large'}</div>
          <div className="fp-info-rows">
            <div className="fp-info-row"><span className="fp-info-label">Size</span><span className="fp-info-value">{formatSize(selected.size)}</span></div>
            <div className="fp-info-row"><span className="fp-info-label">Type</span><span className="fp-info-value">{EXT_LABELS[selected.ext] || selected.ext}</span></div>
          </div>
        </div>
      ) : selected.category === 'text' ? (
        <div className="fp-text-preview">
          <div className="fp-preview-header">
            <span className="fp-preview-filename">{selected.name}</span>
            <span className="fp-preview-meta">{formatSize(selected.size)} � {selected.textContent ? selected.textContent.length.toLocaleString() + ' chars' : ''}</span>
          </div>
          <div className="fp-preview-box" style={{ height: '500px', width: '100%' }}>
            {selected.textContent ? (
              <Editor
                height="100%"
                theme="vs-dark"
                path={selected.name}
                language={['.ts', '.tsx'].includes(selected.ext) ? 'typescript' : ['.js', '.jsx'].includes(selected.ext) ? 'javascript' : selected.ext === '.css' ? 'css' : selected.ext === '.html' ? 'html' : selected.ext === '.json' ? 'json' : selected.ext === '.md' ? 'markdown' : 'plaintext'}
                value={selected.textContent}
                options={{ readOnly: true, minimap: { enabled: false } }}
              />
            ) : 'Loading...'}
          </div>
          <div className="fp-actions-section">
            <div className="fp-actions-label">Actions</div>
            <div className="fp-action-buttons">
              <button className="fp-action-btn" onClick={() => sendToAI('summarize this file')} disabled={loading || !selected.textContent}>
                {loading ? 'Working...' : 'Summarize'}
              </button>
              <button className="fp-action-btn" onClick={() => sendToAI('explain what this file does')} disabled={loading || !selected.textContent}>
                {loading ? 'Working...' : 'Explain'}
              </button>
              <button className="fp-action-btn" onClick={() => sendToAI('extract the key points from this file')} disabled={loading || !selected.textContent}>
                {loading ? 'Working...' : 'Extract Key Points'}
              </button>
            </div>
            <div className="fp-custom-question">
              <input
                type="text"
                className="fp-question-input"
                placeholder="Ask about this file..."
                value={customQuestion}
                onChange={(e) => setCustomQuestion(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleCustomQuestion(); }}
                disabled={loading || !selected.textContent}
              />
              <button className="fp-question-btn" onClick={handleCustomQuestion} disabled={loading || !customQuestion.trim() || !selected.textContent}>
                {loading ? '...' : 'Ask'}
              </button>
            </div>
          </div>
          {loading && (
            <div className="fp-result-card">
              <div className="fp-result-loading">
                <span className="fp-loading-dot" /><span className="fp-loading-dot" /><span className="fp-loading-dot" />
                <span className="fp-result-loading-text">HYSA is analyzing...</span>
              </div>
            </div>
          )}
          {result && !loading && (
            <div className="fp-result-card">
              <div className="fp-result-header">Result</div>
              <div className="fp-result-body">{result}</div>
            </div>
          )}
        </div>
      ) : selected.category === 'image' ? (
        <div className="fp-preview-card">
          <div className="fp-preview-header">
            <span className="fp-preview-filename">{selected.name}</span>
            <span className="fp-preview-meta">{formatSize(selected.size)} � {selected.ext.toUpperCase()}</span>
          </div>
          {selected.previewUrl ? (
            <div className="fp-image-container">
              <img src={selected.previewUrl} alt={selected.name} className="fp-image-preview" />
            </div>
          ) : (
            <div className="fp-image-placeholder">Preview not available</div>
          )}
          <div className="fp-coming-soon-card">
            <div className="fp-coming-soon-icon">??</div>
            <div className="fp-coming-soon-title">Image understanding coming soon</div>
            <div className="fp-coming-soon-desc">Vision support will allow HYSA to analyze images, screenshots, and diagrams.</div>
          </div>
        </div>
      ) : selected.category === 'pdf' ? (
        <div className="fp-preview-card">
          <div className="fp-preview-header">
            <span className="fp-preview-filename">{selected.name}</span>
            <span className="fp-preview-meta">{formatSize(selected.size)} � PDF</span>
          </div>
          <div className="fp-coming-soon-card">
            <div className="fp-coming-soon-icon">??</div>
            <div className="fp-coming-soon-title">PDF reading coming soon</div>
            <div className="fp-coming-soon-desc">HYSA will be able to extract text from PDF documents for summarization and analysis.</div>
          </div>
        </div>
      ) : selected.category === 'docx' ? (
        <div className="fp-preview-card">
          <div className="fp-preview-header">
            <span className="fp-preview-filename">{selected.name}</span>
            <span className="fp-preview-meta">{formatSize(selected.size)} � DOCX</span>
          </div>
          <div className="fp-coming-soon-card">
            <div className="fp-coming-soon-icon">??</div>
            <div className="fp-coming-soon-title">DOCX reading coming soon</div>
            <div className="fp-coming-soon-desc">HYSA will be able to read Word documents for text extraction and analysis.</div>
          </div>
        </div>
      ) : (
        <div className="fp-preview-card">
          <div className="fp-preview-card-icon">??</div>
          <div className="fp-preview-card-title">{selected.name}</div>
          <div className="fp-preview-card-desc">Unknown file type</div>
        </div>
      )}
    </main>
  );
}
