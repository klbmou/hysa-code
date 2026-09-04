import React, { useEffect, useRef, forwardRef, useImperativeHandle } from 'react';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';

export interface SandboxTerminalRef {
  write: (text: string) => void;
  clear: () => void;
}

export const SandboxTerminal = forwardRef<SandboxTerminalRef, {}>((props, ref) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);

  useImperativeHandle(ref, () => ({
    write: (text: string) => {
      if (termRef.current) {
        termRef.current.write(text.replace(/\n/g, '\r\n'));
      }
    },
    clear: () => {
      if (termRef.current) {
        termRef.current.clear();
      }
    }
  }));

  useEffect(() => {
    if (!containerRef.current) return;
    
    const term = new Terminal({
      theme: {
        background: '#0f172a',
        foreground: '#e2e8f0'
      },
      fontSize: 13,
      fontFamily: 'Consolas, monospace',
      disableStdin: true
    });
    
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    
    term.open(containerRef.current);
    fitAddon.fit();
    
    termRef.current = term;
    fitAddonRef.current = fitAddon;
    
    const handleResize = () => fitAddon.fit();
    window.addEventListener('resize', handleResize);
    
    return () => {
      window.removeEventListener('resize', handleResize);
      term.dispose();
    };
  }, []);

  return (
    <div ref={containerRef} style={{ width: '100%', height: '200px', marginTop: '12px', borderRadius: '6px', overflow: 'hidden', padding: '8px', background: '#0f172a', border: '1px solid rgba(255,255,255,0.1)' }} />
  );
});
