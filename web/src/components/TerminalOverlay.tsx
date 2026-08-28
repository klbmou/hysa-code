import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';

export function TerminalOverlay() {
  const terminalRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [detectedError, setDetectedError] = useState<string | null>(null);
  const [fixing, setFixing] = useState(false);

  useEffect(() => {
    if (!isOpen || !terminalRef.current) return;
    
    if (!termRef.current) {
      const term = new Terminal({
        theme: { background: '#1e1e1e' },
        fontFamily: 'monospace'
      });
      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(terminalRef.current);
      fitAddon.fit();
      term.write('Welcome to HYSA Web Terminal\r\n$ ');
      
      let currentLine = '';
      term.onData(data => {
        if (data === '\r') {
          term.write('\r\n$ ');
          if (currentLine.match(/(error|exception|failed|traceback)/i)) {
            setDetectedError(currentLine);
          }
          currentLine = '';
        } else if (data === '\x7f') {
          term.write('\b \b');
          currentLine = currentLine.slice(0, -1);
        } else {
          term.write(data);
          currentLine += data;
        }
      });
      termRef.current = term;
    }
  }, [isOpen]);

  const handleFixError = async () => {
    if (!detectedError) return;
    setFixing(true);
    try {
      const res = await fetch('/api/chat/fix-error', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ errorLog: detectedError })
      });
      
      const reader = res.body?.getReader();
      if (!reader) return;
      const decoder = new TextDecoder();
      
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        
        const chunk = decoder.decode(value);
        const lines = chunk.split('\n');
        for (const line of lines) {
          if (!line.trim()) continue;
          if (line.startsWith('data: ')) {
            const data = JSON.parse(line.substring(6));
            if (data.type === 'done') {
              termRef.current?.write(`\r\n\x1b[32m[AI FIX]:\x1b[0m ${data.fullText}\r\n$ `);
              setDetectedError(null);
            }
          }
        }
      }
    } catch (e) {
      console.error(e);
    } finally {
      setFixing(false);
    }
  };

  return (
    <>
      <button 
        className="fp-action-btn" 
        style={{ position: 'fixed', bottom: 20, right: 20, zIndex: 100 }}
        onClick={() => setIsOpen(!isOpen)}
      >
        {isOpen ? 'Close Terminal' : 'Open Terminal'}
      </button>
      
      {isOpen && (
        <div style={{
          position: 'fixed', bottom: 60, right: 20, width: 600, height: 400, 
          backgroundColor: '#1e1e1e', zIndex: 99, borderRadius: 8, overflow: 'hidden', padding: 8,
          boxShadow: '0 4px 12px rgba(0,0,0,0.5)', display: 'flex', flexDirection: 'column'
        }}>
          {detectedError && (
            <div style={{ padding: '8px', backgroundColor: 'rgba(239, 68, 68, 0.2)', color: '#ef4444', borderRadius: '4px', marginBottom: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>Error detected: {detectedError}</span>
              <button 
                onClick={handleFixError}
                disabled={fixing}
                style={{ backgroundColor: '#ef4444', color: 'white', border: 'none', padding: '4px 8px', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
              >
                {fixing ? 'Fixing...' : 'Fix with AI'}
              </button>
            </div>
          )}
          <div ref={terminalRef} style={{ width: '100%', flex: 1 }} />
        </div>
      )}
    </>
  );
}
