import React, { useState, useCallback, useRef, useEffect } from 'react';
import type { Attachment } from './Composer.js';
import markdownit from 'markdown-it';
import Prism from 'prismjs';
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-markdown';
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-yaml';
import 'prismjs/components/prism-diff';

const md = markdownit({
  html: false,
  breaks: true,
  linkify: true,
});

interface SourceLink {
  domain: string;
  title: string;
  url?: string;
}

export interface Source {
  title: string;
  url: string;
  snippet?: string;
  rank: number;
}

function extractSourceLinks(text: string): SourceLink[] {
  const links: SourceLink[] = [];
  const urlPattern = /\[([^\]]+)\]\(([^)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = urlPattern.exec(text)) !== null) {
    try {
      const domain = new URL(match[2]).hostname.replace(/^www\./, '');
      const title = match[1];
      if (!links.some(l => l.domain === domain && l.title === title)) {
        links.push({ domain, title, url: match[2] });
      }
    } catch { /* skip invalid URLs */ }
  }
  return links.slice(0, 5);
}

interface MessageBubbleProps {
  kind: 'user' | 'assistant';
  content: string;
  attachments?: Attachment[];
  onCopy?: (text: string) => void;
  sourceFiles?: string;
  streaming?: boolean;
  className?: string;
  sources?: Source[];
}

function hasRtlChars(text: string): boolean {
  const rtlRange = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
  return rtlRange.test(text);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const EXT_COLOR: Record<string, string> = {
  '.txt': '#8888a0', '.md': '#a855f7', '.json': '#f59e0b', '.js': '#f7df1e',
  '.ts': '#3178c6', '.tsx': '#3178c6', '.jsx': '#61dafb', '.css': '#3b82f6',
  '.html': '#ef4444', '.png': '#22c55e', '.jpg': '#22c55e', '.jpeg': '#22c55e',
  '.webp': '#22c55e', '.pdf': '#ef4444', '.docx': '#3b82f6',
};

const EXT_LABEL: Record<string, string> = {
  '.txt': 'TXT', '.md': 'MD', '.json': 'JSON', '.js': 'JS', '.ts': 'TS',
  '.tsx': 'TSX', '.jsx': 'JSX', '.css': 'CSS', '.html': 'HTML',
  '.png': 'IMG', '.jpg': 'IMG', '.jpeg': 'IMG', '.webp': 'IMG',
  '.pdf': 'PDF', '.docx': 'DOCX',
};

function renderMarkdown(text: string): React.ReactNode[] {
  const safeText = (text || '').trim();
  if (!safeText || safeText === '< >' || safeText === '<>' || safeText === '&lt; &gt;' || safeText === '&lt;&gt;' || safeText.includes('&lt;&gt;') || safeText.includes('< >')) return [];
  let tokens: ReturnType<typeof md.parse> = [];
  try {
    tokens = md.parse(safeText, {});
  } catch {
    return [<p key="fallback" className="msg-paragraph" dir="auto">{safeText}</p>];
  }
  const parts: React.ReactNode[] = [];
  let i = 0;

  while (i < tokens.length) {
    const t = tokens[i];

    // Code fences
    if (t.type === 'fence') {
      parts.push(
        <CodeBlock key={`cb-${parts.length}`} language={(t.info || '').trim()} code={t.content} />
      );
      i++;
      continue;
    }

    if (t.type === 'code_block') {
      parts.push(<CodeBlock key={`cb-${parts.length}`} language="" code={t.content} />);
      i++;
      continue;
    }

    // Headings
    if (t.type === 'heading_open') {
      const level = parseInt(t.tag.slice(1), 10);
      const Tag = `h${level}` as keyof JSX.IntrinsicElements;
      const inline = tokens[i + 1];
      const html = inline ? md.renderer.renderInline([inline], md.options, {}) : '';
      parts.push(<Tag key={`h-${parts.length}`} dir="auto" dangerouslySetInnerHTML={{ __html: html }} />);
      i += 3;
      continue;
    }

    // Paragraph
    if (t.type === 'paragraph_open') {
      const inline = tokens[i + 1];
      const html = inline ? md.renderer.renderInline([inline], md.options, {}) : '';
      if (html.trim()) {
        parts.push(<p key={`p-${parts.length}`} className="msg-paragraph" dir="auto" dangerouslySetInnerHTML={{ __html: html }} />);
      }
      i += 3;
      continue;
    }

    // Unordered list
    if (t.type === 'bullet_list_open') {
      const items: string[] = [];
      i++;
      while (i < tokens.length && tokens[i].type !== 'bullet_list_close') {
        if (tokens[i].type === 'list_item_open') {
          i++;
          const inner = tokens.find((tk, idx) => idx >= i && tk.type === 'inline');
          if (inner) items.push(inner.content);
          while (i < tokens.length && tokens[i].type !== 'list_item_close') i++;
          if (i < tokens.length) i++;
        } else i++;
      }
      if (i < tokens.length) i++;
      parts.push(
        <ul key={`ul-${parts.length}`} className="msg-list">
          {items.map((item, idx) => (
            <li key={idx} dir="auto" dangerouslySetInnerHTML={{ __html: md.renderInline(item) }} />
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (t.type === 'ordered_list_open') {
      const items: string[] = [];
      i++;
      while (i < tokens.length && tokens[i].type !== 'ordered_list_close') {
        if (tokens[i].type === 'list_item_open') {
          i++;
          const inner = tokens.find((tk, idx) => idx >= i && tk.type === 'inline');
          if (inner) items.push(inner.content);
          while (i < tokens.length && tokens[i].type !== 'list_item_close') i++;
          if (i < tokens.length) i++;
        } else i++;
      }
      if (i < tokens.length) i++;
      parts.push(
        <ol key={`ol-${parts.length}`} className="msg-list">
          {items.map((item, idx) => (
            <li key={idx} dir="auto" dangerouslySetInnerHTML={{ __html: md.renderInline(item) }} />
          ))}
        </ol>
      );
      continue;
    }

    // Horizontal rule
    if (t.type === 'hr') {
      parts.push(<hr key={`hr-${parts.length}`} className="msg-hr" />);
      i++;
      continue;
    }

    // Lone inline (no wrapping paragraph)
    if (t.type === 'inline') {
      const html = md.renderer.renderInline([t], md.options, {});
      if (html.trim()) {
        parts.push(<p key={`p-${parts.length}`} className="msg-paragraph" dir="auto" dangerouslySetInnerHTML={{ __html: html }} />);
      }
      i++;
      continue;
    }

    i++;
  }

  return parts;
}

function CopyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="20 6 9 17 4 12"></polyline>
    </svg>
  );
}

function SourcesPopover({ sources, onClose }: { sources: Source[]; onClose: () => void }) {
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const handleClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('keydown', handleKey);
    document.addEventListener('mousedown', handleClick);
    return () => {
      document.removeEventListener('keydown', handleKey);
      document.removeEventListener('mousedown', handleClick);
    };
  }, [onClose]);

  return (
    <>
      <div className="sources-overlay" onClick={onClose} />
      <div className="sources-popover" ref={popoverRef}>
        <div className="sources-popover-header">Sources</div>
        {sources.map(s => (
          <div key={s.rank} className="source-row">
            <div className="source-row-num">{s.rank}</div>
            <div className="source-row-body">
              <div className="source-row-title">{s.title}</div>
              <div className="source-row-domain">{getDomain(s.url)}</div>
              {s.snippet && <div className="source-row-snippet">{s.snippet}</div>}
              <a className="source-row-link" href={s.url} target="_blank" rel="noopener noreferrer">Open link <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginLeft: '4px', display: 'inline-block' }}><path d="M7 17l9.2-9.2M17 16.5V7H7.5"/></svg></a>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function getDomain(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

function SourceChips({ sources, onOpen }: { sources: Source[]; onOpen: () => void }) {
  return (
    <div className="source-chips">
      {sources.map(s => (
        <span key={s.rank} className="source-chip" onClick={onOpen} title={`${s.title} - ${getDomain(s.url)}`}>
          [{s.rank}]
        </span>
      ))}
    </div>
  );
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const shortLang = language.split(/\s+/)[0] || '';
  const prismLang = Prism.languages[shortLang] ? shortLang : '';

  let highlighted = '';
  if (prismLang) {
    try {
      highlighted = Prism.highlight(code, Prism.languages[prismLang], prismLang);
    } catch {
      highlighted = code.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
  } else {
    highlighted = code.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [code]);

  return (
    <div className="msg-code-block" dir="ltr">
      <div className="msg-code-header">
        <span className="msg-code-lang">{language || 'code'}</span>
        <span className="msg-code-size">{code.split('\n').length} lines</span>
        <button className={`msg-code-copy${copied ? ' copied' : ''}`} onClick={handleCopy} title="Copy code">
          {copied ? <CheckIcon /> : <CopyIcon />}
          <span className="msg-code-copy-label">{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <div className="msg-code-scroll">
        <pre className="msg-code-pre"><code className={`language-${shortLang || 'text'}`} dangerouslySetInnerHTML={{ __html: highlighted }} /></pre>
      </div>
    </div>
  );
}

function AttachmentCard({ attachment }: { attachment: Attachment }) {
  const a = attachment;
  let note = '';
  if (a.kind === 'image') {
    note = 'Image';
  } else if (a.kind === 'pdf' && a.pdfStatus === 'ready') note = 'PDF text extracted';
  else if (a.kind === 'pdf' && (a.pdfStatus === 'scanned_pdf' || a.pdfStatus === 'failed')) note = 'Scanned PDF - OCR not available';
  else if (a.kind === 'pdf' && a.pdfStatus === 'too_large') note = 'PDF too large';
  else if (a.kind === 'pdf') note = 'PDF';

  return (
    <div className={`msg-attach msg-attach-${a.kind}`}>
      {a.kind === 'image' && a.previewUrl ? (
        <div className="msg-attach-image-wrap">
          <img src={a.previewUrl} alt={a.name} className="msg-attach-image" />
          <div className="msg-attach-image-meta">
            <span className="msg-attach-name">{a.name}</span>
            <span className="msg-attach-size">{formatBytes(a.size)}</span>
          </div>
        </div>
      ) : (
        <div className="msg-attach-row">
          <span className="msg-attach-badge" style={{ color: EXT_COLOR[a.ext] || 'var(--text-dim)' }}>
            {EXT_LABEL[a.ext] || a.ext.slice(1).toUpperCase()}
          </span>
          <div className="msg-attach-info">
            <span className="msg-attach-name">{a.name}</span>
            <span className="msg-attach-size">
              {formatBytes(a.size)}
                {a.kind === 'pdf' && a.pdfCharCount ? ` - ${a.pdfCharCount.toLocaleString()} chars` : ''}
            </span>
          </div>
          {note && <span className="msg-attach-note">{note}</span>}
          {a.kind === 'pdf' && a.pdfTruncated && (
            <span className="msg-attach-warn">Truncated</span>
          )}
        </div>
      )}
    </div>
  );
}

export default function MessageBubble({ kind, content, attachments, onCopy, sourceFiles, streaming, className, sources }: MessageBubbleProps) {
  // HARD KILL-SWITCH FOR GHOST ARTIFACT
  const safeText = typeof content === 'string' ? content.trim() : '';
  if (
    safeText === '< >' ||
    safeText === '<>' ||
    safeText === '&lt; &gt;' ||
    safeText === '&lt;&gt;' ||
    safeText.includes('&lt;&gt;') ||
    safeText.includes('< >')
  ) {
    return null; // DESTROY THE COMPONENT ENTIRELY
  }

  const safeContent = content || '';
  const rtl = hasRtlChars(safeContent);
  const sourceLinks = safeContent ? extractSourceLinks(safeContent) : [];
  const [showSources, setShowSources] = useState(false);
  const hasStructuredSources = sources && sources.length > 0;

  if (kind === 'assistant') {
    return (
      <div className={`msg-row assistant${className ? ` ${className}` : ''}`} style={{ display: "flex", justifyContent: "flex-start", width: "100%", marginBottom: "24px" }}>
        <div className="assistant-inner">
          
          <div className="assistant-block">
            {sourceFiles && (
              <div className="msg-attach-source">Using {sourceFiles}</div>
            )}
            <div className={`assistant-bubble ${rtl ? "arabic" : ""} ${streaming ? "streaming" : ""}`} style={{ display: "inline-block", maxWidth: "75%", background: "rgba(30, 41, 59, 0.85)", backdropFilter: "blur(16px)", border: "1px solid rgba(255, 255, 255, 0.1)", color: "#e2e8f0", padding: "12px 20px", borderRadius: "20px 20px 20px 4px" }}>
              <div className="assistant-content" dir={rtl ? 'rtl' : 'auto'}>
                {streaming && !safeContent ? (
                  <span className="msg-typing" role="status" aria-label="Thinking">
                    <span className="msg-typing-dot" />
                    <span className="msg-typing-dot" />
                    <span className="msg-typing-dot" />
                  </span>
                ) : (
                  renderMarkdown(safeContent)
                )}
                {streaming && safeContent && <span className="msg-cursor" aria-hidden="true" />}
              </div>
            </div>
            {hasStructuredSources && !streaming && (
              <>
                <SourceChips sources={sources!} onOpen={() => setShowSources(true)} />
                {showSources && <SourcesPopover sources={sources!} onClose={() => setShowSources(false)} />}
              </>
            )}
            {!hasStructuredSources && sourceLinks.length > 0 && !streaming && (
              <div className="msg-sources">
                {sourceLinks.map((link, i) => (
                  <span key={i} className="msg-source-chip">
                    {link.url ? (
                      <a href={link.url} target="_blank" rel="noopener noreferrer">{link.domain}</a>
                    ) : (
                      link.domain
                    )}
                  </span>
                ))}
              </div>
            )}
            {onCopy && content && (
              <div className="msg-actions">
                <button className="msg-action-btn" onClick={() => onCopy(content)} title="Copy entire response">
                  Copy all
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="msg-row user" style={{ display: 'flex', justifyContent: 'flex-end', width: '100%', marginBottom: '1.5rem' }}>
      <div className="user-inner" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', maxWidth: '80%', width: '100%' }}>
        <div
          className={`user-bubble${rtl ? ' rtl' : ''}`}
          dir={rtl ? 'rtl' : 'auto'}
          style={{ display: 'block', width: 'fit-content', maxWidth: '80%', backgroundColor: '#4f46e5', color: 'white', padding: '12px 16px', borderRadius: '20px 20px 4px 20px', wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}
        >
          {safeContent}
        </div>
        {attachments && attachments.length > 0 && (
          <div className="attachment-list" style={{ marginTop: '8px', display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'flex-end' }}>
            {attachments.map(a => (
              <AttachmentCard key={a.id} attachment={a} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
