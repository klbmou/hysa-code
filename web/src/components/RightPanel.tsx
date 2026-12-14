import React, { useState, useRef, useMemo } from 'react';
import Editor from '@monaco-editor/react';
import LogViewer from './LogViewer.js';
import { usePyodide } from '../hooks/usePyodide.js';
import { runJsCode } from '../utils/jsSandbox.js';
import { SandboxTerminal, SandboxTerminalRef } from './SandboxTerminal.js';
import RegexTester from './RegexTester.js';
import JsonBeautifier from './JsonBeautifier.js';

type RightTab = 'code' | 'diff' | 'terminal' | 'logs' | 'regex' | 'json';

interface RightPanelProps {
  tab: RightTab;
  onTabChange: (tab: RightTab) => void;
  onClose: () => void;
  selectedFile: string | null;
  fileContent: string;
  onFileChange: (content: string) => void;
  onSave: () => void;
  saveMsg: string | null;
  diffContent: string | null;
  diffPath: string | null;
  terminalOutput: string | null;
  terminalType: 'output' | 'error';
}

function getLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
    json: 'json', md: 'markdown', css: 'css', html: 'html',
    py: 'python', rs: 'rust', go: 'go', java: 'java',
    c: 'c', cpp: 'cpp', h: 'c', yaml: 'yaml', yml: 'yaml',
    toml: 'toml', sh: 'shell', bash: 'shell', sql: 'sql',
    graphql: 'graphql', xml: 'xml', svg: 'xml',
  };
  return map[ext] || 'plaintext';
}

export default function RightPanel({
  tab, onTabChange, onClose,
  selectedFile, fileContent, onFileChange, onSave, saveMsg,
  diffContent, diffPath,
  terminalOutput, terminalType,
}: RightPanelProps) {
  const [copied, setCopied] = React.useState(false);
  const [showSandbox, setShowSandbox] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const terminalRef = useRef<SandboxTerminalRef>(null);
  const { loadPyodide } = usePyodide();

  const handleCopyFile = () => {
    if (!fileContent) return;
    navigator.clipboard.writeText(fileContent).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };

  const isRunSupported = selectedFile && (
    selectedFile.endsWith('.js') || selectedFile.endsWith('.ts') || 
    selectedFile.endsWith('.py') || selectedFile === 'javascript' || 
    selectedFile === 'python'
  );

  const isJson = useMemo(() => {
    if (selectedFile?.endsWith('.json') || selectedFile === 'json') return true;
    if (fileContent && fileContent.trim().startsWith('{') || fileContent.trim().startsWith('[')) {
      try {
        JSON.parse(fileContent);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }, [selectedFile, fileContent]);

  const handleRun = React.useCallback(async () => {
    if (!fileContent) return;
    setShowSandbox(true);
    setIsRunning(true);
    
    setTimeout(async () => {
      terminalRef.current?.clear();
      terminalRef.current?.write('\\x1b[36m$ Running sandbox...\\x1b[0m\\n');
      
      try {
        if (selectedFile?.endsWith('.js') || selectedFile === 'javascript') {
          await runJsCode(fileContent, (text) => terminalRef.current?.write(text));
          terminalRef.current?.write('\\n\\x1b[32mProcess exited (0)\\x1b[0m\\n');
        } else if (selectedFile?.endsWith('.py') || selectedFile === 'python') {
          try {
            const pyodide = await loadPyodide();
            pyodide.setStdout({ batched: (msg: string) => terminalRef.current?.write(msg + '\\n') });
            pyodide.setStderr({ batched: (msg: string) => terminalRef.current?.write('\\x1b[31m' + msg + '\\x1b[0m\\n') });
            
            await pyodide.runPythonAsync(fileContent);
            terminalRef.current?.write('\\n\\x1b[32mProcess exited (0)\\x1b[0m\\n');
          } catch (err: any) {
            terminalRef.current?.write('\\n\\x1b[31m' + err.toString() + '\\x1b[0m\\n');
          }
        }
      } catch (err: any) {
        terminalRef.current?.write('\\n\\x1b[31mInternal Error: ' + err.toString() + '\\x1b[0m\\n');
      } finally {
        setIsRunning(false);
      }
    }, 100);
  }, [fileContent, selectedFile, loadPyodide]);


  const hoverCache = useRef(new Map<string, string>());
  const hoverProviderRef = useRef<any>(null);

  const handleEditorDidMount = (editor: any, monaco: any) => {
    if (hoverProviderRef.current) {
      hoverProviderRef.current.dispose();
    }
    hoverProviderRef.current = monaco.languages.registerHoverProvider('*', {
      provideHover: async (model: any, position: any) => {
        const lineContent = model.getLineContent(position.lineNumber).trim();
        if (lineContent.length < 10) return null;

        if (hoverCache.current.has(lineContent)) {
          return {
            contents: [{ value: '**✨ AI Explanation**' }, { value: hoverCache.current.get(lineContent) }]
          };
        }

        try {
          const res = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              messages: [{ role: 'user', content: 'Explain this line of code concisely in 1-2 sentences:\n' + lineContent }],
              model: 'auto'
            })
          });
          const data = await res.json();
          hoverCache.current.set(lineContent, data.message);
          return {
            contents: [{ value: '**✨ AI Explanation**' }, { value: data.message }]
          };
        } catch {
          return null;
        }
      }
    });
  };

  return (
    <div className="right-panel" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="right-panel-header">
        <div className="right-panel-tabs">
          <button className={`rp-tab ${tab === 'code' ? 'active' : ''}`} onClick={() => onTabChange('code')}>Code</button>
          {isJson && <button className={`rp-tab ${tab === 'json' ? 'active' : ''}`} onClick={() => onTabChange('json')}>JSON Tree</button>}
          <button className={`rp-tab ${tab === 'diff' ? 'active' : ''}`} onClick={() => onTabChange('diff')}>Diff</button>
          <button className={`rp-tab ${tab === 'terminal' ? 'active' : ''}`} onClick={() => onTabChange('terminal')}>System</button>
          <button className={`rp-tab ${tab === 'logs' ? 'active' : ''}`} onClick={() => onTabChange('logs')}>Logs</button>
          <button className={`rp-tab ${tab === 'regex' ? 'active' : ''}`} onClick={() => onTabChange('regex')}>Regex</button>
        </div>
        <button className="rp-close" onClick={onClose}>x</button>
      </div>
      <div className="right-panel-body" style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
        {tab === 'code' && (
          selectedFile ? (
            <>
              <div className="rp-file-info" style={{ flexShrink: 0 }}>
                <span className="rp-file-path">{selectedFile}</span>
              </div>
              <div className="rp-actions" style={{ flexShrink: 0 }}>
                {saveMsg && (
                  <span className={`rp-save-msg ${saveMsg.includes('Error') ? 'error' : 'success'}`}>{saveMsg}</span>
                )}
                {isRunSupported && (
                  <button className="rp-action-btn" onClick={handleRun} disabled={isRunning} style={{ color: '#38bdf8', borderColor: 'rgba(56,189,248,0.3)' }}>
                    {isRunning ? 'Running...' : 'Run in Sandbox'}
                  </button>
                )}
                <button className="rp-action-btn" onClick={handleCopyFile}>{copied ? 'Copied' : 'Copy'}</button>
                <button className="rp-action-btn primary" onClick={onSave}>Save</button>
              </div>
              <div className="right-panel-editor" style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                <div style={{ flex: 1 }}>
                  <Editor
                    height="100%"
                    language={getLanguage(selectedFile)}
                    value={fileContent}
                    onChange={(val) => onFileChange(val || '')}
                    onMount={handleEditorDidMount}
                    theme="vs-dark"
                    options={{
                      fontSize: 13,
                      fontFamily: "'Cascadia Code', 'Fira Code', 'Consolas', monospace",
                      minimap: { enabled: false },
                      scrollBeyondLastLine: false,
                      lineNumbers: 'on',
                      renderWhitespace: 'selection',
                      tabSize: 2,
                      wordWrap: 'on',
                    }}
                  />
                </div>
                {showSandbox && (
                  <div style={{ flexShrink: 0, borderTop: '1px solid rgba(255,255,255,0.1)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: '#1e293b' }}>
                      <span style={{ fontSize: '0.75rem', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '1px' }}>Sandbox Terminal</span>
                      <button onClick={() => setShowSandbox(false)} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '1.2rem', lineHeight: 1 }}>&times;</button>
                    </div>
                    <div style={{ padding: '0 8px 8px 8px', background: '#1e293b' }}>
                      <SandboxTerminal ref={terminalRef} />
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="right-panel-empty">
              <span className="rp-empty-icon">&gt;_</span>
              <span>Select a file to preview</span>
            </div>
          )
        )}
        {tab === 'diff' && (
          diffContent ? (
            <div className="rp-diff" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
              <div className="rp-diff-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 16px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                <span className="rp-diff-path">{diffPath || 'Diff'}</span>
                <button 
                  onClick={async () => {
                    if (!diffContent) return;
                    setIsRunning(true);
                    try {
                      const res = await fetch('/api/chat', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          messages: [
                            { role: 'user', content: 'Generate a short, concise Git commit message for this diff:\n\n' + diffContent }
                          ],
                          model: 'auto'
                        })
                      });
                      const data = await res.json();
                      alert('Generated Commit Message:\n\n' + data.message);
                    } catch (e) {
                      alert('Error generating commit message.');
                    } finally {
                      setIsRunning(false);
                    }
                  }}
                  disabled={isRunning}
                  style={{ padding: '4px 12px', background: '#38bdf8', color: '#0f172a', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600 }}
                >
                  {isRunning ? 'Generating...' : '✨ Generate Commit Message'}
                </button>
              </div>
              <div className="rp-diff-body" style={{ flex: 1, overflowY: 'auto' }}>
                {diffContent.split('\n').map((line, i) => {
                  let cls = '';
                  if (line.startsWith('+')) cls = 'diff-add';
                  else if (line.startsWith('-')) cls = 'diff-remove';
                  else if (line.startsWith('@@')) cls = 'diff-header';
                  return <div key={i} className={cls}>{line}</div>;
                })}
              </div>
            </div>
          ) : (
            <div className="right-panel-empty">No diff to show</div>
          )
        )}
        {tab === 'terminal' && (
          terminalOutput ? (
            <div className="rp-terminal">
              <div className={terminalType === 'error' ? 'term-error' : 'term-output'}>{terminalOutput}</div>
            </div>
          ) : (
            <div className="right-panel-empty">No terminal output</div>
          )
        )}
        {tab === 'logs' && (
          <LogViewer />
        )}
        {tab === 'regex' && (
          <RegexTester />
        )}
        {tab === 'json' && (
          <JsonBeautifier jsonString={fileContent} />
        )}
      </div>
    </div>
  );
}
