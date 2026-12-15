import React, { useRef, useEffect, useState, useCallback } from 'react';

export interface Attachment {
  id: string;
  name: string;
  ext: string;
  size: number;
  kind: 'text' | 'image' | 'pdf' | 'docx';
  textContent?: string;
  previewUrl?: string;
  type?: string;
  dataUrl?: string;
  pdfStatus?: 'extracting' | 'ready' | 'too_large' | 'failed' | 'scanned_pdf';
  pdfCharCount?: number;
  pdfTruncated?: boolean;
}

interface ComposerProps {
  onSend: (msg: string, attachments?: Attachment[]) => void;
  loading: boolean;
  onCancel?: () => void;
  prefillValue?: string;
  onClearPrefill?: () => void;
  hideSuggestions?: boolean;
}

let idCounter = 0;
function nextId(): string { return `att_${++idCounter}`; }

const ACCEPT = '.txt,.md,.json,.js,.ts,.tsx,.jsx,.css,.html,.png,.jpg,.jpeg,.webp,.pdf,.docx';
const TEXT_EXTS = new Set(['.txt', '.md', '.json', '.js', '.ts', '.tsx', '.jsx', '.css', '.html']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const PDF_EXTS = new Set(['.pdf']);
const DOCX_EXTS = new Set(['.docx']);

const SIZE_LIMITS: Record<string, number> = {
  text: 512 * 1024,
  image: 5 * 1024 * 1024,
  pdf: 10 * 1024 * 1024,
  docx: 10 * 1024 * 1024,
};

function getExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot === -1 ? '' : filename.substring(dot).toLowerCase();
}

function getCategory(ext: string): 'text' | 'image' | 'pdf' | 'docx' | null {
  if (TEXT_EXTS.has(ext)) return 'text';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (PDF_EXTS.has(ext)) return 'pdf';
  if (DOCX_EXTS.has(ext)) return 'docx';
  return null;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readTextFile(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsText(f);
  });
}

function readImageFile(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(f);
  });
}

export default function Composer({ onSend, loading, onCancel, prefillValue, onClearPrefill, hideSuggestions }: ComposerProps) {
  const [value, setValue] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [micSupported, setMicSupported] = useState<boolean | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  // Image generation availability comes from the server (9Router image models).
  const [imageStatus, setImageStatus] = useState<{ available: boolean; reason?: string }>({ available: true });
  useEffect(() => {
    let alive = true;
    fetch('/api/image/status')
      .then((r) => r.json())
      .then((d) => { if (alive) setImageStatus({ available: !!d.available, reason: typeof d.reason === 'string' ? d.reason : undefined }); })
      .catch(() => { /* keep the optimistic default */ });
    return () => { alive = false; };
  }, []);
  const sentCountRef = useRef(0);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    if (!loading && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [loading]);

  // Check speech recognition support
  useEffect(() => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    setMicSupported(!!SpeechRecognition);
  }, []);

  // Watch for prefill value from hero cards
  useEffect(() => {
    if (prefillValue && !loading) {
      setValue(prefillValue);
      if (textareaRef.current) {
        textareaRef.current.focus();
        const len = prefillValue.length;
        textareaRef.current.setSelectionRange(len, len);
      }
      if (onClearPrefill) onClearPrefill();
    }
  }, [prefillValue, loading, onClearPrefill]);

  const handleVoiceInput = useCallback(() => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    if (isRecording) {
      if (recognitionRef.current) {
        recognitionRef.current.stop();
        recognitionRef.current = null;
      }
      setIsRecording(false);
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = 'en-US';

    recognition.onresult = (event: any) => {
      let transcript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      setValue(prev => prev + transcript);
    };

    recognition.onerror = () => {
      setIsRecording(false);
      recognitionRef.current = null;
    };

    recognition.onend = () => {
      setIsRecording(false);
      recognitionRef.current = null;
    };

    recognition.start();
    recognitionRef.current = recognition;
    setIsRecording(true);
  }, [isRecording]);

  const handleImageGen = useCallback(() => {
    if (!imageStatus.available) return;
    const current = value.trim();
    if (current) {
      setValue(`/imagine ${current}`);
    } else {
      setValue('/imagine ');
    }
    if (textareaRef.current) {
      textareaRef.current.focus();
      const newLen = current ? `/imagine ${current}`.length : '/imagine '.length;
      setTimeout(() => textareaRef.current?.setSelectionRange(newLen, newLen), 0);
    }
  }, [value, imageStatus.available]);

  const addFiles = useCallback(async (fileList: FileList) => {
    setAttachError(null);
    const results: Attachment[] = [];

    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      const ext = getExtension(f.name);
      const category = getCategory(ext);
      const id = nextId();

      if (!category) {
        results.push({ id, name: f.name, ext, size: f.size, kind: 'text', textContent: `[Unsupported file: ${ext}]` });
        continue;
      }

      const limit = SIZE_LIMITS[category];
      if (f.size > limit) {
        setAttachError(`"${f.name}" exceeds the ${formatSize(limit)} size limit for ${category} files.`);
        continue;
      }

      if (category === 'text') {
        try {
          const text = await readTextFile(f);
          results.push({ id, name: f.name, ext, size: f.size, kind: 'text', textContent: text });
        } catch {
          results.push({ id, name: f.name, ext, size: f.size, kind: 'text', textContent: '[Error reading file]' });
        }
      } else if (category === 'image') {
        try {
          const url = await readImageFile(f);
          const att: Attachment = { id, name: f.name, ext, size: f.size, kind: 'image', previewUrl: url };
          results.push(att);
        } catch {
          results.push({ id, name: f.name, ext, size: f.size, kind: 'image' });
        }
      } else if (category === 'pdf') {
        const att: Attachment = { id, name: f.name, ext, size: f.size, kind: 'pdf', pdfStatus: 'extracting' };
        results.push(att);
        
        try {
          // Simplified - in production would use worker
        } catch {
          setAttachments(prev => prev.map(p => p.id === id ? { ...p, pdfStatus: 'failed' } : p));
        }
      } else if (category === 'docx') {
        results.push({ id, name: f.name, ext, size: f.size, kind: category });
      }
    }

    if (results.length > 0) {
      setAttachments(prev => [...prev, ...results]);
      if (textareaRef.current) textareaRef.current.focus();
    }
  }, []);

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      await addFiles(e.target.files);
      e.target.value = '';
    }
  }, [addFiles]);

  const removeAttachment = useCallback((id: string) => {
    setAttachments(prev => prev.filter(a => a.id !== id));
  }, []);

  const handleSend = () => {
    const text = value.trim();
    if ((!text && attachments.length === 0) || loading) return;
    const atts = attachments.length > 0 ? attachments : undefined;
    onSend(text, atts);
    setValue('');
    setAttachments([]);
    setAttachError(null);
    sentCountRef.current += 1;
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="composer">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPT}
        onChange={handleFileChange}
        style={{ display: 'none' }}
      />

      <div className={`composer-box${loading ? ' loading' : ''}`}>
        <div className="composer-input-row">
          <textarea
            ref={textareaRef}
            className="composer-textarea"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask about code, files, PDFs, images, or anything..."
            dir="auto"
            disabled={loading}
            rows={1}
          />
          <div className="composer-action-bar">
            <button
              className="composer-attach-btn"
              onClick={() => fileInputRef.current?.click()}
              title="Attach file or image"
              disabled={loading}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </button>
            <button
              className="composer-action-btn"
              onClick={handleImageGen}
              title={imageStatus.available ? 'Generate image' : (imageStatus.reason || 'Image generation unavailable')}
              disabled={loading || !imageStatus.available}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            </button>
            <button
              className={`composer-action-btn${isRecording ? ' recording' : ''}`}
              onClick={handleVoiceInput}
              title={micSupported ? (isRecording ? 'Click to stop recording' : 'Voice input') : 'Voice input not supported in this browser'}
              disabled={loading || !micSupported}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" y1="19" x2="12" y2="23" />
                <line x1="8" y1="23" x2="16" y2="23" />
              </svg>
            </button>
          </div>
        </div>
        <div className="composer-bottom">
          <div className="composer-left">
            {loading && onCancel && (
              <button className="composer-cancel-btn" onClick={onCancel}>Cancel</button>
            )}
            {!loading && (
              <span className="composer-hint">Enter to send · Shift+Enter for newline</span>
            )}
          </div>
          <button
            className="composer-send-btn"
            onClick={handleSend}
            disabled={loading || (!value.trim() && attachments.length === 0)}
            title="Send message"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}