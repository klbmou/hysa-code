import React, { useState, useEffect, useRef, useCallback } from 'react';
import MessageBubble, { isGhostContent, scrubBracketArtifacts } from './components/MessageBubble.js';
import SettingsPanel from './components/SettingsPanel.js';
import DiffViewer, { type PendingAgentAction } from './components/DiffViewer.js';
import PrivacyPolicy from './components/PrivacyPolicy.js';
import NaghamCompanion from './components/NaghamCompanion.js';
import LandingPage from './LandingPage.js';
import ToolPlanPanel from './components/ToolPlanPanel.js';
import MultiStepPanel from './components/MultiStepPanel.js';
import BrandLogo from './components/BrandLogo.js';
import type { AgentPlanAction, AgentActionResult, AgentMultiStepResponse } from './lib/agent-api.js';
import { planAgentTask, executeAgentPlan, runMultiStepTask } from './lib/agent-api.js';

// --- Types & Interfaces ---

export type HysaModel = 'hysa-3.5-flash' | 'hysa-3.5-pro' | 'hysa-3.5-ultra';

export const MODEL_LABELS: Record<HysaModel, string> = {
  'hysa-3.5-pro': 'HYSA 3.5 PRO',
  'hysa-3.5-flash': 'HYSA 3.5 FLASH',
  'hysa-3.5-ultra': 'HYSA 3.5 ULTRA',
};

export interface ModelOption {
  id: HysaModel;
  title: string;
  description: string;
}

export const MODEL_OPTIONS: ModelOption[] = [
  {
    id: 'hysa-3.5-pro',
    title: 'HYSA 3.5 PRO',
    description: 'Senior code & full-stack architecture',
  },
  {
    id: 'hysa-3.5-flash',
    title: 'HYSA 3.5 FLASH',
    description: 'Ultra-fast direct execution',
  },
  {
    id: 'hysa-3.5-ultra',
    title: 'HYSA 3.5 ULTRA',
    description: 'Deep multi-step reasoning & complex logic',
  },
];

export interface AttachedFile {
  name: string;
  size: number;
  type: string;
  dataUrl?: string;
  base64?: string;
}

export interface AgentStepInfo {
  step: number;
  tool: string;
  args?: Record<string, any>;
}

export interface ActivityStepInfo {
  step: string;
  index: number;
  label: string;
  status: 'start' | 'done';
}

export interface ChatAgentPlan {
  planId: string;
  planHash: string;
  actions: AgentPlanAction[];
  hasBlockedActions: boolean;
  hasExecutableActions: boolean;
  results?: AgentActionResult[];
}

export interface ChatAgentRun {
  running: boolean;
  result?: AgentMultiStepResponse;
  error?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  typewriter?: boolean;
  attachments?: AttachedFile[];
  pendingAction?: PendingAgentAction;
  agentSteps?: AgentStepInfo[];
  activitySteps?: ActivityStepInfo[];
  agentTask?: string;
  agentPlan?: ChatAgentPlan;
  agentRun?: ChatAgentRun;
}

export function upsertActivityStep(
  steps: ActivityStepInfo[],
  incoming: ActivityStepInfo
): ActivityStepInfo[] {
  const existing = steps.findIndex(s => s.step === incoming.step);
  if (existing === -1) {
    return [...steps, incoming].sort((a, b) => a.index - b.index);
  }
  const next = [...steps];
  next[existing] = { ...incoming, step: next[existing].step };
  return next.sort((a, b) => a.index - b.index);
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

const PILLARS = [
  {
    icon: '🧩',
    title: 'HIL Architecture',
    desc: 'Every task starts with a structured planning block — intent, blueprint, safety constraints, and an execution plan — so the model plans before it codes.',
  },
  {
    icon: '🔁',
    title: 'Self-Correction Loop',
    desc: 'Generated output is validated automatically. Failing plans and code are reflected back until they pass — no silent broken answers.',
  },
  {
    icon: '💾',
    title: 'Local & Lightweight',
    desc: 'Runs on your machine with your own AI providers. No cloud lock-in, no telemetry — your code and conversations never leave your computer.',
  },
];

// The CLI/desktop artifact is served by the HYSA web server.
const CLI_DOWNLOAD_URL = '/api/desktop/download';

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
    prompt: 'Retro 80s synthwave horizon with wireframe grid sunset, glowing chrome sports car on a cosmic highway, monochrome with subtle gold accents 4k',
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
        <div className="flex h-screen w-screen items-center justify-center bg-[var(--app-bg,#171717)] text-[var(--app-fg,#ececec)] p-6">
          <div className="max-w-md w-full bg-[var(--surface-1)] border border-[var(--border-subtle)] rounded-2xl p-6 text-center shadow-2xl">
            <div className="w-12 h-12 rounded-full bg-red-500/10 text-red-400 mx-auto flex items-center justify-center mb-4">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            </div>
            <h2 className="text-lg font-semibold text-[var(--text-primary)] mb-2">Something went wrong</h2>
            <p className="text-sm text-[var(--text-muted)] mb-6">The interface encountered an unexpected rendering error. You can reload or reset below.</p>
            <div className="flex gap-3 justify-center">
              <button
                onClick={() => this.setState({ hasError: false })}
                className="px-4 py-2 rounded-lg bg-[var(--surface-2)] hover:bg-[var(--surface-3)] text-sm font-medium text-[var(--text-primary)] transition-colors"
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

function FileChip({ file, onRemove }: { file: AttachedFile; onRemove: () => void }) {
  const kb = (file.size / 1024).toFixed(1);
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--surface-2)] text-xs text-[var(--text-primary)] border border-[#37393b]">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
      </svg>
      <span className="max-w-[120px] truncate">{file.name}</span>
      <span className="text-[var(--text-muted)]">({kb} KB)</span>
      <button className="text-[var(--text-muted)] hover:text-[var(--text-primary)] ml-0.5" onClick={onRemove} title="Remove">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </span>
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
  onOpenCompanion: () => void;
  workspace: { path: string; name: string };
  onPickWorkspace: () => void;
  authUser: { id: string; email: string; displayName: string } | null;
  onSignIn: () => void;
  onSignOut: () => void;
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
  onOpenCompanion,
  workspace,
  onPickWorkspace,
  authUser,
  onSignIn,
  onSignOut,
}: SidebarProps) {
  if (isCollapsed) {
    return (
      <aside className="w-16 min-w-[4rem] bg-[var(--surface-1)] border-r border-[var(--border-subtle)] flex flex-col justify-between items-center py-4 select-none h-full transition-all duration-200">
        <div className="flex flex-col items-center gap-4 w-full px-2">
          <button
            onClick={onToggleCollapse}
            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)] transition-colors"
            title="Expand sidebar"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <line x1="9" y1="3" x2="9" y2="21" />
            </svg>
          </button>
          <button
            onClick={onPickWorkspace}
            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)] transition-colors"
            title={`Active Workspace: ${workspace.path || 'Select folder'}`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-[#D8C45A]">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
          </button>
          <button
            onClick={onNewChat}
            className="p-2.5 rounded-xl bg-[var(--surface-2)] hover:bg-[var(--surface-3)] text-[var(--text-primary)] transition-colors border border-[#37393b]"
            title="New Chat"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
          <div className="w-8 h-px bg-[#2d2f31] my-1" />
          <button
            onClick={() => onTabChange('chat')}
            className={`p-2 rounded-lg transition-colors ${
              activeTab === 'chat'
                ? 'bg-[var(--surface-2)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)]'
            }`}
            title="Chat"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
          </button>
          <button
            onClick={() => onTabChange('images')}
            className={`p-2 rounded-lg transition-colors ${
              activeTab === 'images'
                ? 'bg-[var(--surface-2)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)]'
            }`}
            title="Image Studio"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <circle cx="8.5" cy="8.5" r="1.5" />
              <polyline points="21 15 16 10 5 21" />
            </svg>
          </button>
          <button
            onClick={onOpenCompanion}
            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)] transition-colors"
            title="Nagham Companion"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 3l1.9 5.7L19.6 10l-5.7 1.9L12 17.6l-1.9-5.7L4.4 10l5.7-1.9z" />
            </svg>
          </button>
        </div>
        <div className="flex flex-col items-center gap-2 w-full px-2">
          <button
            onClick={onOpenSettings}
            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)] transition-colors"
            title="Settings"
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

  return (
    <aside className="w-64 min-w-[16rem] bg-[var(--surface-1)] border-r border-[var(--border-subtle)] flex flex-col justify-between select-none h-full transition-all duration-200">
      {/* Header */}
      <div className="p-4 pb-2 border-b border-[var(--border-subtle)]/50">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BrandLogo size={20} />
            <span className="font-semibold text-lg tracking-tight text-[var(--text-primary)]">HYSA</span>
          </div>
          <button
            onClick={onToggleCollapse}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)] transition-colors"
            title="Collapse sidebar"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <line x1="9" y1="3" x2="9" y2="21" />
            </svg>
          </button>
        </div>

        {/* Active Workspace Selector */}
        <div className="mt-3 p-2 rounded-xl bg-[var(--surface-2)]/60 border border-[#37393b] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 overflow-hidden min-w-0">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={`flex-shrink-0 ${workspace.path ? 'text-[#D8C45A]' : 'text-[#a8adb2]'}`}>
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            <div className="overflow-hidden min-w-0">
              <div className="text-[9px] text-neutral-400 font-mono leading-none tracking-wider uppercase">Workspace</div>
              <div className={`text-xs font-mono truncate mt-0.5 ${workspace.path ? 'text-neutral-200' : 'text-neutral-400 italic'}`} title={workspace.path || 'No Workspace Selected — Click Open to choose a project folder'}>
                {workspace.path ? workspace.name : 'No Workspace Selected'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onPickWorkspace}
            className="px-2.5 py-1 rounded-lg bg-[var(--surface-1)] hover:bg-[var(--surface-3)] border border-[#37393b] text-xs font-mono font-medium text-neutral-200 hover:text-white transition cursor-pointer flex-shrink-0"
            title="Open native Windows folder picker"
          >
            Open
          </button>
        </div>

        {/* + New Chat Action */}
        <button
          onClick={onNewChat}
          className="w-full mt-2 flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[var(--surface-2)] hover:bg-[var(--surface-3)] text-[var(--text-primary)] text-sm font-medium transition-colors border border-[#37393b]"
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
              ? 'bg-[var(--surface-2)] text-[var(--text-primary)] font-medium'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[#252729]'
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
              ? 'bg-[var(--surface-2)] text-[var(--text-primary)] font-medium'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[#252729]'
          }`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <polyline points="21 15 16 10 5 21" />
          </svg>
          <span>Images</span>
          <span className="ml-auto text-[10px] px-1.5 py-0.2 rounded bg-[#232527] text-[#b9bec3] font-normal">Studio</span>
        </button>
        <button
          onClick={onOpenCompanion}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[#252729]"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M12 3l1.9 5.7L19.6 10l-5.7 1.9L12 17.6l-1.9-5.7L4.4 10l5.7-1.9z" />
          </svg>
          <span>Nagham</span>
          <span className="ml-auto text-[10px] px-1.5 py-0.2 rounded bg-[#232527] text-[#b9bec3] font-normal">Companion</span>
        </button>
      </div>

      {/* Session List */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
        <div className="px-3 py-1 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">Recent Chats</div>
        {sessions.length === 0 ? (
          <div className="px-3 py-2 text-xs text-[var(--text-muted)]/60 italic">No recent chats</div>
        ) : (
          sessions.map(s => {
            const isActive = s.id === currentSessionId;
            return (
              <div
                key={s.id}
                onClick={() => onSelectSession(s.id)}
                className={`group w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-[var(--surface-2)] text-[var(--text-primary)] font-medium'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[#252729]'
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
                    className="opacity-0 group-hover:opacity-100 text-[var(--text-muted)] hover:text-red-400 p-0.5 rounded transition-opacity"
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
      <div className="p-3 border-t border-[var(--border-subtle)] flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <button
            onClick={authUser ? onOpenSettings : onSignIn}
            className="flex items-center gap-2.5 min-w-0 text-left hover:opacity-90 transition-opacity"
            title={authUser ? 'Account & settings' : 'Sign in'}
          >
            <div className="w-8 h-8 rounded-full bg-[#37393b] flex items-center justify-center font-semibold text-sm text-[var(--text-primary)] border border-[#444746] flex-shrink-0">
              {(authUser?.displayName || 'H').slice(0, 1).toUpperCase()}
            </div>
            <div className="flex flex-col min-w-0">
              <span className="text-xs font-medium text-[var(--text-primary)] truncate">{authUser?.displayName || 'Guest'}</span>
              <span className="text-[10px] text-[var(--text-muted)] truncate">{authUser ? authUser.email : 'Sign in to sync memory'}</span>
            </div>
          </button>
          <div className="flex items-center gap-1">
            {authUser ? (
              <button
                onClick={onSignOut}
                className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)] transition-colors"
                title="Sign out"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
              </button>
            ) : (
              <button
                onClick={onSignIn}
                className="px-2.5 py-1.5 rounded-lg text-[11px] text-[var(--text-primary)] bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[#37393b] transition-colors"
                title="Sign in"
              >
                Sign in
              </button>
            )}
            <button
              onClick={onOpenSettings}
              className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)] transition-colors"
              title="Open Settings"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
          </div>
        </div>
        <a
          href="/api/desktop/download"
          download="HYSA.exe"
          className="flex items-center justify-center gap-2 w-full py-1.5 px-2 rounded-lg bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border border-[#37393b] text-xs font-mono text-neutral-300 hover:text-white transition select-none cursor-pointer"
          title="Download standalone Windows .exe"
        >
          <svg className="w-3.5 h-3.5 text-neutral-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
          Download Desktop App (.exe)
        </a>
      </div>
    </aside>
  );
}

// --- Images & Templates Studio View ---

interface ImagesStudioViewProps {
  onUsePrompt: (prompt: string) => void;
  theme: string;
  toggleTheme: () => void;
}

function ImagesStudioView({
  onUsePrompt,
  theme,
  toggleTheme,
}: ImagesStudioViewProps) {
  const isDark = theme === 'dark';

  return (
    <main className="flex-1 flex flex-col h-full overflow-hidden bg-[var(--app-bg)]">
      {/* Studio Header */}
      <header className="h-14 border-b border-[var(--border-subtle)] flex items-center justify-between px-6 bg-[var(--surface-1)] text-[var(--text-primary)] select-none">
        <div className="flex items-center gap-3">
          <span className="font-semibold text-base">Image Studio</span>
          <span className="text-xs text-[var(--text-muted)] hidden sm:inline">&mdash; Generation templates & visual prompts</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={toggleTheme}
            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[#252729] transition-colors"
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
      <div className="flex-1 overflow-y-auto p-6 md:p-8 max-w-3xl w-full mx-auto">
        <div className="mb-6">
          <h1 className="text-xl md:text-2xl font-bold text-[var(--text-primary)]">Visual Studio & Creative Templates</h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">Explore high-fidelity generation templates. Load any prompt into HYSA Chat with one click.</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {IMAGE_TEMPLATES.map(t => (
            <div
              key={t.id}
              className="bg-[var(--surface-1)] border border-[var(--border-subtle)] rounded-2xl overflow-hidden hover:border-[#444746] transition-all flex flex-col group shadow-lg"
            >
              {/* Visual Preview */}
              <div className={`w-full h-44 bg-gradient-to-br ${t.gradient} p-3 flex items-center justify-center relative overflow-hidden`}>
                <div className="w-full h-full transform group-hover:scale-105 transition-transform duration-300">
                  {t.svgIcon}
                </div>
                <span
                  className="absolute top-3 left-3 text-[10px] font-semibold tracking-wider uppercase px-2.5 py-1 rounded-full bg-[var(--app-bg)]/80 text-[var(--text-primary)] border border-white/10 backdrop-blur-sm"
                  style={{ color: t.accent }}
                >
                  {t.category}
                </span>
              </div>

              {/* Card Body */}
              <div className="p-4 flex-1 flex flex-col justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)] mb-2">{t.title}</h3>
                  <div className="bg-[var(--app-bg)] p-3 rounded-xl border border-[var(--border-subtle)] text-xs font-mono text-[var(--text-muted)] leading-relaxed line-clamp-3">
                    {t.prompt}
                  </div>
                </div>

                {/* Use Prompt Button */}
                <div className="mt-4 pt-3 border-t border-[var(--border-subtle)]/60 flex items-center justify-between">
                  <span className="text-[11px] text-[var(--text-muted)]/60">9Router Routed</span>
                  <button
                    onClick={() => onUsePrompt(t.prompt)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--surface-2)] hover:bg-[var(--surface-3)] text-xs font-medium text-[var(--text-primary)] hover:text-white transition-colors border border-[#37393b]"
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
  messages: ChatMessage[];
  onSendMessage: (text: string, files: AttachedFile[]) => Promise<void>;
  isTyping: boolean;
  sessionTitle: string;
  theme: string;
  toggleTheme: () => void;
  input: string;
  setInput: (val: string) => void;
  selectedModel: HysaModel;
  onSelectModel: (model: HysaModel) => void;
  onResolveAction?: (actionId: string, approved: boolean) => Promise<void>;
  resolvingActionIds?: Set<string>;
  onExecuteAgentPlan?: (
    assistantId: string,
    planId: string,
    planHash: string,
    approvedActionIds: string[],
    rejectedActionIds: string[]
  ) => Promise<AgentActionResult[]>;
  onRunMultiStep?: (assistantId: string, task: string) => Promise<void>;
  yoloMode: boolean;
  onToggleYolo: (enabled: boolean) => void;
  workspace: { path: string; name: string };
  onPickWorkspace: () => void;
}

function MainChatArea({
  messages,
  onSendMessage,
  isTyping,
  
  sessionTitle,
  theme,
  toggleTheme,
  input,
  setInput,
  selectedModel,
  onSelectModel,
  onResolveAction,
  resolvingActionIds,
  onExecuteAgentPlan,
  onRunMultiStep,
  yoloMode,
  onToggleYolo,
  workspace,
  onPickWorkspace,
}: MainChatAreaProps) {
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const [isListening, setIsListening] = useState(false);
  const [isModelMenuOpen, setIsModelMenuOpen] = useState(false);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<any>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const isDark = theme === 'dark';

  // Close model menu when clicking outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setIsModelMenuOpen(false);
      }
    }
    if (isModelMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isModelMenuOpen]);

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
              const dataUrl = ev.target?.result as string;
              const base64 = dataUrl && dataUrl.includes(',') ? dataUrl.split(',')[1] : (dataUrl || undefined);
              resolve({
                name: f.name,
                size: f.size,
                type: f.type,
                dataUrl,
                base64,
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
    const hasImage = attachedFiles.some(f => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(f.name));
    const textToSend = input.trim() || (hasImage ? 'Analyze and describe this image directly.' : '');
    const filesToSend = [...attachedFiles];
    setInput('');
    setAttachedFiles([]);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    await onSendMessage(textToSend, filesToSend);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const enterToSend = localStorage.getItem('hysa_enter_to_send') !== 'false';
    if (enterToSend && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <main className="flex-1 flex flex-col h-full overflow-hidden bg-[var(--app-bg)]">
      {/* Header - Strictly NO model dropdowns */}
      <header className="h-14 border-b border-[var(--border-subtle)] flex items-center justify-between px-6 bg-[var(--surface-1)] text-[var(--text-primary)] select-none">
        <div className="flex items-center gap-3">
          <span className="font-semibold text-base truncate max-w-xs">{sessionTitle || 'HYSA Chat'}</span>
          <span className="text-xs font-mono text-[#a8adb2] select-none tracking-wide">
            {MODEL_LABELS[selectedModel] || 'HYSA 3.5 PRO'}
          </span>
          <button
            type="button"
            onClick={onPickWorkspace}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-mono transition cursor-pointer max-w-[240px] truncate select-none ${
              workspace.path
                ? 'bg-[#1f2022] hover:bg-[#252729] border-[#343638] text-[#d7dbdf] hover:text-white'
                : 'bg-transparent hover:bg-[#1f2022] border-[#3a3c3f] text-[#d7dbdf]'
            }`}
            title={workspace.path ? `Active Workspace: ${workspace.path}\nClick to switch project folder` : 'No Workspace Selected — Click Open to choose a project folder'}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={`flex-shrink-0 ${workspace.path ? 'text-[#D8C45A]' : 'text-[#a8adb2]'}`}>
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            <span className="truncate">{workspace.path ? workspace.name : 'Open Folder'}</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <a
            href="/api/desktop/download"
            download="HYSA.exe"
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#242628] hover:bg-[#2f3134] border border-[#37393b] text-xs font-mono font-medium text-neutral-200 transition select-none cursor-pointer"
            title="Download HYSA Desktop .exe"
          >
            <svg className="w-3.5 h-3.5 text-neutral-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            Download .exe
          </a>
          <button
            onClick={toggleTheme}
            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[#252729] transition-colors"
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
      <div className="chat-viewport chat-scroll flex-1 overflow-y-auto w-full">
        <div className="messages-container max-w-3xl mx-auto w-full px-4 py-8 space-y-8">
        {messages.length === 0 ? (
          <div className="h-full min-h-[300px] flex flex-col items-center justify-center text-center px-4 select-none">
            <div className="w-12 h-12 rounded-2xl bg-[var(--surface-1)] border border-[var(--border-subtle)] flex items-center justify-center mb-4 text-[var(--text-primary)] shadow-lg">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polyline points="16 18 22 12 16 6" />
                <polyline points="8 6 2 12 8 18" />
              </svg>
            </div>
            <h2 className="text-base font-semibold text-[var(--text-primary)] mb-1 tracking-wide">HYSA Frontier Engine</h2>
            <p className="text-xs text-[var(--text-muted)] max-w-md mb-6 leading-relaxed">
              Sovereign assistant. Direct technical solutions, targeted diffs, zero slop.
            </p>

            {/* Quick starter suggestions - strictly rendered only when messages.length === 0 */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 w-full max-w-lg">
              {[
                { title: 'System Architecture', prompt: 'Explain the architecture and data flow of this project.' },
                { title: 'Security & Errors', prompt: 'Audit error handling, edge cases, and security boundaries.' },
                { title: 'Optimize Codebase', prompt: 'Review performance bottlenecks and recommend targeted refactors.' },
              ].map((s, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setInput(s.prompt)}
                  className="p-3 rounded-xl bg-[var(--surface-1)] hover:bg-[#252729] border border-[var(--border-subtle)] hover:border-[#444746] text-left transition flex flex-col group cursor-pointer"
                >
                  <span className="text-xs font-mono font-medium text-[var(--text-primary)] group-hover:text-white mb-1">{s.title}</span>
                  <span className="text-[11px] text-[var(--text-muted)] line-clamp-2 leading-relaxed">{s.prompt}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages
            .filter(msg => {
              const isStreamingPlaceholder = isTyping && msg.role === 'assistant' && msg.content === '';
              if (isStreamingPlaceholder) return true;
              return !isGhostContent(msg?.content);
            })
            .map(msg => (
              <div key={msg.id} className="chat-message-fade-in w-full">

                <MessageBubble
                  kind={msg.role === 'assistant' ? 'assistant' : 'user'}
                  content={msg.content}
                  streaming={isTyping && msg.role === 'assistant' && msg.id === [...messages].reverse().find(m => m.role === 'assistant')?.id}
                  activitySteps={msg.activitySteps}
                  onRegenerate={msg.role === 'assistant' && !isTyping ? () => {
                    const idx = messages.findIndex(m => m.id === msg.id);
                    const prevUser = [...messages.slice(0, idx)].reverse().find(m => m.role === 'user');
                    if (prevUser) { void onSendMessage(prevUser.content, ((prevUser as any).attachments as any) || []); }
                  } : undefined}
                  durationMs={(msg as any).durationMs}
                />
                {msg.agentSteps && msg.agentSteps.length > 0 && (
                  <div className="my-2 flex flex-wrap gap-1.5 font-mono text-[11px]">
                    {msg.agentSteps.map((st, i) => (
                      <div
                        key={i}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-transparent border border-[#2f3133] text-[#bfc5ca] select-none"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-[#8e9398]" />
                        <span className="text-neutral-400">Step {st.step}:</span>
                        <span className="text-[#d7dbe0] font-semibold">{st.tool}</span>
                        {st.args && (st.args.path || st.args.filePath || st.args.query) && (
                          <span className="text-neutral-400 truncate max-w-[200px]">
                            {st.args.path || st.args.filePath || `"${st.args.query}"`}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {msg.pendingAction && (
                  <DiffViewer
                    action={msg.pendingAction}
                    onResolve={onResolveAction}
                    isResolving={resolvingActionIds?.has(msg.pendingAction.actionId)}
                  />
                )}
                {msg.agentPlan && msg.agentPlan.actions.length > 0 && (
                  <ToolPlanPanel
                    planId={msg.agentPlan.planId}
                    planHash={msg.agentPlan.planHash}
                    actions={msg.agentPlan.actions}
                    hasBlockedActions={msg.agentPlan.hasBlockedActions}
                    hasExecutableActions={msg.agentPlan.hasExecutableActions}
                    onExecute={(planId, planHash, approved, rejected) =>
                      onExecuteAgentPlan
                        ? onExecuteAgentPlan(msg.id, planId, planHash, approved, rejected)
                        : Promise.resolve([])
                    }
                  />
                )}
                {(msg.agentRun || (msg.agentPlan && msg.agentPlan.actions.length > 0)) && (
                  <MultiStepPanel
                    task={msg.agentTask || ''}
                    running={msg.agentRun?.running ?? false}
                    result={msg.agentRun?.result}
                    error={msg.agentRun?.error}
                    hasPlanActions={(msg.agentPlan?.actions.length ?? 0) > 0}
                    onRun={() => onRunMultiStep && onRunMultiStep(msg.id, msg.agentTask || '')}
                  />
                )}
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
                            className="max-w-[200px] max-h-[200px] rounded-xl border border-[var(--border-subtle)] object-cover shadow-sm"
                          />
                        );
                      }
                      return (
                        <span
                          key={i}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--surface-1)] text-xs text-[var(--text-primary)] border border-[var(--border-subtle)]"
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
            ))
        )}
        <div ref={endRef} />
        </div>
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

          <div className="relative flex flex-col bg-[#1a1b1d] border border-[#2f3133] focus-within:border-[#4a4c4f] rounded-2xl p-3 shadow-none transition-colors">
            {/* Auto-resizing multi-line textarea */}
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={isListening ? 'Listening…' : 'Message HYSA…'}
              className="w-full resize-none overflow-y-auto max-h-44 bg-transparent text-[var(--text-primary)] placeholder-[#8e918f] focus:outline-none text-sm leading-relaxed px-1 py-0.5"
            />

            {/* Bottom action controls */}
            <div className="flex items-center justify-between pt-2 mt-1 border-t border-[#252729]/60">
              {/* Left Action: Paperclip Attachment & Model Selector Dropdown */}
              <div className="flex items-center gap-2">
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
                  className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)] transition-colors"
                  title="Attach files or images"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                  </svg>
                </button>

                {/* Interactive Model Selector Dropdown */}
                <div className="relative" ref={modelMenuRef}>
                  <button
                    type="button"
                    onClick={() => setIsModelMenuOpen(prev => !prev)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--surface-1)] hover:bg-[var(--surface-2)] border border-[var(--border-subtle)] text-xs font-mono font-medium text-[var(--text-primary)] transition cursor-pointer select-none tracking-wide"
                    title="Select AI Model"
                  >
                    <span>{MODEL_LABELS[selectedModel] || 'HYSA 3.5 PRO'}</span>
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      className={`transition-transform duration-150 ${isModelMenuOpen ? 'rotate-180' : ''}`}
                    >
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>

                  {isModelMenuOpen && (
                    <div className="absolute bottom-full mb-2 left-0 w-64 bg-[var(--surface-1)] border border-[var(--border-subtle)] rounded-xl shadow-2xl p-1.5 z-50 flex flex-col gap-1">
                      {MODEL_OPTIONS.map(opt => {
                        const isSelected = selectedModel === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              onSelectModel(opt.id);
                              setIsModelMenuOpen(false);
                            }}
                            className={`px-3 py-2 rounded-lg text-left transition cursor-pointer flex flex-col ${
                              isSelected
                                ? 'bg-[var(--surface-2)] border border-[#37393b] text-white'
                                : 'hover:bg-[#202224] text-neutral-300'
                            }`}
                          >
                            <span className="text-xs font-mono font-medium tracking-wide">{opt.title}</span>
                            <span className="text-[10px] text-neutral-400 mt-0.5">{opt.description}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* YOLO Mode Toggle */}
                <button
                  type="button"
                  onClick={() => onToggleYolo(!yoloMode)}
                  className={`px-2.5 py-1 rounded-lg border text-xs font-mono font-medium transition cursor-pointer select-none ${
                    yoloMode
                      ? 'bg-transparent text-[#e6e6e6] border-[#5a5640]'
                      : 'bg-[var(--surface-1)] text-neutral-400 border-[var(--border-subtle)] hover:text-neutral-200'
                  }`}
                  title={yoloMode ? 'YOLO Mode Active: auto-execute edits' : 'Safe Mode: requires manual approval'}
                >
                  {yoloMode ? '⚡ YOLO: ON' : '🛡️ YOLO: OFF'}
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
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-2)]'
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

// --- Auth helpers ---
type AuthUser = { id: string; email: string; displayName: string };

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'include', headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) }, ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as any)?.error || ('Request failed (' + res.status + ')'));
  return data as T;
}

// --- Main App Export ---

export default function App() {
  const [view, setView] = useState<'chat' | 'landing' | 'privacy' | 'companion'>(() => {
    const h = window.location.hash;
    if (h === '#/chat') return 'chat';
    if (h === '#/privacy') return 'privacy';
    if (h === '#/companion') return 'companion';
    return 'landing';
  });
  const [activeTab, setActiveTab] = useState<'chat' | 'images'>('chat');
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'dark');
  const [selectedModel, setSelectedModel] = useState<HysaModel>(
    () => (localStorage.getItem('hysa_selected_model') as HysaModel) || 'hysa-3.5-pro'
  );

  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authName, setAuthName] = useState('');

  useEffect(() => {
    let mounted = true;
    apiFetch<{ authenticated: boolean; user: AuthUser | null }>('/api/auth/me')
      .then(d => { if (!mounted) return; setAuthUser(d.user || null); setAuthReady(true); })
      .catch(() => { if (!mounted) return; setAuthReady(true); });
    return () => { mounted = false; };
  }, []);
  const [yoloMode, setYoloMode] = useState<boolean>(
    () => localStorage.getItem('hysa_yolo_mode') === 'true'
  );

  // Input state shared for Studio -> Chat prefilling
  const [chatInput, setChatInput] = useState('');

  const userId = authUser?.id || 'local';
  const userScope = userId;
  const sessionsKey = 'hysa_chats_' + userScope;
  const currentSessionKey = 'hysa_current_session_id_' + userScope;

  const loadSessionsForScope = useCallback((scopeKey: string): ChatSession[] => {
    try {
      const saved = localStorage.getItem(scopeKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((s: ChatSession) => ({
            ...s,
            messages: (s.messages || []).filter(m => {
              if (m?.id === 'init') return false;
              if (isGhostContent(m?.content)) return false;
              return true;
            }),
          }));
        }
      }
    } catch {}
    return [{ id: 'session-default', title: 'New Conversation', messages: [], createdAt: Date.now() }];
  }, []);

  // Sessions state with localStorage persistence & ghost message sanitization (scoped per user)
  const [sessions, setSessions] = useState<ChatSession[]>(() => loadSessionsForScope('hysa_chats_guest'));
  const [currentSessionId, setCurrentSessionId] = useState<string>(() => {
    try { return localStorage.getItem('hysa_current_session_id_guest') || 'session-default'; } catch { return 'session-default'; }
  });

  // Reload sessions when account changes (prevents cross-account leakage in same browser)
  useEffect(() => {
    const next = loadSessionsForScope(sessionsKey);
    setSessions(next);
    let nextId = next[0]?.id || 'session-default';
    try { nextId = localStorage.getItem(currentSessionKey) || nextId; } catch {}
    if (!next.some(s => s.id === nextId)) nextId = next[0]?.id || 'session-default';
    setCurrentSessionId(nextId);
  }, [sessionsKey, currentSessionKey, loadSessionsForScope]);

  const [isTyping, setIsTyping] = useState(false);
  
  const [workspace, setWorkspace] = useState<{ path: string; name: string }>({ path: '', name: '' });

  // Initial workspace detection (empty by default)
  useEffect(() => {
    fetch('/api/workspace/current')
      .then(res => res.json())
      .then(data => {
        if (data && data.ok && data.selected && data.path) {
          setWorkspace({ path: data.path, name: data.name });
        } else {
          setWorkspace({ path: '', name: '' });
        }
      })
      .catch(() => {
        setWorkspace({ path: '', name: '' });
      });
  }, []);


  const openAuth = (mode: 'login' | 'register') => { setAuthMode(mode); setAuthError(null); setShowAuthModal(true); };
  const closeAuth = () => { if (!authBusy) { setShowAuthModal(false); setAuthError(null); } };
  const submitAuth = async () => {
    setAuthBusy(true); setAuthError(null);
    try {
      const path = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body = authMode === 'register'
        ? { email: authEmail.trim(), password: authPassword, displayName: authName.trim() }
        : { email: authEmail.trim(), password: authPassword };
      const data = await apiFetch<{ ok: boolean; user: AuthUser }>(path, { method: 'POST', body: JSON.stringify(body) });
      setAuthUser(data.user);
      setShowAuthModal(false);
      setAuthPassword('');
    } catch (e: any) {
      setAuthError(e?.message || 'Authentication failed');
    } finally { setAuthBusy(false); }
  };
  const logout = async () => {
    try { await apiFetch('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) }); } catch {}
    setAuthUser(null);
  };
  const handlePickWorkspace = useCallback(async () => {
    try {
      const desktopApi = (window as any).hysaDesktop;
      let folder: string | null = null;

      // Prefer the native Electron folder dialog when running in the desktop app.
      if (desktopApi && typeof desktopApi.pickFolder === 'function') {
        folder = await desktopApi.pickFolder();
      } else {
        // Browser mode: fall back to the server-side picker (PowerShell dialog in Windows).
        const res = await fetch('/api/workspace/select', { method: 'POST' });
        const data = await res.json();
        folder = data && data.ok && data.path ? data.path : null;
      }

      if (!folder) return;

      // Always commit through the server so the workspace root is validated
      // and process.cwd() is switched server-side.
      const res = await fetch('/api/workspace/set-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: folder }),
      });
      const data = await res.json();
      if (data && data.ok && data.path) {
        setWorkspace({ path: data.path, name: data.name });
      }
    } catch (err) {
      console.error('Failed to select workspace folder:', err);
    }
  }, []);

  // Sync sessions to localStorage (scoped per user)
  useEffect(() => {
    try {
      localStorage.setItem(sessionsKey, JSON.stringify(sessions));
      localStorage.setItem(currentSessionKey, currentSessionId);
    } catch {}
  }, [sessions, sessionsKey, currentSessionKey, currentSessionId]);

  // Model selection persistence
  useEffect(() => {
    try {
      localStorage.setItem('hysa_selected_model', selectedModel);
    } catch {}
  }, [selectedModel]);

  // YOLO Mode persistence
  useEffect(() => {
    try {
      localStorage.setItem('hysa_yolo_mode', String(yoloMode));
    } catch {}
  }, [yoloMode]);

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

  // Hash-based routing (default landing on empty/#/)
  useEffect(() => {
    const handleHash = () => {
      const h = window.location.hash;
      if (h === '#/chat') setView('chat');
      else if (h === '#/privacy') setView('privacy');
      else if (h === '#/companion') setView('companion');
      else setView('landing');
    };
    window.addEventListener('hashchange', handleHash);
    handleHash();
    return () => window.removeEventListener('hashchange', handleHash);
  }, []);

  const navigateToChat = () => {
    window.location.hash = '#/chat';
    setView('chat');
  };

  const navigateToLanding = () => {
    window.location.hash = '#/landing';
    setView('landing');
  };

  const navigateToPrivacy = () => {
    window.location.hash = '#/privacy';
    setView('privacy');
  };

  const navigateToCompanion = () => {
    window.location.hash = '#/companion';
    setView('companion');
  };

  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  };

  const activeSession = sessions.find(s => s.id === currentSessionId) || sessions[0];
  const activeMessages = activeSession?.messages || [];

  const handleNewChat = () => {
    const newSession: ChatSession = {
      id: `session-${Date.now()}`,
      title: 'New Conversation',
      messages: [],
      createdAt: Date.now(),
    };
    setSessions(prev => [newSession, ...prev]);
    setCurrentSessionId(newSession.id);
    setActiveTab('chat');
    setChatInput('');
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

  // Session switch with enforced ghost-message filter: drops any bracket-only
  // artifact message immediately when its session becomes active, and writes
  // the scrubbed sessions back to localStorage via the persistence effect.
  const handleSelectSession = (id: string) => {
    setSessions(prev =>
      prev.map(s =>
        s.id === id
          ? { ...s, messages: (s.messages || []).filter(m => m?.id === 'init' ? false : !isGhostContent(m?.content)) }
          : s
      )
    );
    setCurrentSessionId(id);
    setChatInput('');
  };

  const [resolvingActionIds, setResolvingActionIds] = useState<Set<string>>(new Set());

  const handleResolveAction = async (actionId: string, approved: boolean) => {
    setResolvingActionIds(prev => new Set(prev).add(actionId));
    try {
      const res = await fetch('/api/agent/resolve-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionId, approved }),
      });
      const data = await res.json();
      if (data.ok) {
        setSessions(prev =>
          prev.map(s => ({
            ...s,
            messages: s.messages.map(m =>
              m.pendingAction && m.pendingAction.actionId === actionId
                ? {
                    ...m,
                    pendingAction: {
                      ...m.pendingAction,
                      status: approved ? 'approved' : 'rejected',
                    },
                  }
                : m
            ),
          }))
        );
      }
    } catch (err) {
      console.error('Failed to resolve action:', err);
    } finally {
      setResolvingActionIds(prev => {
        const next = new Set(prev);
        next.delete(actionId);
        return next;
      });
    }
  };

  const planAfterStream = useCallback(async (assistantId: string, task: string) => {
    try {
      const plan = await planAgentTask(task);
      if (!plan.actions || plan.actions.length === 0) return;
      setSessions(prev =>
        prev.map(s => ({
          ...s,
          messages: s.messages.map(m =>
            m.id === assistantId
              ? {
                  ...m,
                  agentPlan: {
                    planId: plan.planId,
                    planHash: plan.planHash,
                    actions: plan.actions,
                    hasBlockedActions: plan.hasBlockedActions,
                    hasExecutableActions: plan.hasExecutableActions,
                  },
                }
              : m
          ),
        }))
      );
    } catch (err) {
      console.error('Failed to plan agent actions:', err);
    }
  }, []);

  const handleExecuteAgentPlan = useCallback(
    async (assistantId: string, planId: string, planHash: string, approvedActionIds: string[], rejectedActionIds: string[]): Promise<AgentActionResult[]> => {
      const res = await executeAgentPlan(planId, planHash, approvedActionIds, rejectedActionIds);
      setSessions(prev =>
        prev.map(s => ({
          ...s,
          messages: s.messages.map(m =>
            m.id === assistantId && m.agentPlan
              ? { ...m, agentPlan: { ...m.agentPlan, results: res.results } }
              : m
          ),
        }))
      );
      return res.results;
    },
    []
  );

  const handleRunMultiStep = useCallback(async (assistantId: string, task: string) => {
    setSessions(prev =>
      prev.map(s => ({
        ...s,
        messages: s.messages.map(m =>
          m.id === assistantId ? { ...m, agentRun: { running: true } } : m
        ),
      }))
    );
    try {
      const result = await runMultiStepTask(task);
      setSessions(prev =>
        prev.map(s => ({
          ...s,
          messages: s.messages.map(m =>
            m.id === assistantId
              ? { ...m, agentRun: { running: false, result } }
              : m
          ),
        }))
      );
    } catch (err) {
      setSessions(prev =>
        prev.map(s => ({
          ...s,
          messages: s.messages.map(m =>
            m.id === assistantId
              ? {
                  ...m,
                  agentRun: {
                    running: false,
                    error: err instanceof Error ? err.message : String(err),
                  },
                }
              : m
          ),
        }))
      );
    }
  }, []);

  const handleSendMessage = async (text: string, files: AttachedFile[]) => {
    if (!text.trim() && files.length === 0) return;

    const hasImage = files.some(f => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(f.name));
    const promptText = text.trim() || (hasImage ? 'Analyze and describe this image directly.' : '');

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: promptText,
      attachments: files.length > 0 ? [...files] : undefined,
    };

    const targetSessionId = currentSessionId;
    const currentMsgs = activeMessages;
    const updatedMessages = [...currentMsgs, userMsg];

    // Compute updated session title if first prompt
    let updatedTitle = activeSession.title;
    if (updatedTitle === 'New Conversation' || !updatedTitle) {
      updatedTitle = generateSessionTitle(promptText);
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
    const initialAssistantMsg: ChatMessage = { id: assistantId, role: 'assistant', content: '', agentTask: promptText };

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
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: updatedMessages.map(m => ({ role: m.role, content: m.content })),
          model: selectedModel,
          mode: selectedModel === 'hysa-3.5-ultra' ? 'ultra' : selectedModel === 'hysa-3.5-pro' ? 'pro' : 'flash',
          yoloMode: yoloMode,
          attachments: files.map(att => {
            const isImg = att.type?.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(att.name || '');
            const rawBase64 = att.base64 || (att.dataUrl && att.dataUrl.includes(',') ? att.dataUrl.split(',')[1] : att.dataUrl) || '';
            return {
              name: att.name,
              type: att.type,
              data: rawBase64,
              dataUrl: att.dataUrl,
              kind: isImg ? 'image' : 'text',
              size: att.size,
            };
          }),
        }),
      });

      if (!res.body) {
        throw new Error('No stream body');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let accumulated = '';
      let sawDone = false;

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
              accumulated = scrubBracketArtifacts(accumulated);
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
            if (data.type === 'agent_step') {
              const stepInfo: AgentStepInfo = {
                step: data.step,
                tool: data.tool,
                args: data.args,
              };
              setSessions(prev =>
                prev.map(s =>
                  s.id === targetSessionId
                    ? {
                        ...s,
                        messages: s.messages.map(m =>
                          m.id === assistantId
                            ? {
                                ...m,
                                agentSteps: [...(m.agentSteps || []), stepInfo],
                              }
                            : m
                        ),
                      }
                    : s
                )
              );
            }
            if (data.type === 'activity') {
              const stepInfo: ActivityStepInfo = {
                step: data.step,
                index: data.index,
                label: data.label,
                status: data.status === 'done' ? 'done' : 'start',
              };
              setSessions(prev =>
                prev.map(s =>
                  s.id === targetSessionId
                    ? {
                        ...s,
                        messages: s.messages.map(m =>
                          m.id === assistantId
                            ? {
                                ...m,
                                activitySteps: upsertActivityStep(m.activitySteps || [], stepInfo),
                              }
                            : m
                        ),
                      }
                    : s
                )
              );
            }
            if (data.type === 'agent_action_pending') {
              const pendingAction: PendingAgentAction = {
                actionId: data.actionId,
                tool: data.tool || 'replace_block',
                path: data.path,
                targetSnippet: data.targetSnippet,
                replacementSnippet: data.replacementSnippet,
                status: 'pending',
              };
              setSessions(prev =>
                prev.map(s =>
                  s.id === targetSessionId
                    ? {
                        ...s,
                        messages: s.messages.map(m =>
                          m.id === assistantId ? { ...m, pendingAction } : m
                        ),
                      }
                    : s
                )
              );
            }
            if (data.type === 'agent_action_resolved') {
              setSessions(prev =>
                prev.map(s =>
                  s.id === targetSessionId
                    ? {
                        ...s,
                        messages: s.messages.map(m =>
                          m.id === assistantId && m.pendingAction
                            ? {
                                ...m,
                                pendingAction: {
                                  ...m.pendingAction,
                                  status: data.status,
                                },
                              }
                            : m
                        ),
                      }
                    : s
                )
              );
            }
            if (data.type === 'stage') {
              
            }
            if (data.type === 'search_start') {
              
            }
            if (data.type === 'done') {
              sawDone = true;
              
              let finalContent = data.fullText || accumulated;
              finalContent = scrubBracketArtifacts(finalContent, { allLines: true });
              const isGhost = isGhostContent(finalContent);
              setSessions(prev =>
                prev.map(s =>
                  s.id === targetSessionId
                    ? {
                        ...s,
                        // If the finished response is STILL a pure bracket ghost
                        // (e.g. fullText came back as "<>"), remove it from state
                        // entirely so it never persists to localStorage.
                        messages: isGhost
                          ? s.messages.filter(m => m.id !== assistantId)
                          : s.messages.map(m =>
                              m.id === assistantId
                                ? {
                                    ...m,
                                    content: finalContent,
                                    activitySteps: (m.activitySteps || []).map(st =>
                                      st.status === 'start' ? { ...st, status: 'done' as const } : st
                                    ),
                                  }
                                : m
                            ),
                      }
                    : s
                )
              );
              if (!isGhost) {
                void planAfterStream(assistantId, promptText);
              }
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

  // Privacy policy view
  if (view === 'privacy') {
    return <PrivacyPolicy onBack={navigateToLanding} />;
  }

  // Nagham companion view
  if (view === 'companion') {
    return (
      <div dir="rtl" className="h-[100dvh]">
        <NaghamCompanion onBack={navigateToChat} />
      </div>
    );
  }

  // Landing (default)
  if (view === 'landing') {
    return <LandingPage onEnterChat={navigateToChat} theme={theme} toggleTheme={toggleTheme} />;
  }

  // Modern Tier-1 Application Workspace
  return (
    <ErrorBoundary>
      <div className="flex h-screen w-screen overflow-hidden bg-[var(--app-bg)] text-[var(--text-primary)]">
        {/* Sidebar */}
        <Sidebar
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={() => setIsSidebarCollapsed(o => !o)}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          sessions={sessions}
          currentSessionId={currentSessionId}
          onSelectSession={handleSelectSession}
          onNewChat={handleNewChat}
          onDeleteSession={handleDeleteSession}
          onOpenSettings={() => setIsSettingsOpen(true)}
          onOpenCompanion={navigateToCompanion}
          workspace={workspace}
          onPickWorkspace={handlePickWorkspace}
          authUser={authUser}
          onSignIn={() => openAuth('login')}
          onSignOut={logout}
        />

        {/* Main Content Area */}
        {activeTab === 'images' ? (
          <ImagesStudioView
            onUsePrompt={handleUseStudioPrompt}
            theme={theme}
            toggleTheme={toggleTheme}
          />
        ) : (
          <MainChatArea
            messages={activeMessages}
            onSendMessage={handleSendMessage}
            isTyping={isTyping}
            sessionTitle={activeSession?.title || 'HYSA Chat'}
            theme={theme}
            toggleTheme={toggleTheme}
            input={chatInput}
            setInput={setChatInput}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            onResolveAction={handleResolveAction}
            resolvingActionIds={resolvingActionIds}
            onExecuteAgentPlan={handleExecuteAgentPlan}
            onRunMultiStep={handleRunMultiStep}
            yoloMode={yoloMode}
            onToggleYolo={setYoloMode}
            workspace={workspace}
            onPickWorkspace={handlePickWorkspace}
          />
        )}

        {/* Pinned Settings Panel Dialog */}
              {isSettingsOpen && (
        <SettingsPanel
          userId={userId}
          theme={theme}
          setTheme={setTheme}
          onClose={() => setIsSettingsOpen(false)}
          onClearAllChats={() => {
            localStorage.removeItem(sessionsKey);
            localStorage.removeItem(currentSessionKey);
            const fresh = [{ id: 'session-default', title: 'New Conversation', messages: [], createdAt: Date.now() }];
            setSessions(fresh);
            setCurrentSessionId('session-default');
          }}
        />
      )}

      {showAuthModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.45)', padding: 16 }} onClick={closeAuth}>
          <div style={{ width: '100%', maxWidth: 420, background: 'var(--background)', color: 'var(--foreground)', border: '1px solid var(--border)', borderRadius: 18, boxShadow: '0 20px 60px rgba(0,0,0,0.25)', padding: 24 }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>{authMode === 'register' ? 'Create account' : 'Sign in'}</h2>
                <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--muted-foreground)' }}>{authMode === 'register' ? 'Your memory and chats stay private to this account.' : 'Sign in to keep your memory and chats on this account.'}</p>
              </div>
              <button onClick={closeAuth} style={{ background: 'transparent', border: 'none', color: 'var(--muted-foreground)', cursor: 'pointer', padding: 4, fontSize: 18, lineHeight: 1 }}>?</button>
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
              <button onClick={() => setAuthMode('login')} style={{ flex: 1, padding: '9px 10px', borderRadius: 10, border: '1px solid var(--border)', background: authMode === 'login' ? 'var(--accent)' : 'transparent', color: 'var(--foreground)', cursor: 'pointer', fontSize: 13 }}>Sign in</button>
              <button onClick={() => setAuthMode('register')} style={{ flex: 1, padding: '9px 10px', borderRadius: 10, border: '1px solid var(--border)', background: authMode === 'register' ? 'var(--accent)' : 'transparent', color: 'var(--foreground)', cursor: 'pointer', fontSize: 13 }}>Sign up</button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {authMode === 'register' && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, color: 'var(--muted-foreground)' }}>
                  Display name
                  <input value={authName} onChange={e => setAuthName(e.target.value)} placeholder="Your name" style={{ background: 'var(--background)', color: 'var(--foreground)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', fontSize: 13, outline: 'none' }} />
                </label>
              )}
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, color: 'var(--muted-foreground)' }}>
                Email
                <input type="email" value={authEmail} onChange={e => setAuthEmail(e.target.value)} placeholder="you@example.com" style={{ background: 'var(--background)', color: 'var(--foreground)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', fontSize: 13, outline: 'none' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, color: 'var(--muted-foreground)' }}>
                Password
                <input type="password" value={authPassword} onChange={e => setAuthPassword(e.target.value)} placeholder={authMode === 'register' ? 'At least 8 characters' : 'Your password'} style={{ background: 'var(--background)', color: 'var(--foreground)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', fontSize: 13, outline: 'none' }} />
              </label>
            </div>

            {authError && <div style={{ marginTop: 12, fontSize: 12, color: '#dc2626' }}>{authError}</div>}

            <div style={{ display: 'flex', gap: 10, marginTop: 18, justifyContent: 'flex-end' }}>
              <button onClick={closeAuth} disabled={authBusy} style={{ padding: '9px 14px', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent', color: 'var(--foreground)', fontSize: 13, cursor: 'pointer' }}>Cancel</button>
              <button onClick={() => void submitAuth()} disabled={authBusy || !authEmail.trim() || !authPassword} style={{ padding: '9px 14px', borderRadius: 10, border: '1px solid var(--foreground)', background: 'var(--foreground)', color: 'var(--background)', fontSize: 13, cursor: 'pointer', opacity: (authBusy || !authEmail.trim() || !authPassword) ? 0.6 : 1 }}>
                {authBusy ? 'Please wait?' : (authMode === 'register' ? 'Create account' : 'Sign in')}
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </ErrorBoundary>
  );
}