import React, { useState, useRef, useCallback, useEffect } from 'react';
import { FileTree } from './components/FileTree';
import { FileDetails } from './components/FileDetails';

import { FileItem, ACCEPT, SIZE_LIMITS, getExtension, getCategory } from './utils/fileHelpers';

let idCounter = 0;
function nextId(): string { return `file_${++idCounter}`; }

function readFileAsText(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsText(f);
  });
}

function readFileAsDataURL(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(f);
  });
}

export default function FilesPage() {
  const [files, setFiles] = useState<FileItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [customQuestion, setCustomQuestion] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const ws = new WebSocket(`ws://${window.location.host}/api/ws`);
    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'file_update') {
          // Sync logic here
        }
      } catch (e) {}
    };
    return () => ws.close();
  }, []);

  const processFile = async (f: File) => {
    const ext = getExtension(f.name);
    const category = getCategory(ext);

    const item: FileItem = {
      id: nextId(),
      name: f.name,
      size: f.size,
      ext,
      category: category || 'text',
      status: 'ready',
      textContent: null,
      previewUrl: null,
    };

    if (!category) {
      item.error = 'Unsupported file type';
      item.status = 'coming_soon';
      return item;
    }

if (f.size > SIZE_LIMITS[category]) {
      item.status = 'too_large';
      item.error = `File exceeds the size limit for ${category} files`;
      return item;
    }

    try {
      if (category === 'text') {
        item.textContent = await readFileAsText(f);
      } else if (category === 'image') {
        item.previewUrl = await readFileAsDataURL(f);
      } else {
        item.status = 'coming_soon';
      }
    } catch (e: any) {
      item.status = 'too_large';
      item.error = e.message;
    }

    return item;
  };

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const newItems: FileItem[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const item = await processFile(fileList[i]);
      newItems.push(item);
    }
    setFiles(prev => [...prev, ...newItems]);
    if (newItems.length > 0 && !selectedId) {
      setSelectedId(newItems[0].id);
    }
  };

  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const onDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files) {
      handleFiles(e.dataTransfer.files);
    }
  }, []);

  const removeFile = (id: string) => {
    setFiles(prev => prev.filter(f => f.id !== id));
    if (selectedId === id) {
      setSelectedId(null);
      setResult(null);
      setCustomQuestion('');
    }
  };

  const selected = files.find(f => f.id === selectedId) || null;

  const sendToAI = async (prompt: string) => {
    if (!selected || !selected.textContent) return;
    setLoading(true);
    setResult(null);
    setError(null);
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
body: JSON.stringify({
          messages: [
            {
              role: 'user',
              content: `Here is the content of the file "${selected.name}":\n\n\`\`\`\n${selected.textContent}\n\`\`\`\n\nTask: ${prompt}`
            }
          ]
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to analyze file');
      setResult(data.message);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleCustomQuestion = () => {
    if (customQuestion.trim()) {
      sendToAI(customQuestion.trim());
    }
  };

  return (
<div
      className="fp-layout"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="fp-header">
        <h1 className="fp-header-title">File Explorer & Analysis</h1>
        <button 
          className="fp-action-btn"
          style={{ position: 'absolute', right: 20, top: 20 }}
          onClick={async () => {
            try {
              const res = await fetch('/api/git/generate-commit', { method: 'POST' });
              const data = await res.json();
              if (data.error) alert(data.error);
              else alert("Commit Message:\n" + data.message);
            } catch (e) {
              alert("Failed to generate commit");
            }
          }}
        >
          Generate Commit
        </button>
        <div className="fp-header-sub">Drop files here to chat with them instantly (Local processing via Antigravity)</div>
      </div>

      <input
        type="file"
        ref={inputRef}
        style={{ display: 'none' }}
        multiple
        accept={ACCEPT}
        onChange={(e) => {
          if (e.target.files) handleFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {isDragging && (
        <div className="fp-drag-overlay">
          <div className="fp-drag-icon">??</div>
          <div className="fp-drag-text">Drop files here to analyze</div>
        </div>
      )}

      <div className="fp-content">
        <FileTree
          files={files}
          selectedId={selectedId}
          onSelect={(id) => { setSelectedId(id); setResult(null); setCustomQuestion(''); }}
          onRemove={removeFile}
          onUploadClick={() => inputRef.current?.click()}
        />

        <FileDetails
          files={files}
          selected={selected}
          error={error}
          setError={setError}
          loading={loading}
          result={result}
          customQuestion={customQuestion}
          setCustomQuestion={setCustomQuestion}
          handleCustomQuestion={handleCustomQuestion}
          sendToAI={sendToAI}
          onUploadClick={() => inputRef.current?.click()}
        />
      </div>
      
      
    </div>
  );
}
