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

function Dropdown({ options, value, onChange }: { options: string[]; value: string; onChange: (v: string) => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setIsOpen(false);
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

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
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

function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="settings-section-card">
      <h4 className="settings-section-title">{title}</h4>
      {children}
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
                    className="memory-edit-input"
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
          className="memory-add-input"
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
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content modal-content-settings" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <span className="modal-title">Settings</span>
          <button className="modal-close" onClick={onClose}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
          </button>
        </div>

        <div className="settings-tabs">
          <button className={`settings-tab${tab === 'ai' ? ' active' : ''}`} onClick={() => setTab('ai')}>AI Behavior</button>
          <button className={`settings-tab${tab === 'memory' ? ' active' : ''}`} onClick={() => setTab('memory')}>Memory</button>
          <button className={`settings-tab${tab === 'appearance' ? ' active' : ''}`} onClick={() => setTab('appearance')}>Appearance</button>
          <button className={`settings-tab${tab === 'advanced' ? ' active' : ''}`} onClick={() => setTab('advanced')}>Advanced</button>
        </div>

        <div className="modal-body">
{tab === 'ai' && (
                <>
                  <SectionCard title="AI Behavior & Personality">
                    <div className="settings-field">
                      <label>Verbosity Level</label>
                      <Dropdown options={VERBOSITY_OPTIONS as unknown as string[]} value={prefs.verbosity} onChange={v => update({ verbosity: v as VerbosityLevel })} />
                      <p className="settings-hint">How detailed HYSA's default responses should be.</p>
                    </div>
                    <div className="settings-field">
                      <label>AI Tone</label>
                      <Dropdown options={TONE_OPTIONS as unknown as string[]} value={prefs.tone} onChange={v => update({ tone: v as AiTone })} />
                      <p className="settings-hint">The personality and style of HYSA's responses.</p>
                    </div>
                    <div className="settings-field">
                      <label>Context Window</label>
                      <Dropdown options={CONTEXT_OPTIONS as unknown as string[]} value={prefs.contextWindow} onChange={v => update({ contextWindow: v as ContextWindow })} />
                      <p className="settings-hint">How much conversation history HYSA remembers.</p>
                    </div>
                  </SectionCard>
                </>
              )}

          {tab === 'memory' && (
            <SectionCard title="Memory & Privacy">
              <div className="settings-field settings-row">
                <div>
                  <label>Auto-Memory</label>
                  <p className="settings-hint">Automatically extract preferences from your chat messages.</p>
                </div>
                <Toggle checked={prefs.autoMemory} onChange={v => update({ autoMemory: v })} label="Auto-Memory" />
              </div>
              <MemorySection userId={userId} />
            </SectionCard>
          )}

          {tab === 'appearance' && (
            <>
              <SectionCard title="Appearance & Interface">
                <div className="settings-field">
                  <label>Theme</label>
                  <Dropdown options={THEME_OPTIONS} value={prefs.theme} onChange={handleTheme} />
                  <p className="settings-hint">Editor color scheme. System Default follows your OS.</p>
                </div>
                <div className="settings-field">
                  <label>Interface Language</label>
                  <div className="language-selector">
                    {LANGUAGE_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        className={`language-btn${prefs.language === opt.value ? ' active' : ''}`}
                        onClick={() => update({ language: opt.value as LanguageChoice })}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.5rem',
                          padding: '0.5rem 1rem',
                          borderRadius: '6px',
                          border: '1px solid #37393b',
                          background: prefs.language === opt.value ? '#2d3035' : 'transparent',
                          color: '#e3e3e3',
                          cursor: 'pointer',
                          transition: 'all 0.2s ease',
                        }}
                      >
                        {opt.rtl ? (
                          <div style={{ direction: 'rtl', whiteSpace: 'normal' }}>
                            {opt.label}
                          </div>
                        ) : (
                          opt.label
                        )}
                      </button>
                    ))}
                  </div>
                  <p className="settings-hint">Interface language preference</p>
                </div>
                <div className="settings-field">
                  <label>Message Font Size</label>
                  <Dropdown options={FONT_SIZE_OPTIONS as unknown as string[]} value={prefs.fontSize} onChange={v => update({ fontSize: v as FontSize })} />
                </div>
                <div className="settings-field">
                  <label>Code Block Theme</label>
                  <Dropdown options={CODE_THEME_OPTIONS as unknown as string[]} value={prefs.codeTheme} onChange={v => update({ codeTheme: v as CodeTheme })} />
                </div>
              </SectionCard>
            </>
          )}

          {tab === 'advanced' && (
            <>
              <SectionCard title="Advanced / Developer Settings">
                <div className="settings-field">
                  <div className="settings-row">
                    <div>
                      <label>Custom System Prompt</label>
                      <p className="settings-hint">A persistent system-level instruction override.</p>
                    </div>
                    <Toggle checked={prefs.systemPromptEnabled} onChange={v => update({ systemPromptEnabled: v })} label="Enable custom system prompt" />
                  </div>
                  <textarea
                    className="settings-textarea"
                    placeholder="e.g. Always respond in a formal tone and cite sources..."
                    value={prefs.customSystemPrompt}
                    onChange={e => update({ customSystemPrompt: e.target.value })}
                    rows={5}
                    disabled={!prefs.systemPromptEnabled}
                  />
                </div>
                <div className="settings-field settings-row">
                  <div>
                    <label>Web Search</label>
                    <p className="settings-hint">Allow HYSA to use web search when needed.</p>
                  </div>
                  <Toggle checked={prefs.searchEnabled} onChange={v => update({ searchEnabled: v })} label="Web Search" />
                </div>
              </SectionCard>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
