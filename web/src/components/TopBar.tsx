import React, { useState, useRef, useEffect } from 'react';
import BrandLogo from './BrandLogo.js';

interface TopBarProps {
  debug: boolean;
  onToggleDebug: () => void;
  onClearChat: () => void;
  onLanding: () => void;
  hasItems: boolean;
  onOpenSettings: () => void;
}

export default function TopBar({ debug, onToggleDebug, onClearChat, onLanding, hasItems, onOpenSettings }: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    if (menuOpen) {
      document.addEventListener('mousedown', handleClick);
      return () => document.removeEventListener('mousedown', handleClick);
    }
  }, [menuOpen]);

  return (
    <div className="topbar">
      <div className="topbar-left">
        <div className="topbar-brand">
          <BrandLogo size={18} />
          <span className="topbar-brand-text">HYSA</span>
        </div>
      </div>
      <div className="topbar-right">
        <div className="topbar-sessions">
          <span className="sessions-dot" />
          <span className="sessions-label">Live</span>
        </div>
        <div ref={menuRef}>
          <button className="topbar-menu-btn" onClick={() => setMenuOpen(!menuOpen)} title="Menu">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="1" />
            <circle cx="19" cy="12" r="1" />
            <circle cx="5" cy="12" r="1" />
          </svg>
        </button>
        {menuOpen && (
          <div className="topbar-menu">
            <button className="topbar-menu-item" onClick={() => { setMenuOpen(false); onClearChat(); }} disabled={!hasItems}>
              Clear chat
            </button>
            <button className="topbar-menu-item" onClick={() => { setMenuOpen(false); onOpenSettings(); }}>
              Settings
            </button>
            <button className="topbar-menu-item" onClick={() => { setMenuOpen(false); onToggleDebug(); }}>
              {debug ? 'Debug: ON' : 'Debug: OFF'}
            </button>
            <button className="topbar-menu-item" onClick={() => { setMenuOpen(false); onLanding(); }}>
              Landing page
            </button>
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
