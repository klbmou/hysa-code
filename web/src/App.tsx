import React, { useState, useEffect, useRef, useCallback } from 'react';
import MessageBubble from './components/MessageBubble.js';
import SettingsPanel from './components/SettingsPanel.js';

// --- Types & Interfaces ---

export interface AttachedFile {
  name: string;
  size: number;
  type: string;
  dataUrl?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  typewriter?: boolean;
  attachments?: AttachedFile[];
}

export interface ChatSession {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
}

// --- Landing Page Static Data ---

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

const GREETING = 'HYSA Code initialized. How can I help you with your codebase today?';

function makeInitMessage(typewriter?: boolean): ChatMessage {
  return { id: 'init', role: 'assistant', content: GREETING, typewriter: !!typewriter };
}

// Smart titling for chat sessions
function generateSessionTitle(prompt: string): string {
  if (!prompt || !prompt.trim()) return 'New Conversation';
  let clean = prompt.trim();
  clean = clean.replace(/^(hey|hello|hi|please|can you|could you|help me|how to|how do i|what is|explain|write|create|generate)\s+/i, '');
  clean = clean.replace(/[^\w\s\u0600-\u06FF-].*$/, '');
  clean = clean.trim();
  if (!clean) clean = prompt.trim();
  clean = clean.charAt(0).toUpperCase() + clean.slice(1);
  if (clean.length > 32) {
    return clean.slice(0, 30).trim() + '…';
  }
  return clean;
}

// --- Image Studio Templates ---

interface ImageTemplate {
  id: string;
  title: string;
  category: string;
  prompt: string;
  gradient: string;
  accent: string;
  svgIcon: React.ReactNode;
}

const IMAGE_TEMPLATES: ImageTemplate[] = [
  {
    id: 'cyberpunk-city',
    title: 'Isometric Cyberpunk City',
    category: '3D Concept',
    gradient: 'from-[#1a103c] via-[#241242] to-[#0f172a]',
    accent: '#38bdf8',
    prompt: 'Futuristic isometric cyberpunk metropolis illuminated by neon violet and cyan lights, hyper-detailed architectural cutaway, reflective rain-slicked asphalt, octane render 8k',
    svgIcon: (
      <svg className="w-full h-full" viewBox="0 0 200 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect width="200" height="120" rx="8" fill="#141124" />
        <path d="M100 20L170 55L100 90L30 55L100 20Z" fill="#1f1a3a" stroke="#818cf8" strokeWidth="1.5" />
        <path d="M30 55L100 90V110L30 75V55Z" fill="#131026" stroke="#4f46e5" strokeWidth="1.5" />
        <path d="M170 55L100 90V110L170 75V55Z" fill="#1c1638" stroke="#6366f1" strokeWidth="1.5" />
        <rect x="85" y="40" width="30" height="35" fill="#38bdf8" fillOpacity="0.8" />
        <circle cx="100" cy="50" r="12" fill="#ec4899" fillOpacity="0.7" />
        <line x1="30" y1="55" x2="100" y2="90" stroke="#06b6d4" strokeWidth="1" strokeDasharray="3 3" />
      </svg>
    ),
  },
  {
    id: 'neural-core',
    title: 'Quantum Neural Core',
    category: 'Abstract Tech',
    gradient: 'from-[#092227] via-[#0b2e36] to-[#08151c]',
    accent: '#34d399',
    prompt: 'Glowing 3D neural network core with floating holographic optical cubes, iridescent prisms, deep obsidian vacuum, cinematic studio lighting, volumetric glow',
    svgIcon: (
      <svg className="w-full h-full" viewBox="0 0 200 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect width="200" height="120" rx="8" fill="#0b171c" />
        <circle cx="100" cy="60" r="32" stroke="#10b981" strokeWidth="1.5" strokeDasharray="4 2" />
        <circle cx="100" cy="60" r="18" fill="#059669" fillOpacity="0.4" stroke="#34d399" strokeWidth="2" />
        <line x1="60" y1="60" x2="140" y2="60" stroke="#6ee7b7" strokeWidth="1" />
        <line x1="100" y1="20" x2="100" y2="100" stroke="#6ee7b7" strokeWidth="1" />
        <circle cx="60" cy="60" r="4" fill="#a7f3d0" />
        <circle cx="140" cy="60" r="4" fill="#a7f3d0" />
        <circle cx="100" cy="20" r="4" fill="#a7f3d0" />
        <circle cx="100" cy="100" r="4" fill="#a7f3d0" />
      </svg>
    ),
  },
  {
    id: 'nordic-villa',
    title: 'Nordic Brutalist Villa',
    category: 'Architecture',
    gradient: 'from-[#291b15] via-[#241b17] to-[#121214]',
    accent: '#fbbf24',
    prompt: 'Modern minimalist brutalist residence integrated into a snowy Norwegian pine forest, warm floor-to-ceiling glass interior illumination, dusk architectural photography',
    svgIcon: (
      <svg className="w-full h-full" viewBox="0 0 200 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect width="200" height="120" rx="8" fill="#181514" />
        <path d="M40 90L75 40L140 40L160 90H40Z" fill="#2d2623" stroke="#78716c" strokeWidth="1.5" />
        <rect x="75" y="55" width="55" height="35" fill="#f59e0b" fillOpacity="0.75" rx="2" />
        <line x1="102" y1="55" x2="102" y2="90" stroke="#292524" strokeWidth="1.5" />
        <path d="M20 90L200 90" stroke="#d6d3d1" strokeWidth="2" />
        <path d="M165 30L175 60H155L165 30Z" fill="#44403c" />
      </svg>
    ),
  },
  {
    id: 'synthwave-road',
    title: 'Synthwave Cyber Highway',
    category: 'Retro Futurism',
    gradient: 'from-[#3b0d2d] via-[#2c0b25] to-[#110a17]',
    accent: '#f43f5e',
    prompt: 'Retro 80s synthwave horizon with wireframe grid sunset, glowing chrome sports car on a cosmic neon highway, purple and amber palette 4k',
    svgIcon: (
      <svg className="w-full h-full" viewBox="0 0 200 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect width="200" height="120" rx="8" fill="#190d1f" />
        <circle cx="100" cy="65" r="26" fill="#f43f5e" fillOpacity="0.8" />
        <path d="M20 110L80 75H120L180 110" stroke="#d946ef" strokeWidth="1.5" />
        <line x1="100" y1="75" x2="100" y2="110" stroke="#f43f5e" strokeWidth="1" strokeDasharray="3 3" />
        <line x1="30" y1="95" x2="170" y2="95" stroke="#a855f7" strokeWidth="1" />
        <line x1="50" y1="85" x2="150" y2="85" stroke="#a855f7" strokeWidth="1" />
      </svg>
    ),
  },
  {
    id: 'macro-droplets',
    title: 'Iridescent Prism Droplets',
    category: 'Macro Lens',
    gradient: 'from-[#0f1f38] via-[#122842] to-[#0a101f]',
    accent: '#60a5fa',
    prompt: 'Extreme macro photograph of water droplets resting on iridescent obsidian feathers, kaleidoscopic spectral reflections, ultra sharp focus',
    svgIcon: (
      <svg className="w-full h-full" viewBox="0 0 200 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect width="200" height="120" rx="8" fill="#0e1726" />
        <circle cx="85" cy="55" r="22" fill="#3b82f6" fillOpacity="0.3" stroke="#60a5fa" strokeWidth="1.5" />
        <circle cx="125" cy="70" r="14" fill="#06b6d4" fillOpacity="0.4" stroke="#38bdf8" strokeWidth="1.5" />
        <circle cx="135" cy="40" r="8" fill="#818cf8" fillOpacity="0.5" stroke="#a5b4fc" strokeWidth="1" />
        <path d="M78 48Q85 40 92 48" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" />
        <path d="M120 66Q125 61 129 66" stroke="#ffffff" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    id: 'biomech-sentinel',
    title: 'Biomechanical Sentinel',
    category: 'Sci-Fi Character',
    gradient: 'from-[#231a16] via-[#1e1919] to-[#121214]',
    accent: '#f97316',
    prompt: 'Sculpted porcelain and brass biomechanical android meditating inside an ancient overgrown solarium, soft volumetric god rays, hyper-detailed digital art',
    svgIcon: (
      <svg className="w-full h-full" viewBox="0 0 200 120" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect width="200" height="120" rx="8" fill="#181514" />
        <circle cx="100" cy="45" r="16" fill="#44403c" stroke="#d6d3d1" strokeWidth="1.5" />
        <path d="M82 85Q100 65 118 85" fill="#292524" stroke="#f97316" strokeWidth="2" />
        <line x1="100" y1="45" x2="100" y2="70" stroke="#e7e5e4" strokeWidth="2" />
        <circle cx="95" cy="42" r="2.5" fill="#f97316" />
        <circle cx="105" cy="42" r="2.5" fill="#f97316" />
        <line x1="60" y1="20" x2="85" y2="60" stroke="#f59e0b" strokeWidth="1" strokeOpacity="0.4" />
        <line x1="140" y1="20" x2="115" y2="60" stroke="#f59e0b" strokeWidth="1" strokeOpacity="0.4" />
      </svg>
    ),
  },
];

// --- Error Boundary ---

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('ErrorBoundary caught rendering error:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen w-screen items-center justify-center bg-[#131314] text-[#e3e3e3] p-6">
          <div className="max-w-md w-full bg-[#1e1f20] border border-[#2d2f31] rounded-2xl p-6 text-center shadow-2xl">
            <div className="w-12 h-12 rounded-full bg-red-500/10 text-red-400 mx-auto flex items-center justify-center mb-4">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            </div>
            <h2 className="text-lg font-semibold text-[#e3e3e3] mb-2">Something went wrong</h2>
            <p className="text-sm text-[#9aa0a6] mb-6">The interface encountered an unexpected rendering error. You can reload or reset below.</p>
            <div className="flex gap-3 justify-center">
              <button
                onClick={() => this.setState({ hasError: false })}
                className="px-4 py-2 rounded-lg bg-[#282a2c] hover:bg-[#333538] text-sm font-medium text-[#e3e3e3] transition-colors"
              >
                Try Again
              </button>
              <button
                onClick={() => window.location.reload()}
                className="px-4 py-2 rounded-lg bg-[#e3e3e3] hover:bg-white text-sm font-medium text-[#131314] transition-colors"
              >
                Reload Window
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// --- Landing Page Helpers ---

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="ed-install-copy"
      onClick={() => {
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }).catch(() => {});
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function InstallBlock() {
  const [tab, setTab] = useState<'npm' | 'dev'>('npm');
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

function TypewriterText({ text, speed = 24 }: { text: string; speed?: number }) {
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

function FileChip({ file, onRemove }: { file: AttachedFile; onRemove: () => void }) {
  const kb = (file.size / 1024).toFixed(1);
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#282a2c] text-xs text-[#e3e3e3] border border-[#37393b]">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
      </svg>
      <span className="max-w-[120px] truncate">{file.name}</span>
      <span className="text-[#9aa0a6]">({kb} KB)</span>
      <button className="text-[#9aa0a6] hover:text-[#e3e3e3] ml-0.5" onClick={onRemove} title="Remove">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </span>
  );
}

function BouncingArrow() {
  return (
    <div className="bouncing-arrow">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="12" y1="5" x2="12" y2="19" />
        <polyline points="19 12 12 19 5 12" />
      </svg>
    </div>
  );
}

function FadeInSection({ children, id, className }: { children: React.ReactNode; id?: string; className?: string }) {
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

// --- Sidebar Component ---

interface SidebarProps {
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  activeTab: 'chat' | 'images';
  onTabChange: (tab: 'chat' | 'images') => void;
  sessions: ChatSession[];
  currentSessionId: string;
  onSelectSession: (id: string) => void;
  onNewChat: () => void;
  onDeleteSession: (id: string, e: React.MouseEvent) => void;
  onOpenSettings: () => void;
}

function Sidebar({
  isCollapsed,
  onToggleCollapse,
  activeTab,
  onTabChange,
  sessions,
  currentSessionId,
  onSelectSession,
  onNewChat,
  onDeleteSession,
  onOpenSettings,
}: SidebarProps) {
  if (isCollapsed) {
    return null;
  }

  return (
    <aside className="w-64 min-w-[16rem] bg-[#1e1f20] border-r border-[#2d2f31] flex flex-col justify-between select-none h-full transition-all duration-200">
      {/* Header */}
      <div className="p-4 pb-2 border-b border-[#2d2f31]/50">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-lg tracking-tight text-[#e3e3e3]">HYSA</span>
            <span className="text-[10px] uppercase font-bold tracking-widest px-1.5 py-0.5 rounded bg-[#282a2c] text-[#9aa0a6] border border-[#37393b]">AI</span>
          </div>
          <button
            onClick={onToggleCollapse}
            className="p-1.5 rounded-lg text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#282a2c] transition-colors"
            title="Collapse sidebar"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <line x1="9" y1="3" x2="9" y2="21" />
            </svg>
          </button>
        </div>

        {/* + New Chat Action */}
        <button
          onClick={onNewChat}
          className="w-full mt-3 flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[#282a2c] hover:bg-[#333538] text-[#e3e3e3] text-sm font-medium transition-colors border border-[#37393b]"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          <span>New Chat</span>
        </button>
      </div>

      {/* Navigation Switchers */}
      <div className="px-3 pt-3 space-y-1">
        <button
          onClick={() => onTabChange('chat')}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors ${
            activeTab === 'chat'
              ? 'bg-[#282a2c] text-[#e3e3e3] font-medium'
              : 'text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#252729]'
          }`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          <span>Chat</span>
        </button>
        <button
          onClick={() => onTabChange('images')}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors ${
            activeTab === 'images'
              ? 'bg-[#282a2c] text-[#e3e3e3] font-medium'
              : 'text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#252729]'
          }`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
          <span>Images</span>
          <span className="ml-auto text-[10px] px-1.5 py-0.2 rounded bg-indigo-900/50 text-indigo-300 font-normal">Studio</span>
        </button>
      </div>

      {/* Session List */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
        <div className="px-3 py-1 text-[11px] font-medium uppercase tracking-wider text-[#9aa0a6]">Recent Chats</div>
        {sessions.length === 0 ? (
          <div className="px-3 py-2 text-xs text-[#9aa0a6]/60 italic">No recent chats</div>
        ) : (
          sessions.map(s => {
            const isActive = s.id === currentSessionId;
            return (
              <div
                key={s.id}
                onClick={() => onSelectSession(s.id)}
                className={`group w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-[#282a2c] text-[#e3e3e3] font-medium'
                    : 'text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#252729]'
                }`}
              >
                <div className="flex items-center gap-2 truncate flex-1 mr-2">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="flex-shrink-0 opacity-70">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                  </svg>
                  <span className="truncate">{s.title || 'New Conversation'}</span>
                </div>
                {sessions.length > 1 && (
                  <button
                    onClick={e => onDeleteSession(s.id, e)}
                    className="opacity-0 group-hover:opacity-100 text-[#9aa0a6] hover:text-red-400 p-0.5 rounded transition-opacity"
                    title="Delete session"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Pinned Footer */}
      <div className="p-3 border-t border-[#2d2f31] flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-full bg-[#37393b] flex items-center justify-center font-semibold text-sm text-[#e3e3e3] border border-[#444746]">
            H
          </div>
          <div className="flex flex-col">
            <span className="text-xs font-medium text-[#e3e3e3]">HYSA User</span>
            <span className="text-[10px] text-[#9aa0a6]">Workspace Active</span>
          </div>
        </div>
        <button
          onClick={onOpenSettings}
          className="p-2 rounded-lg text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#282a2c] transition-colors"
          title="Open Settings"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </aside>
  );
}

// --- Images & Templates Studio View ---

interface ImagesStudioViewProps {
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onUsePrompt: (prompt: string) => void;
  theme: string;
  toggleTheme: () => void;
}

function ImagesStudioView({
  isSidebarCollapsed,
  onToggleSidebar,
  onUsePrompt,
  theme,
  toggleTheme,
}: ImagesStudioViewProps) {
  const isDark = theme === 'dark';

  return (
    <main className="flex-1 flex flex-col h-full overflow-hidden bg-[#131314]">
      {/* Studio Header */}
      <header className="h-14 border-b border-[#2d2f31] flex items-center justify-between px-6 bg-[#1e1f20] text-[#e3e3e3] select-none">
        <div className="flex items-center gap-3">
          {isSidebarCollapsed && (
            <button
              onClick={onToggleSidebar}
              className="p-1.5 rounded-lg text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#282a2c] transition-colors"
              title="Expand sidebar"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            </button>
          )}
          <span className="font-semibold text-base">Image Studio</span>
          <span className="text-xs text-[#9aa0a6] hidden sm:inline">&mdash; Generation templates & visual prompts</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={toggleTheme}
            className="p-2 rounded-lg text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#252729] transition-colors"
            title="Toggle theme"
          >
            {isDark ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" />
                <line x1="12" y1="21" x2="12" y2="23" />
              </svg>
            )}
          </button>
        </div>
      </header>

      {/* Studio Gallery Scroll Area */}
      <div className="flex-1 overflow-y-auto p-6 md:p-8 max-w-6xl w-full mx-auto">
        <div className="mb-6">
          <h1 className="text-xl md:text-2xl font-bold text-[#e3e3e3]">Visual Studio & Creative Templates</h1>
          <p className="text-sm text-[#9aa0a6] mt-1">Explore high-fidelity generation templates. Load any prompt into HYSA Chat with one click.</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {IMAGE_TEMPLATES.map(t => (
            <div
              key={t.id}
              className="bg-[#1e1f20] border border-[#2d2f31] rounded-2xl overflow-hidden hover:border-[#444746] transition-all flex flex-col group shadow-lg"
            >
              {/* Visual Preview */}
              <div className={`w-full h-44 bg-gradient-to-br ${t.gradient} p-3 flex items-center justify-center relative overflow-hidden`}>
                <div className="w-full h-full transform group-hover:scale-105 transition-transform duration-300">
                  {t.svgIcon}
                </div>
                <span
                  className="absolute top-3 left-3 text-[10px] font-semibold tracking-wider uppercase px-2.5 py-1 rounded-full bg-[#131314]/80 text-[#e3e3e3] border border-white/10 backdrop-blur-sm"
                  style={{ color: t.accent }}
                >
                  {t.category}
                </span>
              </div>

              {/* Card Body */}
              <div className="p-4 flex-1 flex flex-col justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-[#e3e3e3] mb-2">{t.title}</h3>
                  <div className="bg-[#131314] p-3 rounded-xl border border-[#2d2f31] text-xs font-mono text-[#9aa0a6] leading-relaxed line-clamp-3">
                    {t.prompt}
                  </div>
                </div>

                {/* Use Prompt Button */}
                <div className="mt-4 pt-3 border-t border-[#2d2f31]/60 flex items-center justify-between">
                  <span className="text-[11px] text-[#9aa0a6]/60">9Router Routed</span>
                  <button
                    onClick={() => onUsePrompt(t.prompt)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#282a2c] hover:bg-[#333538] text-xs font-medium text-[#e3e3e3] hover:text-white transition-colors border border-[#37393b]"
                  >
                    <span>Use Prompt</span>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <line x1="5" y1="12" x2="19" y2="12" />
                      <polyline points="12 5 19 12 12 19" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}

// --- Main Chat Area Component ---

interface MainChatAreaProps {
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  messages: ChatMessage[];
  onSendMessage: (text: string, files: AttachedFile[]) => Promise<void>;
  isTyping: boolean;
  sessionTitle: string;
  theme: string;
  toggleTheme: () => void;
  input: string;
  setInput: (val: string) => void;
}

function MainChatArea({
  isSidebarCollapsed,
  onToggleSidebar,
  messages,
  onSendMessage,
  isTyping,
  sessionTitle,
  theme,
  toggleTheme,
  input,
  setInput,
}: MainChatAreaProps) {
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const [isListening, setIsListening] = useState(false);
  const recognitionRef = useRef<any>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const isDark = theme === 'dark';

  // Auto-resize textarea dynamically
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      const newHeight = Math.min(textareaRef.current.scrollHeight, 180);
      textareaRef.current.style.height = `${newHeight}px`;
    }
  }, [input]);

  // Auto-scroll to latest message
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isTyping]);

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    const processed: AttachedFile[] = await Promise.all(
      files.map(async f => {
        if (f.type.startsWith('image/')) {
          return new Promise<AttachedFile>(resolve => {
            const reader = new FileReader();
            reader.onload = ev => {
              resolve({
                name: f.name,
                size: f.size,
                type: f.type,
                dataUrl: ev.target?.result as string,
              });
            };
            reader.readAsDataURL(f);
          });
        }
        return { name: f.name, size: f.size, type: f.type };
      })
    );
    setAttachedFiles(prev => [...prev, ...processed]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const removeFile = useCallback((idx: number) => {
    setAttachedFiles(prev => prev.filter((_, i) => i !== idx));
  }, []);

  const handleVoiceToggle = useCallback(async () => {
    try {
      await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setIsListening(false);
      return;
    }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      setIsListening(false);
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
      const transcript = Array.from(e.results as any[])
        .map((r: any) => r[0].transcript)
        .join('');
      setInput(base ? `${base} ${transcript}` : transcript);
    };
    recognition.onend = () => setIsListening(false);
    recognition.onerror = () => setIsListening(false);
    try {
      recognition.start();
      setIsListening(true);
    } catch {
      setIsListening(false);
    }
  }, [isListening, input, setInput]);

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!input.trim() && attachedFiles.length === 0) return;
    if (isTyping) return;
    const textToSend = input;
    const filesToSend = [...attachedFiles];
    setInput('');
    setAttachedFiles([]);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    await onSendMessage(textToSend, filesToSend);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <main className="flex-1 flex flex-col h-full overflow-hidden bg-[#131314]">
      {/* Header - Strictly NO model dropdowns */}
      <header className="h-14 border-b border-[#2d2f31] flex items-center justify-between px-6 bg-[#1e1f20] text-[#e3e3e3] select-none">
        <div className="flex items-center gap-3">
          {isSidebarCollapsed && (
            <button
              onClick={onToggleSidebar}
              className="p-1.5 rounded-lg text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#282a2c] transition-colors"
              title="Expand sidebar"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            </button>
          )}
          <span className="font-semibold text-base truncate max-w-xs">{sessionTitle || 'HYSA Chat'}</span>
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 text-xs font-medium border border-emerald-500/20">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            Connected
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={toggleTheme}
            className="p-2 rounded-lg text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#252729] transition-colors"
            title="Toggle theme"
          >
            {isDark ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" />
                <line x1="12" y1="21" x2="12" y2="23" />
              </svg>
            )}
          </button>
        </div>
      </header>

      {/* Message List */}
      <div className="flex-1 overflow-y-auto px-4 py-6 max-w-3xl w-full mx-auto space-y-4">
        {messages
          .filter(msg => {
            const text = (msg?.content || '').trim();
            return text !== '' && text !== '< >' && text !== '<>' && !text.includes('<>');
          })
          .map(msg => (
            <div key={msg.id} className="chat-message-fade-in w-full">
              <MessageBubble
                kind={msg.role === 'assistant' ? 'assistant' : 'user'}
                content={msg.content}
                streaming={isTyping && msg.role === 'assistant' && msg.content === ''}
              />
              {msg.attachments && msg.attachments.length > 0 && (
                <div
                  className={`mt-2 flex gap-2 flex-wrap ${
                    msg.role === 'user' ? 'justify-end' : 'justify-start'
                  }`}
                >
                  {msg.attachments.map((f, i) => {
                    if (f.type.startsWith('image/') && f.dataUrl) {
                      return (
                        <img
                          key={i}
                          src={f.dataUrl}
                          alt={f.name}
                          className="max-w-[200px] max-h-[200px] rounded-xl border border-[#2d2f31] object-cover shadow-sm"
                        />
                      );
                    }
                    return (
                      <span
                        key={i}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#1e1f20] text-xs text-[#e3e3e3] border border-[#2d2f31]"
                      >
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                          <polyline points="14 2 14 8 20 8" />
                        </svg>
                        {f.name}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        <div ref={endRef} />
      </div>

      {/* Input Area - Centered max-w-3xl, auto-resizing textarea, paperclip, mic, send */}
      <div className="p-4 w-full">
        <div className="max-w-3xl w-full mx-auto">
          {attachedFiles.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-2 px-1">
              {attachedFiles.map((f, i) => (
                <FileChip key={i} file={f} onRemove={() => removeFile(i)} />
              ))}
            </div>
          )}

          <div className="relative flex flex-col bg-[#1e1f20] border border-[#2d2f31] focus-within:border-[#444746] rounded-2xl p-3 shadow-xl transition-all">
            {/* Auto-resizing multi-line textarea */}
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={isListening ? 'Listening…' : 'Ask HYSA to help with your code…'}
              className="w-full resize-none overflow-y-auto max-h-44 bg-transparent text-[#e3e3e3] placeholder-[#8e918f] focus:outline-none text-sm leading-relaxed px-1 py-0.5"
            />

            {/* Bottom action controls */}
            <div className="flex items-center justify-between pt-2 mt-1 border-t border-[#252729]/60">
              {/* Left Action: Paperclip Attachment */}
              <div className="flex items-center gap-1">
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleFileChange}
                  multiple
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="p-1.5 rounded-lg text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#282a2c] transition-colors"
                  title="Attach files or images"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                  </svg>
                </button>
              </div>

              {/* Right Actions: Mic + Direct Send */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleVoiceToggle}
                  className={`p-1.5 rounded-lg transition-colors ${
                    isListening
                      ? 'text-red-400 bg-red-500/10 animate-pulse'
                      : 'text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#282a2c]'
                  }`}
                  title={isListening ? 'Stop listening' : 'Voice input'}
                >
                  {isListening ? (
                    <span className="voice-wave inline-flex gap-0.5 items-center">
                      <span className="w-1 h-3 bg-red-400 animate-bounce" />
                      <span className="w-1 h-4 bg-red-400 animate-bounce" />
                      <span className="w-1 h-2 bg-red-400 animate-bounce" />
                    </span>
                  ) : (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                      <line x1="12" y1="19" x2="12" y2="22" />
                    </svg>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => handleSubmit()}
                  disabled={isTyping || (!input.trim() && attachedFiles.length === 0)}
                  className="p-1.5 rounded-full bg-[#e3e3e3] text-[#131314] hover:bg-white disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                  title="Send message"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <line x1="22" y1="2" x2="11" y2="13" />
                    <polygon points="22 2 15 22 11 13 2 9 22 2" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}

// --- Main App Export ---

export default function App() {
  const [view, setView] = useState<'chat' | 'landing'>('chat');
  const [activeTab, setActiveTab] = useState<'chat' | 'images'>('chat');
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'dark');

  // Input state shared for Studio -> Chat prefilling
  const [chatInput, setChatInput] = useState('');

  // Sessions state with localStorage persistence
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    try {
      const saved = localStorage.getItem('hysa_sessions');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return [
      {
        id: 'session-default',
        title: 'New Conversation',
        messages: [makeInitMessage(true)],
        createdAt: Date.now(),
      },
    ];
  });

  const [currentSessionId, setCurrentSessionId] = useState<string>(() => {
    return sessions[0]?.id || 'session-default';
  });

  const [isTyping, setIsTyping] = useState(false);

  // Sync sessions to localStorage
  useEffect(() => {
    try {
      localStorage.setItem('hysa_sessions', JSON.stringify(sessions));
    } catch {}
  }, [sessions]);

  // Theme synchronization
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

  const toggleTheme = () => setTheme(prev => (prev === 'light' ? 'dark' : 'light'));

  // Hash-based landing page routing
  useEffect(() => {
    const handleHash = () => setView(window.location.hash === '#/landing' ? 'landing' : 'chat');
    window.addEventListener('hashchange', handleHash);
    handleHash();
    return () => window.removeEventListener('hashchange', handleHash);
  }, []);

  const navigateToChat = () => {
    window.location.hash = '#/chat';
    setView('chat');
  };

  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  };

  const activeSession = sessions.find(s => s.id === currentSessionId) || sessions[0];
  const activeMessages = activeSession?.messages || [makeInitMessage(false)];

  const handleNewChat = () => {
    const newSession: ChatSession = {
      id: `session-${Date.now()}`,
      title: 'New Conversation',
      messages: [makeInitMessage(false)],
      createdAt: Date.now(),
    };
    setSessions(prev => [newSession, ...prev]);
    setCurrentSessionId(newSession.id);
    setActiveTab('chat');
  };

  const handleDeleteSession = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (sessions.length <= 1) return;
    const remaining = sessions.filter(s => s.id !== id);
    setSessions(remaining);
    if (currentSessionId === id) {
      setCurrentSessionId(remaining[0].id);
    }
  };

  const handleSendMessage = async (text: string, files: AttachedFile[]) => {
    if (!text.trim() && files.length === 0) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      attachments: files.length > 0 ? [...files] : undefined,
    };

    const targetSessionId = currentSessionId;
    const currentMsgs = activeMessages;
    const updatedMessages = [...currentMsgs, userMsg];

    // Compute updated session title if first prompt
    let updatedTitle = activeSession.title;
    if (updatedTitle === 'New Conversation' || !updatedTitle) {
      updatedTitle = generateSessionTitle(text);
    }

    setSessions(prev =>
      prev.map(s =>
        s.id === targetSessionId
          ? { ...s, title: updatedTitle, messages: updatedMessages }
          : s
      )
    );

    setIsTyping(true);
    const assistantId = `a-${Date.now()}`;
    const initialAssistantMsg: ChatMessage = { id: assistantId, role: 'assistant', content: '' };

    setSessions(prev =>
      prev.map(s =>
        s.id === targetSessionId
          ? { ...s, messages: [...updatedMessages, initialAssistantMsg] }
          : s
      )
    );

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: updatedMessages.map(m => ({ role: m.role, content: m.content })),
        }),
      });

      if (!res.body) {
        throw new Error('No stream body');
      }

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
              accumulated += data.text;
              accumulated = accumulated.replace(/<[^>]+>/g, '');
              setSessions(prev =>
                prev.map(s =>
                  s.id === targetSessionId
                    ? {
                        ...s,
                        messages: s.messages.map(m =>
                          m.id === assistantId ? { ...m, content: accumulated } : m
                        ),
                      }
                    : s
                )
              );
            }
            if (data.type === 'done') {
              let finalContent = data.fullText || accumulated;
              finalContent = finalContent.replace(/<[^>]+>/g, '');
              setSessions(prev =>
                prev.map(s =>
                  s.id === targetSessionId
                    ? {
                        ...s,
                        messages: s.messages.map(m =>
                          m.id === assistantId ? { ...m, content: finalContent } : m
                        ),
                      }
                    : s
                )
              );
            }
          } catch {}
        }
      }
    } catch {
      setSessions(prev =>
        prev.map(s =>
          s.id === targetSessionId
            ? {
                ...s,
                messages: s.messages.map(m =>
                  m.id === assistantId ? { ...m, content: 'Error connecting to AI service.' } : m
                ),
              }
            : s
        )
      );
    } finally {
      setIsTyping(false);
    }
  };

  const handleUseStudioPrompt = (prompt: string) => {
    setActiveTab('chat');
    setChatInput(prompt);
  };

  // If in landing view, render marketing presentation
  if (view === 'landing') {
    return (
      <div>
        <nav className="ed-nav">
          <span className="ed-nav-brand">HYSA Code</span>
          <ul
            className="ed-nav-links"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '1.25rem',
              flexWrap: 'nowrap',
              fontSize: '0.9rem',
              margin: 0,
              padding: 0,
              listStyle: 'none',
            }}
          >
            <li><button onClick={() => scrollToSection('workflow')}>How it works</button></li>
            <li><button onClick={() => scrollToSection('features')}>Features</button></li>
            <li><button onClick={() => scrollToSection('cli')}>CLI</button></li>
            <li><button onClick={() => scrollToSection('install')}>Install</button></li>
            <li><a href="https://github.com/klbmou/hysa-code" target="_blank" rel="noopener noreferrer">GitHub</a></li>
          </ul>
          <button
            style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', display: 'flex', alignItems: 'center', marginRight: '1rem' }}
            onClick={toggleTheme}
            title="Toggle theme"
          >
            {theme === 'light' ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" />
                <line x1="12" y1="21" x2="12" y2="23" />
              </svg>
            )}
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

  // Modern Tier-1 Application Workspace
  return (
    <ErrorBoundary>
      <div className="flex h-screen w-screen overflow-hidden bg-[#131314] text-[#e3e3e3]">
        {/* Sidebar */}
        <Sidebar
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={() => setIsSidebarCollapsed(o => !o)}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          sessions={sessions}
          currentSessionId={currentSessionId}
          onSelectSession={setCurrentSessionId}
          onNewChat={handleNewChat}
          onDeleteSession={handleDeleteSession}
          onOpenSettings={() => setIsSettingsOpen(true)}
        />

        {/* Main Content Area */}
        {activeTab === 'images' ? (
          <ImagesStudioView
            isSidebarCollapsed={isSidebarCollapsed}
            onToggleSidebar={() => setIsSidebarCollapsed(false)}
            onUsePrompt={handleUseStudioPrompt}
            theme={theme}
            toggleTheme={toggleTheme}
          />
        ) : (
          <MainChatArea
            isSidebarCollapsed={isSidebarCollapsed}
            onToggleSidebar={() => setIsSidebarCollapsed(false)}
            messages={activeMessages}
            onSendMessage={handleSendMessage}
            isTyping={isTyping}
            sessionTitle={activeSession?.title || 'HYSA Chat'}
            theme={theme}
            toggleTheme={toggleTheme}
            input={chatInput}
            setInput={setChatInput}
          />
        )}

        {/* Pinned Settings Panel Dialog */}
        {isSettingsOpen && (
          <SettingsPanel
            userId="local-user"
            theme={theme}
            setTheme={setTheme}
            onClose={() => setIsSettingsOpen(false)}
          />
        )}
      </div>
    </ErrorBoundary>
  );
}