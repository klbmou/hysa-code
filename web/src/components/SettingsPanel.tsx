import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { MemoryManager } from '../utils/MemoryManager.js';
import type { MemoryFact } from '../utils/MemoryManager.js';
import {
  PREFERENCE_DEFAULTS,
  fetchPreferences,
  savePreferences,
} from '../lib/preferences.js';
import type {
  UserPreferences,
  VerbosityLevel,
  AiTone,
  ContextWindow,
  FontSize,
  CodeTheme,
  LanguageChoice,
} from '../lib/preferences.js';

type SettingsTab = 'ai' | 'memory' | 'appearance' | 'advanced' | 'language';

interface LanguageOption {
  value: string;
  label: string;
  rtl: boolean;
}

interface SettingsPanelProps {
  userId: string;
  theme: string;
  setTheme: (t: string) => void;
  onClose: () => void;
}

const VERBOSITY_OPTIONS: VerbosityLevel[] = ['Concise', 'Balanced', 'Detailed'];
const TONE_OPTIONS: AiTone[] = ['Professional', 'Friendly / Supportive', 'Witty / Humorous', 'Academic'];
const CONTEXT_OPTIONS: ContextWindow[] = ['Last 5', 'Last 10', 'Full Context'];
const FONT_SIZE_OPTIONS: FontSize[] = ['Small', 'Medium', 'Large'];
const CODE_THEME_OPTIONS: CodeTheme[] = ['Dracula', 'GitHub Dark', 'One Dark'];
const THEME_OPTIONS = ['Light', 'Dark', 'System Default'];

const LANGUAGE_OPTIONS = [
  { value: 'en', label: 'English', rtl: false },
  { value: 'ar', label: 'العربية', rtl: true },
  { value: 'fr', label: 'Français', rtl: false },
] as LanguageOption[];

const PROVIDER_OPTIONS = ['OpenRouter', 'Gemini', 'Groq', 'DeepSeek', 'Ollama'];
const MODEL_OPTIONS = ['Dolphin 3', 'Llama 3', 'Gemma', 'Mistral', 'Mixtral'];

function Dropdown({
  options,
  value,
  onChange,
}: {
  options: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  return (
    <div className={`relative custom-dropdown${isOpen ? ' open' : ''}`} ref={ref}>
      <div
        className="w-full flex items-center justify-between px-4 py-2.5 rounded-xl bg-[#131314] border border-[#37393b] text-white text-sm cursor-pointer hover:border-[#4f46e5]/70 focus:border-[#4f46e5] transition-colors select-none custom-dropdown-selected"
        onClick={() => setIsOpen(o => !o)}
      >
        <span>{value}</span>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className={`transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </div>
      {isOpen && (
        <div className="absolute top-full left-0 right-0 mt-1.5 z-50 bg-[#1e1f20] border border-[#2d2f31] rounded-xl shadow-2xl overflow-hidden py-1 max-h-56 overflow-y-auto custom-dropdown-options">
          {options.map(opt => (
            <div
              key={opt}
              className={`px-4 py-2.5 text-sm cursor-pointer transition-colors custom-dropdown-option ${
                opt === value
                  ? 'bg-[#282a2c] text-white font-medium active'
                  : 'text-[#e3e3e3] hover:bg-[#252729]'
              }`}
              onClick={() => {
                onChange(opt);
                setIsOpen(false);
              }}
            >
              {opt}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`toggle-switch${checked ? ' on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-knob" />
    </button>
  );
}

function SectionCard({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-[#18191a] border border-[#2d2f31] rounded-2xl p-6 space-y-5 settings-section-card shadow-sm">
      <h4 className="text-[11px] font-semibold text-[#9aa0a6] uppercase tracking-wider pb-3 border-b border-[#2d2f31]/60 settings-section-title">
        {title}
      </h4>
      <div className="space-y-5">{children}</div>
    </div>
  );
}

function MemorySection({ userId }: { userId: string }) {
  const memory = useMemo(() => MemoryManager.bind(userId), [userId]);
  const [facts, setFacts] = useState<MemoryFact[]>(memory.getMemories());
  const [draft, setDraft] = useState('');
  const [editIndex, setEditIndex] = useState<number | null>(null);
  const [editValue, setEditValue] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const refresh = useCallback(() => {
    const next = memory.getMemories();
    setFacts(next);
    void savePreferences(userId, { memoryFacts: next });
  }, [memory, userId]);

  const handleAdd = () => {
    if (!draft.trim()) return;
    memory.addCustomFact(draft);
    setDraft('');
    refresh();
  };

  const startEdit = (index: number, current: string) => {
    setEditIndex(index);
    setEditValue(current);
  };

  const commitEdit = (index: number) => {
    if (editValue.trim()) memory.updateMemory(index, editValue);
    setEditIndex(null);
    setEditValue('');
    refresh();
  };

  const handleDelete = (index: number) => {
    memory.deleteMemory(index);
    refresh();
  };

  const handleClearAll = () => {
    memory.saveMemories([]);
    setConfirmClear(false);
    refresh();
  };

  const downloadJson = () => {
    const blob = new Blob([JSON.stringify(facts, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hysa-memory-${userId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const contextPreview = memory.getSystemContextString();

  return (
    <div className="memory-section">
      <div className="settings-field">
        <label>Long-Term Memory Facts</label>
        <p className="settings-hint">
          These facts are scoped to your account and persist across sessions, so HYSA remembers your preferences.
        </p>
      </div>

      {facts.length === 0 && (
        <div className="memory-empty">No saved facts yet. Add one below, or tell HYSA about yourself in chat and it will be captured automatically.</div>
      )}

      {facts.length > 0 && (
        <ul className="memory-list">
          {facts.map((fact, index) => (
            <li key={`${fact.createdAt}-${index}`} className="memory-item">
              {editIndex === index ? (
                <div className="memory-edit">
                  <input
                    type="text"
                    className="flex-1 bg-[#131314] border border-[#37393b] text-[#e3e3e3] rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-[#444746] memory-edit-input"
                    value={editValue}
                    onChange={e => setEditValue(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') commitEdit(index); if (e.key === 'Escape') setEditIndex(null); }}
                    autoFocus
                  />
                  <div className="memory-edit-actions">
                    <button className="memory-btn memory-btn-primary" onClick={() => commitEdit(index)}>Save</button>
                    <button className="memory-btn" onClick={() => setEditIndex(null)}>Cancel</button>
                  </div>
                </div>
              ) : (
                <>
                  <span className="memory-fact">{fact.fact}</span>
                  <div className="memory-actions">
                    <button className="memory-btn" onClick={() => startEdit(index, fact.fact)}>Edit</button>
                    <button className="memory-btn memory-btn-danger" onClick={() => handleDelete(index)}>Delete</button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="memory-add">
        <input
          type="text"
          className="flex-1 bg-[#131314] border border-[#37393b] text-[#e3e3e3] rounded-lg px-3 py-2 text-sm placeholder-[#9aa0a6]/50 focus:outline-none focus:border-[#444746] memory-add-input"
          placeholder="Add a memory fact... (e.g. I prefer dark theme)"
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') handleAdd(); }}
        />
        <button className="memory-btn memory-btn-primary" onClick={handleAdd} disabled={!draft.trim()}>Add</button>
      </div>

      {facts.length > 0 && (
        <div className="memory-context">
          <span className="settings-hint">Context sent to AI:</span>
          <code className="memory-context-code">{contextPreview}</code>
        </div>
      )}

      <div className="memory-tools">
        <button className="memory-btn" onClick={downloadJson} disabled={facts.length === 0}>Export</button>
        {confirmClear ? (
          <span className="memory-clear-confirm">
            <button className="memory-btn memory-btn-danger" onClick={handleClearAll}>Confirm clear all</button>
            <button className="memory-btn" onClick={() => setConfirmClear(false)}>Cancel</button>
          </span>
        ) : (
          <button className="memory-btn memory-btn-danger" onClick={() => setConfirmClear(true)} disabled={facts.length === 0}>Clear all memory</button>
        )}
      </div>
    </div>
  );
}

export default function SettingsPanel({ userId, theme, setTheme, onClose }: SettingsPanelProps) {
  const [tab, setTab] = useState<SettingsTab>('ai');
  const [prefs, setPrefs] = useState<UserPreferences>(PREFERENCE_DEFAULTS);

  useEffect(() => {
    let mounted = true;
    void fetchPreferences(userId).then(loaded => {
      if (!mounted || !loaded) return;
      setPrefs(loaded);
      if (loaded.theme && loaded.theme !== theme && loaded.theme !== 'System Default') {
        setTheme(loaded.theme.toLowerCase());
      }
    });
    return () => { mounted = false; };
  }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = useCallback((patch: Partial<UserPreferences>) => {
    setPrefs(prev => {
      const next = { ...prev, ...patch };
      void savePreferences(userId, patch);
      return next;
    });
  }, [userId]);

  const handleTheme = (v: string) => {
    // Map "System Default" to a concrete scheme
    const concrete = v === 'System Default'
      ? (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : v.toLowerCase();
    setTheme(concrete);
    setPrefs(prev => {
      const next = { ...prev, theme: v };
      void savePreferences(userId, { theme: v });
      return next;
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md p-4 overflow-hidden modal-overlay"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-4xl h-[80vh] max-h-[750px] bg-[#1e1f20] border border-[#2d2f31] text-[#e3e3e3] rounded-2xl shadow-2xl flex flex-col md:flex-row overflow-hidden modal-content modal-content-settings"
        onClick={e => e.stopPropagation()}
      >
        {/* Left Navigation Sidebar */}
        <aside className="w-60 bg-[#171819] border-r border-[#2d2f31] p-5 flex flex-col justify-between select-none flex-shrink-0">
          <div>
            {/* Modal Title Header */}
            <div className="flex items-center gap-2.5 mb-6 px-1">
              <div className="w-8 h-8 rounded-xl bg-[#282a2c] flex items-center justify-center text-white border border-[#37393b]">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
              </div>
              <h2 className="text-base font-semibold text-white tracking-wide">Settings</h2>
            </div>

            {/* Vertical Tab Navigation */}
            <nav className="space-y-1.5" aria-label="Settings Categories">
              <button
                type="button"
                onClick={() => setTab('ai')}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm transition-all text-left cursor-pointer ${
                  tab === 'ai'
                    ? 'bg-[#282a2c] text-white font-medium border border-[#37393b]/60 shadow-sm'
                    : 'text-neutral-400 hover:text-neutral-200 hover:bg-[#202224] border border-transparent'
                }`}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="flex-shrink-0">
                  <path d="M12 2a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2 2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" />
                  <rect x="4" y="8" width="16" height="12" rx="2" />
                  <circle cx="9" cy="13" r="1.5" fill="currentColor" />
                  <circle cx="15" cy="13" r="1.5" fill="currentColor" />
                  <path d="M10 17h4" />
                </svg>
                <span>AI Behavior</span>
              </button>

              <button
                type="button"
                onClick={() => setTab('memory')}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm transition-all text-left cursor-pointer ${
                  tab === 'memory'
                    ? 'bg-[#282a2c] text-white font-medium border border-[#37393b]/60 shadow-sm'
                    : 'text-neutral-400 hover:text-neutral-200 hover:bg-[#202224] border border-transparent'
                }`}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="flex-shrink-0">
                  <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                  <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
                  <line x1="12" y1="22.08" x2="12" y2="12" />
                </svg>
                <span>Memory</span>
              </button>

              <button
                type="button"
                onClick={() => setTab('appearance')}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm transition-all text-left cursor-pointer ${
                  tab === 'appearance'
                    ? 'bg-[#282a2c] text-white font-medium border border-[#37393b]/60 shadow-sm'
                    : 'text-neutral-400 hover:text-neutral-200 hover:bg-[#202224] border border-transparent'
                }`}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="flex-shrink-0">
                  <circle cx="12" cy="12" r="5" />
                  <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
                </svg>
                <span>Appearance</span>
              </button>

              <button
                type="button"
                onClick={() => setTab('advanced')}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm transition-all text-left cursor-pointer ${
                  tab === 'advanced'
                    ? 'bg-[#282a2c] text-white font-medium border border-[#37393b]/60 shadow-sm'
                    : 'text-neutral-400 hover:text-neutral-200 hover:bg-[#202224] border border-transparent'
                }`}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="flex-shrink-0">
                  <polyline points="4 17 10 11 4 5" />
                  <line x1="12" y1="19" x2="20" y2="19" />
                </svg>
                <span>Advanced</span>
              </button>
            </nav>
          </div>

          {/* Sidebar Footer */}
          <div className="pt-4 border-t border-[#2d2f31]/60 px-1 text-xs text-[#9aa0a6] flex items-center justify-between">
            <span className="font-mono text-[11px]">HYSA v1.1</span>
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 text-[10px] font-medium border border-emerald-500/20">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              Connected
            </span>
          </div>
        </aside>

        {/* Right Content Area */}
        <main className="flex-1 p-8 overflow-y-auto bg-[#1e1f20] space-y-6 settings-content-area flex flex-col">
          {/* Category Header */}
          <div className="flex items-start justify-between pb-6 border-b border-[#2d2f31]/60 flex-shrink-0">
            <div>
              <h3 className="text-xl font-bold text-white tracking-tight">
                {tab === 'ai' && 'AI Behavior & Personality'}
                {tab === 'memory' && 'Memory & Knowledge'}
                {tab === 'appearance' && 'Appearance & Interface'}
                {tab === 'advanced' && 'Advanced Developer Settings'}
              </h3>
              <p className="text-xs text-[#9aa0a6] mt-1">
                {tab === 'ai' && 'Configure response verbosity, conversational tone, and context history.'}
                {tab === 'memory' && 'Manage persistent facts that HYSA remembers across chat sessions.'}
                {tab === 'appearance' && 'Personalize theme schemes, interface language, and code typography.'}
                {tab === 'advanced' && 'Persistent system prompt overrides and search capabilities.'}
              </p>
            </div>
            <button
              onClick={onClose}
              className="p-2 rounded-xl text-[#9aa0a6] hover:text-white hover:bg-[#282a2c] transition-colors"
              title="Close Settings"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          {/* Section Body */}
          <div className="flex-1 space-y-6">
            {tab === 'ai' && (
              <SectionCard title="Response Preferences">
                <div>
                  <label className="text-sm font-medium text-white block mb-1">
                    Verbosity Level
                  </label>
                  <Dropdown
                    options={VERBOSITY_OPTIONS as unknown as string[]}
                    value={prefs.verbosity}
                    onChange={v => update({ verbosity: v as VerbosityLevel })}
                  />
                  <p className="text-xs text-[#9aa0a6] mt-1.5">
                    How concise or detailed HYSA's default answers should be.
                  </p>
                </div>

                <div>
                  <label className="text-sm font-medium text-white block mb-1">
                    AI Tone
                  </label>
                  <Dropdown
                    options={TONE_OPTIONS as unknown as string[]}
                    value={prefs.tone}
                    onChange={v => update({ tone: v as AiTone })}
                  />
                  <p className="text-xs text-[#9aa0a6] mt-1.5">
                    The conversational personality and style of generated responses.
                  </p>
                </div>

                <div>
                  <label className="text-sm font-medium text-white block mb-1">
                    Context Window
                  </label>
                  <Dropdown
                    options={CONTEXT_OPTIONS as unknown as string[]}
                    value={prefs.contextWindow}
                    onChange={v => update({ contextWindow: v as ContextWindow })}
                  />
                  <p className="text-xs text-[#9aa0a6] mt-1.5">
                    How much preceding conversation history is retained in context.
                  </p>
                </div>
              </SectionCard>
            )}

            {tab === 'memory' && (
              <SectionCard title="Long-Term Memory">
                <div className="flex items-center justify-between pb-3 border-b border-[#2d2f31]/60">
                  <div>
                    <label className="text-sm font-medium text-white block">
                      Auto-Memory Extraction
                    </label>
                    <p className="text-xs text-[#9aa0a6] mt-0.5">
                      Automatically learn preferences and project facts from your chat messages.
                    </p>
                  </div>
                  <Toggle
                    checked={prefs.autoMemory}
                    onChange={v => update({ autoMemory: v })}
                    label="Auto-Memory"
                  />
                </div>
                <MemorySection userId={userId} />
              </SectionCard>
            )}

            {tab === 'appearance' && (
              <SectionCard title="Theme & Typography">
                <div>
                  <label className="text-sm font-medium text-white block mb-1">
                    Theme Scheme
                  </label>
                  <Dropdown
                    options={THEME_OPTIONS}
                    value={prefs.theme}
                    onChange={handleTheme}
                  />
                  <p className="text-xs text-[#9aa0a6] mt-1.5">
                    Interface color scheme. System Default automatically follows your OS setting.
                  </p>
                </div>

                <div>
                  <label className="text-sm font-medium text-white block mb-1.5">
                    Interface Language
                  </label>
                  <div className="flex items-center gap-2">
                    {LANGUAGE_OPTIONS.map(opt => {
                      const isActive = prefs.language === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          className={`px-4 py-2 rounded-xl text-sm font-medium border transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-[#282a2c] text-white border-[#37393b] shadow-sm'
                              : 'bg-[#131314] text-[#9aa0a6] border-[#37393b] hover:text-white hover:bg-[#202224]'
                          }`}
                          onClick={() => update({ language: opt.value as LanguageChoice })}
                        >
                          <span dir={opt.rtl ? 'rtl' : 'ltr'}>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-xs text-[#9aa0a6] mt-1.5">
                    Select your preferred language with full RTL support.
                  </p>
                </div>

                <div>
                  <label className="text-sm font-medium text-white block mb-1">
                    Message Font Size
                  </label>
                  <Dropdown
                    options={FONT_SIZE_OPTIONS as unknown as string[]}
                    value={prefs.fontSize}
                    onChange={v => update({ fontSize: v as FontSize })}
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-white block mb-1">
                    Code Block Theme
                  </label>
                  <Dropdown
                    options={CODE_THEME_OPTIONS as unknown as string[]}
                    value={prefs.codeTheme}
                    onChange={v => update({ codeTheme: v as CodeTheme })}
                  />
                </div>
              </SectionCard>
            )}

            {tab === 'advanced' && (
              <SectionCard title="Developer Overrides">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <label className="text-sm font-medium text-white block">
                        Custom System Prompt
                      </label>
                      <p className="text-xs text-[#9aa0a6] mt-0.5">
                        Inject persistent custom system instructions into every AI session.
                      </p>
                    </div>
                    <Toggle
                      checked={prefs.systemPromptEnabled}
                      onChange={v => update({ systemPromptEnabled: v })}
                      label="Enable custom system prompt"
                    />
                  </div>
                  <textarea
                    className="w-full bg-[#131314] border border-[#37393b] text-white rounded-xl p-4 text-sm font-mono placeholder-[#9aa0a6]/50 focus:outline-none focus:border-[#4f46e5] disabled:opacity-40 disabled:cursor-not-allowed transition-colors settings-textarea"
                    placeholder="e.g. Always write clean TypeScript code with comments, avoid any assumptions, and cite sources..."
                    value={prefs.customSystemPrompt}
                    onChange={e => update({ customSystemPrompt: e.target.value })}
                    rows={5}
                    disabled={!prefs.systemPromptEnabled}
                  />
                </div>

                <div className="flex items-center justify-between pt-3 border-t border-[#2d2f31]/60">
                  <div>
                    <label className="text-sm font-medium text-white block">
                      Live Web Search
                    </label>
                    <p className="text-xs text-[#9aa0a6] mt-0.5">
                      Allow HYSA to search the web for up-to-date documentation and code samples.
                    </p>
                  </div>
                  <Toggle
                    checked={prefs.searchEnabled}
                    onChange={v => update({ searchEnabled: v })}
                    label="Web Search"
                  />
                </div>
              </SectionCard>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
