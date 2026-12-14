import React, { useState } from 'react';

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button className="lp-copy-btn" onClick={() => {
      navigator.clipboard.writeText(text).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }).catch(() => {});
    }}>
      {copied ? '✓ Copied' : 'Copy'}
    </button>
  );
}

export function InstallTerminal() {
  const [tab, setTab] = useState<'release' | 'dev'>('release');
  const releaseCmd = 'git clone https://github.com/klbmou/hysa-code && cd hysa-code && npm install && npm run build && npm start';
  const devCmds = [
    'git clone https://github.com/klbmou/hysa-code',
    'cd hysa-code',
    'npm install && npm run build && npm run build:web',
    'npm start',
  ];

  return (
    <div className="lp-terminal-window">
      <div className="lp-terminal-header">
        <div className="lp-terminal-dots">
          <span className="lp-terminal-dot red" />
          <span className="lp-terminal-dot yellow" />
          <span className="lp-terminal-dot green" />
        </div>
        <span className="lp-terminal-title">install.sh</span>
        <CopyButton text={tab === 'release' ? releaseCmd : devCmds.join(' ; ')} />
      </div>
      <div className="lp-terminal-tabs">
        <button className={`lp-terminal-tab${tab === 'release' ? ' active' : ''}`} onClick={() => setTab('release')}>Release</button>
        <button className={`lp-terminal-tab${tab === 'dev' ? ' active' : ''}`} onClick={() => setTab('dev')}>Developer</button>
      </div>
      <div className="lp-terminal-body">
        {tab === 'release' ? (
          <div className="lp-terminal-line">
            <span className="lp-term-prompt-sign">$</span>
            <span className="lp-term-command">{releaseCmd}</span>
            <span className="lp-term-cursor" />
          </div>
        ) : (
          devCmds.map((cmd, i) => (
            <div key={i} className="lp-terminal-line">
              <span className="lp-term-prompt-sign">$</span>
              <span className="lp-term-command">{cmd}</span>
            </div>
          ))
        )}
      </div>
      <div className="lp-terminal-footer">
        {tab === 'release' ? (
          <>
            <span className="lp-terminal-rec">Recommended</span>
            <span>Run from source via GitHub · no npm package needed</span>
          </>
        ) : (
          <>
            <span className="lp-terminal-rec dev">Clone & build</span>
            <span>Requires Node.js 18+</span>
          </>
        )}
      </div>
    </div>
  );
}
