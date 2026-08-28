import React from 'react';

interface HeroSectionProps {
  handleLaunchChat: () => void;
  rememberKey: boolean;
  setRememberKey: (val: boolean) => void;
}

export function HeroSection({ handleLaunchChat, rememberKey, setRememberKey }: HeroSectionProps) {
  return (
    <section className="lp-hero">
      <div className="lp-hero-content">
        <div className="lp-hero-badges">
          <span className="lp-hero-badge">
            <span className="lp-badge-dot" />
            Open source
          </span>
          <span className="lp-hero-badge">
            <span className="lp-badge-dot green" />
            CLI + Web UI
          </span>
          <span className="lp-hero-badge">
            <span className="lp-badge-dot blue" />
            v1.0.0 Stable
          </span>
        </div>

        <h1 className="lp-hero-title">
          <span className="lp-hero-title-line">HYSA <span className="lp-hero-accent">Code</span></span>
          <span className="lp-hero-subtitle">The AI coding assistant that edits your project files</span>
        </h1>

        <p className="lp-hero-desc">
          Chat with your codebase from the terminal or browser. HYSA reads files,
          proposes changes, shows diffs, asks before writing, and runs commands — all with your approval.
        </p>

        <div className="lp-hero-actions">
          <button className="lp-btn lp-btn-primary lp-btn-lg" onClick={handleLaunchChat}>
            Launch Chat
          </button>
          <a href="https://github.com/klbmou/hysa-code" target="_blank" rel="noopener noreferrer" className="lp-btn lp-btn-secondary lp-btn-lg">
            View on GitHub
          </a>
        </div>
        {typeof (window as any).__HYSA_PUBLIC_API_KEY__ === 'string' && (
          <label className="lp-remember-key">
            <input type="checkbox" checked={rememberKey} onChange={e => setRememberKey(e.target.checked)} />
            <span>Remember access key on this device</span>
          </label>
        )}
      </div>
    </section>
  );
}
