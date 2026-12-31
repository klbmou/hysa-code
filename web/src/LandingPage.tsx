import React from 'react';
import BrandLogo from './components/BrandLogo.js';

type Props = {
  onEnterChat: () => void;
  theme?: string;
  toggleTheme?: () => void;
};

export default function LandingPage({ onEnterChat, theme, toggleTheme }: Props) {
  const isDark = theme !== 'light';
  const bg = isDark ? '#171717' : '#f7f7f5';
  const surface = isDark ? '#212121' : '#ffffff';
  const border = isDark ? '#2f2f2f' : '#e5e5e5';
  const text = isDark ? '#ececec' : '#171717';
  const muted = isDark ? '#a3a3a3' : '#5f5f5f';
  return (
    <div style={{ minHeight: '100vh', background: bg, color: text, fontFamily: 'Inter, system-ui, sans-serif' }}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '20px 28px', borderBottom: `1px solid ${border}` }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 600 }}>
          <BrandLogo size={28} />
          <span>HYSA</span>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          {toggleTheme && <button onClick={toggleTheme} style={{ background: 'transparent', color: muted, border: `1px solid ${border}`, borderRadius: 10, padding: '8px 12px', cursor: 'pointer' }}>{isDark ? 'Light' : 'Dark'}</button>}
          <button onClick={onEnterChat} style={{ background: surface, color: text, border: `1px solid ${border}`, borderRadius: 10, padding: '10px 14px', cursor: 'pointer', fontWeight: 600 }}>Open chat</button>
        </div>
      </header>
      <main style={{ maxWidth: 920, margin: '0 auto', padding: '88px 24px 48px', textAlign: 'center' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, padding: '8px 12px', border: `1px solid ${border}`, borderRadius: 999, color: muted, marginBottom: 24 }}>
          <BrandLogo size={18} />
          <span>Local AI coding assistant</span>
        </div>
        <h1 style={{ fontSize: 'clamp(2rem, 6vw, 4rem)', lineHeight: 1.05, letterSpacing: '-0.03em', margin: '0 0 18px' }}>
          A clean workspace for real work.
        </h1>
        <p style={{ maxWidth: 680, margin: '0 auto 32px', color: muted, fontSize: 18, lineHeight: 1.7 }}>
          Chat, code, and build with a calm interface. Fast answers for simple questions, deeper help when you ask for engineering work.
        </p>
        <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
          <button onClick={onEnterChat} style={{ background: text, color: bg, border: 'none', borderRadius: 12, padding: '14px 20px', cursor: 'pointer', fontWeight: 700, fontSize: 15 }}>Start chatting</button>
          <a href="https://github.com/klbmou/hysa-code" target="_blank" rel="noreferrer" style={{ background: 'transparent', color: text, border: `1px solid ${border}`, borderRadius: 12, padding: '14px 20px', textDecoration: 'none', fontWeight: 600 }}>View on GitHub</a>
        </div>
        <div style={{ marginTop: 56, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, textAlign: 'left' }}>
          {[['Fast by default','Simple messages get a direct answer without heavy planning.'],['Built for code','Reads your project and helps with real engineering tasks.'],['Calm interface','Minimal dark layout with one yellow accent.']].map(([t,d]) => (
            <div key={t} style={{ background: surface, border: `1px solid ${border}`, borderRadius: 16, padding: 18 }}>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>{t}</div>
              <div style={{ color: muted, lineHeight: 1.6, fontSize: 14 }}>{d}</div>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
