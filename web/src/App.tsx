import React, { useState, useEffect, useRef, useCallback } from 'react';
import MessageBubble from './components/MessageBubble.js';

const COMMANDS = [
  { cmd: 'hysa chat', desc: 'Start an interactive terminal coding session' },
  { cmd: 'hysa web', desc: 'Launch the local web UI in your browser' },
  { cmd: 'hysa config', desc: 'Configure default models, keys, and settings' },
  { cmd: 'hysa providers', desc: 'Check and manage available AI providers' },
  { cmd: 'hysa doctor', desc: 'Run environment health and connection checks' },
  { cmd: 'hysa models <provider>', desc: 'List supported models for any provider' },
];

const FEATURES = [
  { title: 'Streaming Web Chat', desc: 'Fast, responsive interface with rich markdown formatting, syntax highlighting, and live streaming tokens.' },
  { title: 'Multi-Provider Flexibility', desc: 'Bring your own API keys for Gemini, OpenRouter, DeepSeek, OpenAI, Groq, or run fully offline with local Ollama.' },
  { title: 'Context-Aware Assistance', desc: 'Inspects your codebase structure and files to provide deep, accurate project-level insights.' },
  { title: 'Native Terminal CLI', desc: 'Prefer pure terminal? Run hysa directly in your console with rich interactive menus and fast shortcuts.' },
  { title: 'Bilingual Arabic & English', desc: 'First-class bilingual support with true bidirectional (RTL) layout and smart language detection.' },
  { title: 'Safe Tool Execution', desc: 'Review color-coded diffs and confirm file edits or commands before anything touches your system.' },
];

const WORKFLOW = [
  { num: '01', title: 'Connect to your project', desc: 'HYSA indexes your workspace structure so every answer is grounded in your actual code.' },
  { num: '02', title: 'Review proposed diffs', desc: 'Inspect precise line-by-line additions and deletions before making any modifications.' },
  { num: '03', title: 'Approve with confidence', desc: 'You stay in full control. Accept changes to write them, or reject them with a single click.' },
  { num: '04', title: 'Execute tools safely', desc: 'Run tests, linters, and builds. Sensitive operations always require your explicit confirmation.' },
];

const GREETING = 'HYSA Code ready. How can I help you with your codebase today?';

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
    'git clone https://github.com/klbmou/hysa-code.git',
    'cd hysa-code && npm install && npm run build',
  ];
  const directExeUrl = 'https://github.com/klbmou/hysa-code/releases/download/v2.0.0/HYSA%20Code%20Setup%202.0.0.exe';
  return (
    <div className="ed-install-block" style={{ borderRadius: '24px', overflow: 'hidden', border: '1px solid rgba(255, 255, 255, 0.1)', maxWidth: '640px', width: '100%', margin: '0 auto', textAlign: 'center' }}>
      <div className="ed-install-tabs" style={{ display: 'flex', justifyContent: 'center' }}>
        <button className={`ed-install-tab${tab === 'npm' ? ' active' : ''}`} onClick={() => setTab('npm')}>Quick install (npm)</button>
        <button className={`ed-install-tab${tab === 'dev' ? ' active' : ''}`} onClick={() => setTab('dev')}>From source (git)</button>
      </div>
      {tab === 'npm' ? (
        <div className="ed-install-command" style={{ justifyContent: 'center' }}>
          <span className="ed-install-prompt">$</span>
          <span className="ed-install-text">{npmCmd}</span>
          <CopyButton text={npmCmd} />
        </div>
      ) : (
        <div>
          {devCmds.map((cmd, i) => (
            <div key={i} className="ed-install-command" style={{ borderTop: i > 0 ? 'none' : undefined, justifyContent: 'center' }}>
              <span className="ed-install-prompt">$</span>
              <span className="ed-install-text">{cmd}</span>
            </div>
          ))}
          <div style={{ padding: '8px 0', display: 'flex', justifyContent: 'center' }}>
            <CopyButton text={devCmds.join(' && ')} />
          </div>
        </div>
      )}
      <div className="ed-install-footer" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '16px 20px', borderTop: '1px solid rgba(255, 255, 255, 0.08)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'center', fontSize: '0.85rem' }}>
          <span className="ed-install-badge">Node.js 18+</span>
          <span>Requires npm and Node.js 18 or later</span>
        </div>
        <a
          href={directExeUrl}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            padding: '8px 16px',
            borderRadius: '9999px',
            background: 'rgba(99, 102, 241, 0.1)',
            color: '#818cf8',
            textDecoration: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            marginTop: '10px',
            transition: 'all 0.3s ease',
            fontSize: '0.85rem',
            fontWeight: 500,
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          Download Windows .exe (Direct)
        </a>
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




function ScrollScrubSection({ children, id, className }: { children: React.ReactNode, id: string, className?: string }) {
  const domRef = useRef<HTMLDivElement>(null);
  
  useEffect(() => {
    const handleScroll = () => {
      if (!domRef.current) return;
      const rect = domRef.current.getBoundingClientRect();
      const windowHeight = window.innerHeight;
      
      // Calculate progress: 0 when entering bottom, 0.5 at center, 1 when leaving top
      let progress = (windowHeight - rect.top) / (windowHeight + rect.height);
      progress = Math.max(0, Math.min(1, progress));
      
      // Map progress to an animation state (0 to 1 to 0)
      // 0.2 to 0.8 is the "fully visible" zone
      let visualState = 0;
      if (progress > 0.15 && progress < 0.85) {
        visualState = 1;
      } else if (progress <= 0.15) {
        visualState = progress / 0.15; // fade in from bottom
      } else if (progress >= 0.85) {
        visualState = 1 - ((progress - 0.85) / 0.15); // fade out to top
      }
      
      domRef.current.style.setProperty('--scrub', visualState.toString());
    };
    
    window.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll(); // init
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  return (
    <div
      id={id}
      className={`${className || ''} scroll-scrub-section`}
      ref={domRef}
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', padding: '100px 20px' }}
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
        <ul className="ed-nav-links">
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
          <p className="ed-eyebrow hero-blur-in">HYSA CODE &middot; OPEN-SOURCE AI PAIR PROGRAMMER</p>
          <h1 className="ed-heading hero-blur-in-delay-1">Your AI pair programmer,<br />built for real codebases.</h1>
          <p className="ed-body hero-blur-in-delay-2" style={{ marginTop: '1rem', maxWidth: '42rem' }}>Understand entire repositories, review precise code diffs, run terminal commands safely, and ship faster with high-performance local &amp; cloud AI.</p>
          <div className="ed-separator hero-blur-in-delay-2" />
          <div className="ed-cta-row hero-blur-in-delay-3" style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center' }}>
            <button className="ed-cta" onClick={navigateToChat}>Launch Chat</button>
            <a className="ed-cta-download" href="https://github.com/klbmou/hysa-code/releases/download/v2.0.0/HYSA%20Code%20Setup%202.0.0.exe" target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '10px 22px', borderRadius: '100px', background: '#4f46e5', color: '#ffffff', textDecoration: 'none', fontWeight: 600, fontSize: '0.88rem', boxShadow: '0 4px 14px rgba(79, 70, 229, 0.35)', transition: 'all 0.2s ease' }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              Download for Windows (.exe)
            </a>
            <a className="ed-cta-ghost" href="https://github.com/klbmou/hysa-code" target="_blank" rel="noopener noreferrer">View on GitHub &rarr;</a>
          </div>
        </div>
        
        <ScrollScrubSection id="workflow" className="section ed-section snap-section">
          <p className="ed-eyebrow">HOW IT WORKS</p>
          <h2 className="ed-heading ed-heading-wide">Designed for real<br />developer workflows.</h2>
          <div className="ed-workflow">
            {WORKFLOW.map(step => (
              <div key={step.num} className="ed-workflow-step">
                <span className="ed-workflow-num">{step.num}</span>
                <div><h3 className="ed-workflow-title">{step.title}</h3><p className="ed-workflow-desc">{step.desc}</p></div>
              </div>
            ))}
          </div>
        </ScrollScrubSection>
        
        <ScrollScrubSection id="features" className="section ed-section snap-section">
          <p className="ed-eyebrow">CAPABILITIES</p>
          <h2 className="ed-heading ed-heading-wide">Everything you need<br />to build and debug<br />at speed.</h2>
          <div className="ed-feature-grid">
            {FEATURES.map((f, i) => (
              <div key={i} className="ed-feature-item">
                <p className="ed-feature-title">{f.title}</p>
                <p className="ed-feature-desc">{f.desc}</p>
              </div>
            ))}
          </div>
        </ScrollScrubSection>
        
        <ScrollScrubSection id="cli" className="section ed-section snap-section">
          <p className="ed-eyebrow">TERMINAL FIRST</p>
          <h2 className="ed-heading ed-heading-wide">Fast CLI commands<br />right in your console.</h2>
          <div className="ed-command-list">
            {COMMANDS.map(c => (
              <div key={c.cmd} className="ed-command-item">
                <code className="ed-command-code">{c.cmd}</code>
                <span className="ed-command-desc">{c.desc}</span>
              </div>
            ))}
          </div>
        </ScrollScrubSection>
        
        <ScrollScrubSection id="install" className="section ed-section snap-section">
          <p className="ed-eyebrow">GET STARTED</p>
          <h2 className="ed-heading ed-heading-wide">Install in seconds.</h2>
          <InstallBlock />
        </ScrollScrubSection>
      </div>
      <footer className="ed-footer" style={{ borderTop: '1px solid #E0E0E0' }}>
        <p>HYSA Code &mdash; open-source AI pair programmer &middot; MIT licensed</p>
      </footer>
    </div>
  );
}

function ChatView({ onBack, theme, toggleTheme }) {
  const [messages, setMessages] = useState([makeInitMessage(true)]);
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
        body: JSON.stringify({
          messages: updated.map(m => ({ role: m.role, content: m.content })),
          model: model,
          apiKey: apiKey || undefined,
        }),
      });

      if (!res.ok) {
        let serverError = `Server returned HTTP ${res.status} (${res.statusText})`;
        try {
          const errData = await res.json();
          if (errData.error) serverError = errData.error;
        } catch {
          const errText = await res.text().catch(() => '');
          if (errText) serverError += `: ${errText.slice(0, 150)}`;
        }
        throw new Error(serverError);
      }

      const reader = res.body?.getReader();
      if (!reader) {
        throw new Error('Response stream is not readable.');
      }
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
              accumulated += data.text;
              setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: accumulated } : m));
            }
            if (data.type === 'done') {
              setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: data.fullText || accumulated } : m));
            }
            if (data.error) {
              setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: `Error from AI provider: ${data.error}` } : m));
            }
          } catch {}
        }
      }
    } catch (err: any) {
      const errorMsg = err?.message || 'Network request failed';
      setMessages(prev => prev.map(m => m.id === assistantId ? {
        ...m,
        content: `**Unable to connect to AI service**\n\n*Details:* ${errorMsg}\n\n**Troubleshooting steps:**\n1. Ensure the HYSA backend server is running (\`hysa web\` or \`npm run start\`).\n2. If using Ollama, ensure it is active at \`${ollamaUrl}\` with model \`${model}\` pulled.\n3. If using cloud providers, verify your API Key in **Settings** (top right gear icon).`
      } : m));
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
          <button className="sidebar-close-btn" onClick={() => setIsSidebarOpen(false)} title="Close sidebar">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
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
        <header className="chat-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            {!isSidebarOpen && (
              <button className="sidebar-close-btn" onClick={() => setIsSidebarOpen(true)} title="Open sidebar">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
              </button>
            )}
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

        <div className="chat-messages" style={{ width: '100%' }}>
          {messages.map(msg => {
            if (msg.typewriter && msg.role === 'assistant') {
              return (
                <div key={msg.id} className="msg-row assistant chat-message-fade-in" style={{ display: 'flex', justifyContent: 'flex-start', width: '100%', marginBottom: '1.5rem' }}>
                  <div className="assistant-inner" style={{ display: 'flex', gap: '0.75rem', maxWidth: '78%' }}>
                    <div className="assistant-block" style={{ minWidth: 0 }}>
                      <div className="assistant-bubble" style={{ display: 'inline-block', maxWidth: '75%', background: 'rgba(30, 41, 59, 0.85)', backdropFilter: 'blur(16px)', border: '1px solid rgba(255, 255, 255, 0.1)', color: '#e2e8f0', padding: '12px 20px', borderRadius: '20px 20px 20px 4px' }}>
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
              <div key={msg.id} className="chat-message-fade-in" style={{ width: '100%' }}>
                <MessageBubble
                  kind={msg.role === 'assistant' ? 'assistant' : 'user'}
                  content={msg.content}
                  streaming={isTyping && msg.role === 'assistant' && msg.content === ''}
                />
                {msg.attachments && msg.attachments.length > 0 && (
                  <div style={{ paddingLeft: '1rem', display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px', justifyContent: msg.role === 'user' ? 'flex-end' : 'flex-start' }}>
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