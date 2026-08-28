import React, { useState, useEffect, useRef, useCallback } from 'react';
import MessageBubble from './components/MessageBubble.js';

const COMMANDS = [
  { cmd: 'hysa chat', desc: 'Start interactive AI session' },
  { cmd: 'hysa web', desc: 'Launch the Web UI' },
  { cmd: 'hysa config', desc: 'View or update config' },
  { cmd: 'hysa providers', desc: 'List available providers' },
  { cmd: 'hysa doctor', desc: 'Run diagnostics' },
  { cmd: 'hysa models <provider>', desc: 'List provider models' },
];

const FEATURES = [
  { title: 'Web chat interface', desc: 'Full-featured chat with streaming responses and code diffs.' },
  { title: 'Source browsing', desc: 'Browse, upload, and manage project files directly from the browser.' },
  { title: 'Provider routing', desc: 'Bring your own key for OpenRouter, Gemini, Groq, DeepSeek and more.' },
  { title: 'Terminal CLI', desc: 'Full terminal interface when you prefer speed over visuals.' },
  { title: 'Image generation', desc: 'Generate and display images inline via the AI provider.' },
  { title: 'Arabic and English', desc: 'Full bilingual support with proper RTL layout.' },
];

const WORKFLOW = [
  { num: '01', title: 'Chat with your codebase', desc: 'HYSA reads your files to understand the full project context.' },
  { num: '02', title: 'Review proposed changes', desc: 'See exactly what will change before anything touches your files.' },
  { num: '03', title: 'Approve or reject', desc: 'Approve and HYSA writes the file. Reject and nothing changes.' },
  { num: '04', title: 'Run commands safely', desc: 'Tests, linters, and builds -- dangerous commands always ask first.' },
];

const GREETING = 'HYSA Code initialized. How can I help you with your codebase?';

function makeInitMessage(typewriter) {
  return { id: 'init', role: 'assistant', content: GREETING, typewriter: !!typewriter };
}

function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  return (
    <button className="ed-install-copy" onClick={() => {
      navigator.clipboard.writeText(text).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }).catch(() => {});
    }}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function InstallBlock() {
  const [tab, setTab] = useState('npm');
  const npmCmd = 'npm install -g hysa-code';
  const devCmds = [
    'git clone https://github.com/klbmou/hysa-code',
    'cd hysa-code && npm install && npm run build',
  ];
  return (
    <div className="ed-install-block">
      <div className="ed-install-tabs">
        <button className={`ed-install-tab${tab === 'npm' ? ' active' : ''}`} onClick={() => setTab('npm')}>Quick install</button>
        <button className={`ed-install-tab${tab === 'dev' ? ' active' : ''}`} onClick={() => setTab('dev')}>From source</button>
      </div>
      {tab === 'npm' ? (
        <div className="ed-install-command">
          <span className="ed-install-prompt">$</span>
          <span className="ed-install-text">{npmCmd}</span>
          <CopyButton text={npmCmd} />
        </div>
      ) : (
        <div>
          {devCmds.map((cmd, i) => (
            <div key={i} className="ed-install-command" style={{ borderTop: i > 0 ? 'none' : undefined }}>
              <span className="ed-install-prompt">$</span>
              <span className="ed-install-text">{cmd}</span>
            </div>
          ))}
          <CopyButton text={devCmds.join(' && ')} />
        </div>
      )}
      <div className="ed-install-footer">
        <span className="ed-install-badge">Node.js 18+</span>
        <span>Requires npm and Node.js 18 or later</span>
      </div>
    </div>
  );
}

function CustomDropdown({ options, value, onChange }) {
  const [isOpen, setIsOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setIsOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);
  return (
    <div className={`custom-dropdown${isOpen ? ' open' : ''}`} ref={ref}>
      <div className="custom-dropdown-selected" onClick={() => setIsOpen(o => !o)}>
        {value}
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="6 9 12 15 18 9" /></svg>
      </div>
      {isOpen && (
        <div className="custom-dropdown-options">
          {options.map(opt => (
            <div key={opt} className={`custom-dropdown-option${opt === value ? ' active' : ''}`} onClick={() => { onChange(opt); setIsOpen(false); }}>
              {opt}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TypewriterText({ text, speed = 24 }) {
  const [displayed, setDisplayed] = useState('');
  const idx = useRef(0);
  useEffect(() => {
    idx.current = 0;
    setDisplayed('');
    const timer = setInterval(() => {
      idx.current += 1;
      setDisplayed(text.slice(0, idx.current));
      if (idx.current >= text.length) clearInterval(timer);
    }, speed);
    return () => clearInterval(timer);
  }, [text, speed]);
  const done = displayed.length >= text.length;
  return <span>{displayed}{!done && <span className="typewriter-cursor" />}</span>;
}

function FileChip({ file, onRemove }) {
  const kb = (file.size / 1024).toFixed(1);
  return (
    <span className="file-chip">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /></svg>
      {file.name} <span style={{ opacity: 0.6 }}>({kb} KB)</span>
      <button className="file-chip-remove" onClick={onRemove} title="Remove">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
      </button>
    </span>
  );
}


function BouncingArrow() {
  return (
    <div className="bouncing-arrow">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="12" y1="5" x2="12" y2="19"></line>
        <polyline points="19 12 12 19 5 12"></polyline>
      </svg>
    </div>
  );
}

function FadeInSection({ children, id, className }: { children: React.ReactNode, id: string, className?: string }) {
  const [isVisible, setVisible] = useState(false);
  const domRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.unobserve(entry.target);
        }
      });
    });
    if (domRef.current) observer.observe(domRef.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      id={id}
      className={`${className || ''} ${isVisible ? 'hero-blur-in' : 'opacity-0'}`}
      ref={domRef}
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}
    >
      {children}
    </div>
  );
}

export default function App() {
  const [view, setView] = useState('chat');
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'light');

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark-theme');
      document.body.classList.add('dark-theme');
    } else {
      document.documentElement.classList.remove('dark-theme');
      document.body.classList.remove('dark-theme');
    }
    localStorage.setItem('theme', theme);
  }, [theme]);

  const toggleTheme = () => setTheme(prev => prev === 'light' ? 'dark' : 'light');

  useEffect(() => {
    const handleHash = () => setView(window.location.hash === '#/chat' ? 'chat' : 'landing');
    window.addEventListener('hashchange', handleHash);
    handleHash();
    return () => window.removeEventListener('hashchange', handleHash);
  }, []);

  const navigateToChat = () => { window.location.hash = '#/chat'; };
  const scrollToSection = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });

  if (view === 'chat') {
    return <ChatView onBack={() => { window.location.hash = '#/'; }} theme={theme} toggleTheme={toggleTheme} />;
  }

  return (
    <div>
      <nav className="ed-nav">
        <span className="ed-nav-brand">HYSA Code</span>
        <ul className="ed-nav-links" style={{ display: 'flex', alignItems: 'center', gap: '1.25rem', flexWrap: 'nowrap', fontSize: '0.9rem', margin: 0, padding: 0, listStyle: 'none' }}>
          <li><button onClick={() => scrollToSection('workflow')}>How it works</button></li>
          <li><button onClick={() => scrollToSection('features')}>Features</button></li>
          <li><button onClick={() => scrollToSection('cli')}>CLI</button></li>
          <li><button onClick={() => scrollToSection('install')}>Install</button></li>
          <li><a href="https://github.com/klbmou/hysa-code" target="_blank" rel="noopener noreferrer">GitHub</a></li>
        </ul>
        <button style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', display: 'flex', alignItems: 'center', marginRight: '1rem' }} onClick={toggleTheme} title="Toggle theme">
          {theme === 'light'
            ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></svg>
            : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="5" /><line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" /></svg>
          }
        </button>
        <button className="ed-nav-cta" onClick={navigateToChat}>Launch Chat</button>
      </nav>
      <div className="snap-container">
        <div id="hero" className="section ed-section snap-section" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
          <p className="ed-eyebrow hero-blur-in">HYSA Code v1.0.0</p>
          <h1 className="ed-heading hero-blur-in-delay-1">An AI coding<br />assistant that<br />edits your files.</h1>
          <p className="ed-body hero-blur-in-delay-2" style={{ marginTop: '1rem' }}>Chat with your codebase from the terminal or browser. HYSA reads files, proposes changes, and writes edits -- all with your approval.</p>
          <div className="ed-separator hero-blur-in-delay-2" />
          <div className="ed-cta-row hero-blur-in-delay-3">
            <button className="ed-cta" onClick={navigateToChat}>Launch Chat</button>
            <a className="ed-cta-ghost" href="https://github.com/klbmou/hysa-code" target="_blank" rel="noopener noreferrer">View on GitHub &rarr;</a>
          </div>
        </div>
        <BouncingArrow />
        <FadeInSection id="workflow" className="section ed-section snap-section">
          <p className="ed-eyebrow">Workflow</p>
          <h2 className="ed-heading ed-heading-wide">A workflow built for<br />real project work.</h2>
          <div className="ed-workflow">
            {WORKFLOW.map(step => (
              <div key={step.num} className="ed-workflow-step">
                <span className="ed-workflow-num">{step.num}</span>
                <div><h3 className="ed-workflow-title">{step.title}</h3><p className="ed-workflow-desc">{step.desc}</p></div>
              </div>
            ))}
          </div>
        </FadeInSection>
        <BouncingArrow />
        <FadeInSection id="features" className="section ed-section snap-section">
          <p className="ed-eyebrow">Features</p>
          <h2 className="ed-heading ed-heading-wide">Everything you need<br />for AI-assisted<br />development.</h2>
          <div className="ed-feature-grid">
            {FEATURES.map((f, i) => (
              <div key={i} className="ed-feature-item">
                <p className="ed-feature-title">{f.title}</p>
                <p className="ed-feature-desc">{f.desc}</p>
              </div>
            ))}
          </div>
        </FadeInSection>
        <BouncingArrow />
        <FadeInSection id="cli" className="section ed-section snap-section">
          <p className="ed-eyebrow">CLI</p>
          <h2 className="ed-heading ed-heading-wide">Terminal-first<br />when you need it.</h2>
          <div className="ed-command-list">
            {COMMANDS.map(c => (
              <div key={c.cmd} className="ed-command-item">
                <code className="ed-command-code">{c.cmd}</code>
                <span className="ed-command-desc">{c.desc}</span>
              </div>
            ))}
          </div>
        </FadeInSection>
        <BouncingArrow />
        <FadeInSection id="install" className="section ed-section snap-section">
          <p className="ed-eyebrow">Install</p>
          <h2 className="ed-heading ed-heading-wide">Get started in<br />one command.</h2>
          <InstallBlock />
        </FadeInSection>
      </div>
      <footer className="ed-footer" style={{ borderTop: '1px solid #E0E0E0' }}>
        <p>HYSA Code -- open-source AI coding assistant &middot; MIT licensed</p>
      </footer>
    </div>
  );
}

function ChatView({ onBack, theme, toggleTheme }) {
  const [messages, setRawMessages] = useState([makeInitMessage(true)]);
  const setMessages = useCallback((updater: any) => {
    setRawMessages((prev: any) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      return next.filter((msg: any) => {
        if (!msg || typeof msg.content !== 'string') return true;
        const c = msg.content.trim();
        if (c === '< >' || c === '<>' || c === '&lt; &gt;' || c === '&lt;&gt;') return false;
        return true;
      });
    });
  }, []);
  const [input, setInput] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState([]);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [model, setModel] = useState(() => localStorage.getItem('aiModel') || 'Dolphin 3');
  const [ollamaUrl, setOllamaUrl] = useState(() => localStorage.getItem('ollamaUrl') || 'http://localhost:11434');
  const [apiKey, setApiKey] = useState(() => localStorage.getItem('apiKey') || '');
  const [history, setHistory] = useState(() => {
    try {
      const saved = localStorage.getItem('chatSessions');
      if (saved) return JSON.parse(saved);
    } catch {}
    return [
      { id: '1', title: 'Refactor LandingPage.tsx', messages: [makeInitMessage()] },
      { id: '2', title: 'Debug memory leak', messages: [makeInitMessage()] },
    ];
  });
  const [isListening, setIsListening] = useState(false);
  const recognitionRef = useRef(null);
  const fileInputRef = useRef(null);
  const endRef = useRef(null);

  useEffect(() => { localStorage.setItem('aiModel', model); }, [model]);
  useEffect(() => { localStorage.setItem('ollamaUrl', ollamaUrl); }, [ollamaUrl]);
  useEffect(() => { localStorage.setItem('apiKey', apiKey); }, [apiKey]);
  useEffect(() => {
    try { localStorage.setItem('chatSessions', JSON.stringify(history)); } catch {}
  }, [history]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, isTyping]);

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    const processed = await Promise.all(files.map(async f => {
      if (f.type.startsWith('image/')) {
        return new Promise<AttachedFile>((resolve) => {
          const reader = new FileReader();
          reader.onload = (ev) => resolve({ name: f.name, size: f.size, type: f.type, dataUrl: ev.target?.result as string });
          reader.readAsDataURL(f);
        });
      }
      return { name: f.name, size: f.size, type: f.type };
    }));
    setAttachedFiles(prev => [...prev, ...processed]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const removeFile = useCallback((idx) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== idx));
  }, []);

  const [voiceError, setVoiceError] = useState('');

  const handleVoiceToggle = useCallback(async () => {
    try { await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { setVoiceError('Microphone permission denied.'); setTimeout(() => setVoiceError(''), 3000); return; }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      setVoiceError('Voice input requires Chrome or Edge.');
      setTimeout(() => setVoiceError(''), 3000);
      return;
    }
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }
    const recognition = new SR();
    recognitionRef.current = recognition;
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false;
    const base = input;
    recognition.onresult = (e: any) => {
      const transcript = Array.from(e.results as SpeechRecognitionResultList)
        .map((r: SpeechRecognitionResult) => r[0].transcript)
        .join('');
      setInput(base + transcript);
    };
    recognition.onend = () => setIsListening(false);
    recognition.onerror = (e: any) => {
      setIsListening(false);
      if (e.error === 'not-allowed' || e.error === 'permission-denied') {
        setVoiceError('Microphone access denied.');
      } else if (e.error !== 'no-speech') {
        setVoiceError('Voice recognition error. Try again.');
      }
      setTimeout(() => setVoiceError(''), 3000);
    };
    try {
      recognition.start();
      setIsListening(true);
    } catch (err: any) {
      setIsListening(false);
      if (err.name === 'NotAllowedError') {
        setVoiceError('Microphone permission denied.');
      } else {
        setVoiceError('Could not start voice input.');
      }
      setTimeout(() => setVoiceError(''), 3000);
    }
  }, [isListening, input]);

  const handleQuickAction = useCallback((action) => {
    const map = {
      'Fix Errors': 'Fix all current errors in the project.',
      'Generate Commit': 'Generate a descriptive commit message for my staged changes.',
      'Explain Code': 'Explain how this codebase works at a high level.',
      'Run Tests': 'Run the test suite and summarize the results.',
    };
    setInput(map[action] || action);
  }, []);

  const startNewChat = useCallback(() => {
    const title = messages.find(m => m.role === 'user')?.content?.slice(0, 45) || 'Untitled session';
    if (messages.length > 1) {
      setHistory(prev => [{ id: String(Date.now()), title, messages }, ...prev].slice(0, 30));
    }
    setMessages([makeInitMessage(true)]);
    setAttachedFiles([]);
    setInput('');
  }, [messages]);

  const restoreSession = useCallback((session) => {
    setMessages(session.messages.length ? session.messages : [makeInitMessage()]);
  }, []);

  const deleteHistoryItem = useCallback((id, e) => {
    e.stopPropagation();
    setHistory(prev => prev.filter(h => h.id !== id));
  }, []);

  const handleSend = async (e) => {
    e.preventDefault();
    if (!input.trim() && attachedFiles.length === 0) return;
    const userMsg = { id: `u-${Date.now()}`, role: 'user', content: input, attachments: attachedFiles.length > 0 ? [...attachedFiles] : undefined };
    const updated = [...messages, userMsg];
    setMessages(updated);
    setInput('');
    setAttachedFiles([]);
    setIsTyping(true);
    const assistantId = `a-${Date.now()}`;
    setMessages(prev => [...prev, { id: assistantId, role: 'assistant', content: '' }]);
    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: updated.map(m => ({ role: m.role, content: m.content })) }),
      });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let accumulated = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n');
        buffer = parts.pop() || '';
        for (const part of parts) {
          if (!part.startsWith('data: ')) continue;
          try {
            const data = JSON.parse(part.slice(6));
            if (data.type === 'token') {
              if (accumulated.trim() === '< >' || accumulated.trim() === '<>') continue;
              accumulated += data.text;
              setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: accumulated } : m));
            }
            if (data.type === 'done') {
              const finalContent = data.fullText || accumulated;
              if (finalContent.trim() === '< >' || finalContent.trim() === '<>') { setMessages(prev => prev.filter(m => m.id !== assistantId)); continue; }
              setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: data.fullText || accumulated } : m));
            }
          } catch {}
        }
      }
    } catch (err: any) {
      setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: 'Error connecting to AI service. ' + err.message } : m));
    } finally {
      setIsTyping(false);
    }
  };

  return (
    <div className="chat-layout">
      <input ref={fileInputRef} type="file" multiple accept="*/*" style={{ display: 'none' }} onChange={handleFileChange} />

      <div className={`chat-sidebar${isSidebarOpen ? '' : ' closed'}`}>
        <div className="sidebar-header">
          <button className="sidebar-new-btn" onClick={startNewChat}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
            New Chat
          </button>
          
        </div>
        <div className="sidebar-content">
          <div style={{ fontSize: '0.7rem', fontWeight: 700, color: '#94a3b8', letterSpacing: '0.1em', textTransform: 'uppercase', margin: '8px 4px 4px' }}>Recent Sessions</div>
          {history.map(item => (
            <div key={item.id} className="history-item" onClick={() => restoreSession(item)}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{item.title}</span>
              <button className="history-item-del" onClick={e => deleteHistoryItem(item.id, e)} title="Delete session">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
              </button>
            </div>
          ))}
          {history.length === 0 && <div style={{ color: '#94a3b8', fontSize: '0.8rem', padding: '8px 4px' }}>No previous sessions.</div>}
        </div>
      </div>

      <div className="chat-main chat-root">
        <button 
       onClick={() => setIsSidebarOpen(!isSidebarOpen)}
       style={{
         position: 'absolute',
         left: isSidebarOpen ? '260px' : '10px',
         top: '50%',
         transform: 'translateY(-50%)',
         zIndex: 50,
         width: '28px',
         height: '28px',
         borderRadius: '50%',
         border: '1px solid var(--border-color, rgba(255,255,255,0.15))',
         background: 'var(--bg-color, rgba(30, 41, 59, 0.8))',
         color: 'var(--text-color, #f8fafc)',
         display: 'flex',
         alignItems: 'center',
         justifyContent: 'center',
         cursor: 'pointer',
         boxShadow: '0 2px 6px rgba(0,0,0,0.3)',
         transition: 'all 0.2s ease'
       }}
       title={isSidebarOpen ? "Close Sidebar" : "Open Sidebar"}
     >
       {isSidebarOpen ? (
         <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="15 18 9 12 15 6" /></svg>
       ) : (
         <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="9 18 15 12 9 6" /></svg>
       )}
     </button>
        <header className="chat-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            
            <span className="chat-header-brand">HYSA Code</span>
          </div>
          <div className="chat-header-actions">
            <CustomDropdown options={['Dolphin 3', 'DeepSeek', 'Qwen', 'GPT-4o']} value={model} onChange={setModel} />
            <button onClick={() => setIsSettingsOpen(true)} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', display: 'flex', alignItems: 'center' }} title="Settings">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
            </button>
            <button onClick={toggleTheme} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', display: 'flex', alignItems: 'center' }} title="Toggle theme">
              {theme === 'light'
                ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></svg>
                : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="5" /><line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" /></svg>
              }
            </button>
            <span className="chat-status"><span className="chat-status-dot" />Connected</span>
            <button className="chat-back-btn" onClick={onBack}>&larr; Back</button>
          </div>
        </header>

        <div className="chat-messages">
          {messages.filter(msg => msg && (msg.content === '' || (typeof msg.content === 'string' && msg.content.trim() !== '< >' && msg.content.trim() !== '<>' && msg.content.trim() !== '&lt; &gt;' && msg.content.trim() !== '&lt;&gt;'))).map(msg => {
            if (msg.typewriter && msg.role === 'assistant') {
              return (
                <div key={msg.id} className="msg-row assistant chat-message-fade-in">
                  <div className="assistant-inner">
                    <div className="assistant-block">
                      <div className="assistant-bubble">
                        <div className="assistant-content">
                          <TypewriterText text={msg.content} />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            }
            return (
              <div key={msg.id} className="chat-message-fade-in">
                <MessageBubble
                  kind={msg.role === 'assistant' ? 'assistant' : 'user'}
                  content={msg.content}
                  streaming={isTyping && msg.role === 'assistant' && msg.content === ''}
                />
                {msg.attachments && msg.attachments.length > 0 && (
                  <div style={{ paddingLeft: '1rem', display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                    {msg.attachments.map((f, i) => {
                      if (f.type.startsWith('image/') && f.dataUrl) {
                        return <img key={i} src={f.dataUrl} alt={f.name} style={{ maxWidth: '200px', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.1)' }} />;
                      }
                      return (
                        <span key={i} className="file-chip" style={{ cursor: 'default' }}>
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /></svg>
                          {f.name}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          <div ref={endRef} />
        </div>

        <div className="chat-input-area">
          <div className="chat-quick-actions" style={{ maxWidth: '55rem', margin: '0 auto 10px auto', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {['Fix Errors', 'Generate Commit', 'Explain Code', 'Run Tests'].map(action => (
              <button key={action} onClick={() => handleQuickAction(action)} className="chat-quick-btn">{action}</button>
            ))}
          </div>
          <form className="chat-input-form" onSubmit={handleSend} style={{ flexDirection: 'column', gap: 0, padding: '0.4rem' }}>
            {attachedFiles.length > 0 && (
              <div className="file-chips-container" style={{ padding: '4px 8px 8px', margin: 0 }}>
                {attachedFiles.map((f, i) => <FileChip key={i} file={f} onRemove={() => removeFile(i)} />)}
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', width: '100%', padding: '0 0.4rem' }}>
              <button type="button" className="chat-icon-btn" title="Attach file" onClick={() => fileInputRef.current?.click()}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>
              </button>
              <input className="chat-input" type="text" value={input} onChange={e => setInput(e.target.value)} placeholder={isListening ? 'Listening…' : 'Ask HYSA to help with your code…'} />
              <div className="chat-input-actions">
                <button type="button" className={`chat-icon-btn${isListening ? ' listening' : ''}`} title={isListening ? 'Stop listening' : 'Voice input'} onClick={handleVoiceToggle}>
                  {isListening
                    ? <span className="voice-wave"><span /><span /><span /><span /><span /></span>
                    : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" y1="19" x2="12" y2="22" /></svg>
                  }
                </button>
                <button className="chat-send-btn" type="submit" disabled={isTyping}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
                </button>
              </div>
            </div>
            
          </form>
        </div>
      </div>

      {isSettingsOpen && (
        <div className="modal-overlay" onClick={() => setIsSettingsOpen(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <span className="modal-title">Settings</span>
              <button className="modal-close" onClick={() => setIsSettingsOpen(false)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
              </button>
            </div>
            <div className="modal-body">
              <div className="settings-field">
                <label>Active Model</label>
                <CustomDropdown options={['Dolphin 3', 'DeepSeek', 'Qwen', 'GPT-4o']} value={model} onChange={setModel} />
              </div>
              <div className="settings-field">
                <label>API Key</label>
                <input type="password" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder="sk-..." />
              </div>
              <div className="settings-field">
                <label>Local Ollama URL</label>
                <input type="text" value={ollamaUrl} onChange={e => setOllamaUrl(e.target.value)} placeholder="http://localhost:11434" />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}