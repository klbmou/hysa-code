import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { MemoryManager } from '../utils/MemoryManager.js';
import type { MemoryFact } from '../utils/MemoryManager.js';

type ServerMemory = { enabled: boolean; facts: string[]; recentTopic: string | null; updatedAt: string };
async function memApi<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: 'include', headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) }, ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as any)?.error || ('Request failed (' + res.status + ')'));
  return data as T;
}
import {
  PREFERENCE_DEFAULTS,
  fetchPreferences,
  savePreferences,
} from '../lib/preferences.js';
import type {
  UserPreferences,
  VerbosityLevel,
  AiTone,
  LanguageChoice,
} from '../lib/preferences.js';

type SettingsTab = 'general' | 'personalization' | 'memory' | 'data';

interface SettingsPanelProps {
  userId: string;
  theme: string;
  setTheme: (t: string) => void;
  onClose: () => void;
  onClearAllChats?: () => void;
}

const RESPONSE_LENGTHS: VerbosityLevel[] = ['Concise', 'Balanced', 'Detailed'];
const TONE_OPTIONS: AiTone[] = ['Professional', 'Friendly / Supportive', 'Witty / Humorous', 'Academic'];
const LANGUAGE_OPTIONS: { value: LanguageChoice; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'ar', label: 'العربية' },
  { value: 'fr', label: 'Français' },
];

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      style={{
        width: 40, height: 22, borderRadius: 999, border: '1px solid var(--border)',
        background: checked ? 'var(--foreground)' : 'var(--muted)',
        padding: 2, display: 'inline-flex', alignItems: 'center', cursor: 'pointer', transition: 'all .15s', flexShrink: 0,
      }}
    >
      <span style={{
        width: 16, height: 16, borderRadius: 999,
        background: checked ? 'var(--background)' : 'var(--muted-foreground)',
        transform: checked ? 'translateX(18px)' : 'translateX(0)',
        transition: 'transform .15s',
      }} />
    </button>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, padding: '14px 0', borderBottom: '1px solid var(--border)' }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 14, color: 'var(--foreground)', fontWeight: 500 }}>{label}</div>
        {hint && <div style={{ fontSize: 12, color: 'var(--muted-foreground)', marginTop: 4, lineHeight: 1.5 }}>{hint}</div>}
      </div>
      <div style={{ flexShrink: 0 }}>{children}</div>
    </div>
  );
}

function SelectBox({ value, options, onChange }: { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      style={{
        background: 'var(--background)', color: 'var(--foreground)', border: '1px solid var(--border)',
        borderRadius: 10, padding: '8px 12px', fontSize: 13, outline: 'none', minWidth: 160, cursor: 'pointer',
      }}
    >
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 style={{ fontSize: 13, fontWeight: 600, color: 'var(--foreground)', margin: '0 0 4px' }}>{children}</h3>;
}

export default function SettingsPanel({ userId, theme, setTheme, onClose, onClearAllChats }: SettingsPanelProps) {
  const [tab, setTab] = useState<SettingsTab>('general');
  const [prefs, setPrefs] = useState<UserPreferences>(PREFERENCE_DEFAULTS);
  const [displayName, setDisplayName] = useState(() => localStorage.getItem('hysa_display_name') || '');
  const [enterToSend, setEnterToSend] = useState(() => localStorage.getItem('hysa_enter_to_send') !== 'false');
  const [confirmClearChats, setConfirmClearChats] = useState(false);
  const [confirmClearMemory, setConfirmClearMemory] = useState(false);

  const memory = useMemo(() => MemoryManager.bind(userId), [userId]);
  const [facts, setFacts] = useState<MemoryFact[]>(memory.getMemories());
  const [serverMemory, setServerMemory] = useState<ServerMemory | null>(null);
  const [memBusy, setMemBusy] = useState(false);

  useEffect(() => {
    let mounted = true;
    void memApi<ServerMemory>('/api/memory').then(m => { if (mounted) setServerMemory(m); }).catch(() => {});
    void fetchPreferences(userId).then(loaded => {
      if (!mounted || !loaded) return;
      setPrefs(loaded);
      if (loaded.theme && loaded.theme !== 'System Default') {
        const t = loaded.theme.toLowerCase();
        if ((t === 'dark' || t === 'light') && t !== theme) setTheme(t);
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
    const concrete = v === 'dark' ? 'dark' : 'light';
    setTheme(concrete);
    update({ theme: concrete === 'dark' ? 'Dark' : 'Light' });
  };

  const saveDisplayName = (v: string) => {
    setDisplayName(v);
    localStorage.setItem('hysa_display_name', v);
  };

  const toggleEnterToSend = (v: boolean) => {
    setEnterToSend(v);
    localStorage.setItem('hysa_enter_to_send', String(v));
  };

  const refreshMemory = useCallback(() => {
    const next = memory.getMemories();
    setFacts(next);
    void savePreferences(userId, { memoryFacts: next });
  }, [memory, userId]);

  const clearMemory = () => {
    memory.saveMemories([]);
    setConfirmClearMemory(false);
    refreshMemory();
  };

  const exportConversations = () => {
    const sessions = localStorage.getItem('hysa_sessions') || '[]';
    const blob = new Blob([sessions], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'hysa-conversations.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const clearAllChats = () => {
    if (onClearAllChats) { onClearAllChats(); setConfirmClearChats(false); onClose(); return; }
    localStorage.removeItem('hysa_sessions');
    localStorage.removeItem('hysa_current_session_id');
    setConfirmClearChats(false);
    window.location.reload();
  };

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'general', label: 'General' },
    { id: 'personalization', label: 'Personalization' },
    { id: 'memory', label: 'Memory' },
    { id: 'data', label: 'Data controls' },
  ];

  return (
    <div
      style={{ position: 'fixed', inset: 0, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.45)', padding: 16 }}
      onClick={onClose}
    >
      <div
        style={{ width: '100%', maxWidth: 860, height: 'min(80vh, 720px)', background: 'var(--background)', color: 'var(--foreground)', border: '1px solid var(--border)', borderRadius: 20, boxShadow: '0 20px 60px rgba(0,0,0,0.2)', display: 'flex', overflow: 'hidden' }}
        onClick={e => e.stopPropagation()}
      >
        <aside style={{ width: 220, borderRight: '1px solid var(--border)', background: 'var(--sidebar)', padding: 16, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', flexShrink: 0 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, padding: '4px 4px 0' }}>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: 'var(--foreground)' }}>Settings</h2>
            </div>
            <nav style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {tabs.map(t => {
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    style={{
                      textAlign: 'left', padding: '10px 12px', borderRadius: 10, border: 'none', cursor: 'pointer', fontSize: 14,
                      background: active ? 'var(--accent)' : 'transparent',
                      color: active ? 'var(--foreground)' : 'var(--muted-foreground)',
                      fontWeight: active ? 500 : 400,
                    }}
                  >
                    {t.label}
                  </button>
                );
              })}
            </nav>
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted-foreground)', padding: '8px 4px' }}>HYSA v2.0.4</div>
        </aside>

        <main style={{ flex: 1, padding: '24px 28px', overflowY: 'auto', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, marginBottom: 8, paddingBottom: 16, borderBottom: '1px solid var(--border)' }}>
            <div>
              <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: 'var(--foreground)' }}>
                {tab === 'general' && 'General'}
                {tab === 'personalization' && 'Personalization'}
                {tab === 'memory' && 'Memory'}
                {tab === 'data' && 'Data controls'}
              </h1>
              <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--muted-foreground)' }}>
                {tab === 'general' && 'Manage your basic preferences.'}
                {tab === 'personalization' && 'Customize how HYSA responds to you.'}
                {tab === 'memory' && 'Control what HYSA remembers.'}
                {tab === 'data' && 'Manage your conversations and data.'}
              </p>
            </div>
            <button onClick={onClose} aria-label="Close settings" title="Close" style={{ background: 'transparent', border: 'none', color: 'var(--muted-foreground)', cursor: 'pointer', padding: 6, borderRadius: 8, display: 'inline-flex' }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
            </button>
          </div>

          {tab === 'general' && (
            <div>
              <Row label="Theme" hint="Choose how HYSA looks.">
                <SelectBox value={theme === 'light' ? 'light' : 'dark'} onChange={handleTheme} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]} />
              </Row>
              <Row label="Language" hint="Preferred interface language.">
                <SelectBox value={prefs.language || 'en'} onChange={v => update({ language: v as LanguageChoice })} options={LANGUAGE_OPTIONS.map(o => ({ value: o.value, label: o.label }))} />
              </Row>
              <Row label="Enter to send" hint="Press Enter to send messages. Use Shift+Enter for a new line.">
                <Toggle checked={enterToSend} onChange={toggleEnterToSend} label="Enter to send" />
              </Row>
            </div>
          )}

          {tab === 'personalization' && (
            <div>
              <Row label="Display name" hint="How HYSA should address you.">
                <input
                  type="text"
                  value={displayName}
                  onChange={e => saveDisplayName(e.target.value)}
                  placeholder="Your name"
                  style={{ background: 'var(--background)', color: 'var(--foreground)', border: '1px solid var(--border)', borderRadius: 10, padding: '8px 12px', fontSize: 13, outline: 'none', width: 200 }}
                />
              </Row>
              <Row label="Tone" hint="The style HYSA uses in responses.">
                <SelectBox value={prefs.tone} onChange={v => update({ tone: v as AiTone })} options={TONE_OPTIONS.map(v => ({ value: v, label: v }))} />
              </Row>
              <Row label="Response length" hint="How detailed replies should be by default.">
                <SelectBox value={prefs.verbosity} onChange={v => update({ verbosity: v as VerbosityLevel })} options={RESPONSE_LENGTHS.map(v => ({ value: v, label: v }))} />
              </Row>
              <div style={{ padding: '16px 0' }}>
                <SectionTitle>Custom instructions</SectionTitle>
                <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--muted-foreground)', lineHeight: 1.5 }}>What should HYSA know about you to provide better responses?</p>
                <textarea
                  value={prefs.customSystemPrompt}
                  onChange={e => update({ customSystemPrompt: e.target.value, systemPromptEnabled: e.target.value.trim().length > 0 })}
                  placeholder="e.g. I'm a frontend developer. Prefer concise answers and TypeScript examples."
                  rows={6}
                  style={{ width: '100%', background: 'var(--background)', color: 'var(--foreground)', border: '1px solid var(--border)', borderRadius: 12, padding: 12, fontSize: 13, lineHeight: 1.6, resize: 'vertical', outline: 'none', fontFamily: 'inherit' }}
                />
              </div>
            </div>
          )}

          {tab === 'memory' && (
            <div>
              <Row label="Memory" hint="Allow HYSA to remember useful details from your conversations (per account).">
                <Toggle
                  checked={serverMemory ? serverMemory.enabled : prefs.autoMemory}
                  onChange={v => {
                    update({ autoMemory: v });
                    setMemBusy(true);
                    void memApi<ServerMemory>('/api/memory', { method: 'PATCH', body: JSON.stringify({ enabled: v }) })
                      .then(m => setServerMemory(m))
                      .catch(() => {})
                      .finally(() => setMemBusy(false));
                  }}
                  label="Memory enabled"
                />
              </Row>
              <div style={{ padding: '16px 0', borderBottom: '1px solid var(--border)' }}>
                <SectionTitle>Saved memories</SectionTitle>
                <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--muted-foreground)' }}>Facts HYSA has saved for this account.</p>
                {((serverMemory?.facts?.length || 0) === 0 && facts.length === 0) ? (
                  <div style={{ fontSize: 13, color: 'var(--muted-foreground)', padding: '14px 0' }}>No saved memories yet.</div>
                ) : (
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {(serverMemory?.facts?.length ? serverMemory.facts : facts.map(f => f.fact)).map((fact, index) => (
                      <li key={index + '-' + String(fact).slice(0, 20)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card)' }}>
                        <span style={{ fontSize: 13, color: 'var(--foreground)', lineHeight: 1.5 }}>{fact}</span>
                        {!serverMemory?.facts?.length && (
                          <button type="button" onClick={() => { memory.deleteMemory(index); refreshMemory(); }} style={{ background: 'transparent', border: 'none', color: 'var(--muted-foreground)', cursor: 'pointer', fontSize: 12, padding: '4px 6px' }}>Remove</button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {serverMemory?.recentTopic && (
                  <div style={{ marginTop: 12, fontSize: 12, color: 'var(--muted-foreground)' }}>Last topic: {serverMemory.recentTopic}</div>
                )}
              </div>
              <div style={{ padding: '16px 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                <div>
                  <div style={{ fontSize: 14, color: 'var(--foreground)', fontWeight: 500 }}>Clear my memory</div>
                  <div style={{ fontSize: 12, color: 'var(--muted-foreground)', marginTop: 4 }}>Remove all saved memories for this account.</div>
                </div>
                {confirmClearMemory ? (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" onClick={() => {
                      setMemBusy(true);
                      void memApi<ServerMemory>('/api/memory', { method: 'DELETE', body: JSON.stringify({}) })
                        .then(m => { setServerMemory(m); memory.saveMemories([]); refreshMemory(); })
                        .catch(() => {})
                        .finally(() => { setMemBusy(false); setConfirmClearMemory(false); });
                    }} style={{ padding: '8px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--foreground)', color: 'var(--background)', fontSize: 13, cursor: 'pointer' }}>Confirm</button>
                    <button type="button" onClick={() => setConfirmClearMemory(false)} style={{ padding: '8px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent', color: 'var(--foreground)', fontSize: 13, cursor: 'pointer' }}>Cancel</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirmClearMemory(true)} disabled={memBusy} style={{ padding: '8px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent', color: 'var(--foreground)', fontSize: 13, cursor: memBusy ? 'not-allowed' : 'pointer', opacity: memBusy ? 0.5 : 1 }}>Clear memory</button>
                )}
              </div>
            </div>
          )}

          {tab === 'data' && (
            <div>
              <div style={{ padding: '16px 0', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                <div>
                  <div style={{ fontSize: 14, color: 'var(--foreground)', fontWeight: 500 }}>Export conversations</div>
                  <div style={{ fontSize: 12, color: 'var(--muted-foreground)', marginTop: 4 }}>Download your chat history as a JSON file.</div>
                </div>
                <button type="button" onClick={exportConversations} style={{ padding: '8px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent', color: 'var(--foreground)', fontSize: 13, cursor: 'pointer' }}>Export</button>
              </div>
              <div style={{ padding: '16px 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                <div>
                  <div style={{ fontSize: 14, color: 'var(--foreground)', fontWeight: 500 }}>Clear all chats</div>
                  <div style={{ fontSize: 12, color: 'var(--muted-foreground)', marginTop: 4 }}>Delete all local conversations from this browser.</div>
                </div>
                {confirmClearChats ? (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" onClick={clearAllChats} style={{ padding: '8px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--foreground)', color: 'var(--background)', fontSize: 13, cursor: 'pointer' }}>Confirm</button>
                    <button type="button" onClick={() => setConfirmClearChats(false)} style={{ padding: '8px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent', color: 'var(--foreground)', fontSize: 13, cursor: 'pointer' }}>Cancel</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirmClearChats(true)} style={{ padding: '8px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'transparent', color: 'var(--foreground)', fontSize: 13, cursor: 'pointer' }}>Clear chats</button>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
