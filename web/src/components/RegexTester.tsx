import React, { useState, useEffect } from 'react';

export default function RegexTester({ initialRegex = '' }: { initialRegex?: string }) {
  const [regexStr, setRegexStr] = useState(initialRegex);
  const [flags, setFlags] = useState('g');
  const [testString, setTestString] = useState('Type your test string here...');
  const [matchResult, setMatchResult] = useState<{ match: string; index: number; group: number }[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      if (!regexStr) {
        setMatchResult([]);
        setError(null);
        return;
      }
      const re = new RegExp(regexStr, flags);
      const matches: { match: string; index: number; group: number }[] = [];
      let m;
      let i = 0;
      if (flags.includes('g')) {
        while ((m = re.exec(testString)) !== null) {
          if (m[0].length === 0) break; // prevent infinite loops on zero-width matches
          matches.push({ match: m[0], index: m.index, group: i++ });
        }
      } else {
        m = re.exec(testString);
        if (m) matches.push({ match: m[0], index: m.index, group: 0 });
      }
      setMatchResult(matches);
      setError(null);
    } catch (e: any) {
      setError(e.message);
      setMatchResult([]);
    }
  }, [regexStr, flags, testString]);

  // highlight matches in test string
  const renderHighlightedString = () => {
    if (error || matchResult.length === 0) return <div style={{ padding: '12px', color: '#94a3b8' }}>No matches found.</div>;
    
    let lastIndex = 0;
    const parts = [];
    
    matchResult.forEach((m, i) => {
      parts.push(testString.substring(lastIndex, m.index));
      parts.push(
        <mark key={i} style={{ backgroundColor: i % 2 === 0 ? 'rgba(56,189,248,0.5)' : 'rgba(129,140,248,0.5)', color: '#fff', borderRadius: '2px', padding: '0 2px' }}>
          {m.match}
        </mark>
      );
      lastIndex = m.index + m.match.length;
    });
    parts.push(testString.substring(lastIndex));
    
    return <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', padding: '12px', fontFamily: 'monospace' }}>{parts}</div>;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', padding: '20px', color: '#e2e8f0', background: '#0f172a', height: '100%', overflowY: 'auto' }}>
      <h3 style={{ margin: 0, color: '#e2e8f0', fontSize: '1.2rem', fontWeight: 600 }}>Regex Tester</h3>
      
      <div>
        <label style={{ fontSize: '0.85rem', color: '#94a3b8', marginBottom: '8px', display: 'block', fontWeight: 500 }}>Regular Expression</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '1.4rem', color: '#64748b', fontWeight: 300 }}>/</span>
          <input 
            value={regexStr} 
            onChange={e => setRegexStr(e.target.value)} 
            style={{ flex: 1, background: '#1e293b', border: '1px solid rgba(255,255,255,0.1)', color: '#38bdf8', padding: '10px 14px', borderRadius: '8px', outline: 'none', fontFamily: 'monospace', fontSize: '1rem' }}
            placeholder="^([a-z0-9]+)$"
          />
          <span style={{ fontSize: '1.4rem', color: '#64748b', fontWeight: 300 }}>/</span>
          <input 
            value={flags} 
            onChange={e => setFlags(e.target.value)} 
            style={{ width: '60px', background: '#1e293b', border: '1px solid rgba(255,255,255,0.1)', color: '#e2e8f0', padding: '10px', borderRadius: '8px', outline: 'none', fontFamily: 'monospace', fontSize: '1rem', textAlign: 'center' }}
            placeholder="gi"
          />
        </div>
        {error && <div style={{ color: '#ef4444', fontSize: '0.85rem', marginTop: '8px', padding: '8px', background: 'rgba(239,68,68,0.1)', borderRadius: '6px' }}>{error}</div>}
      </div>

      <div>
        <label style={{ fontSize: '0.85rem', color: '#94a3b8', marginBottom: '8px', display: 'block', fontWeight: 500 }}>Test String</label>
        <textarea
          value={testString}
          onChange={e => setTestString(e.target.value)}
          style={{ width: '100%', background: '#1e293b', border: '1px solid rgba(255,255,255,0.1)', color: '#e2e8f0', padding: '14px', borderRadius: '8px', minHeight: '120px', resize: 'vertical', outline: 'none', fontFamily: 'monospace', fontSize: '0.95rem', lineHeight: 1.5 }}
        />
      </div>

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
          <label style={{ fontSize: '0.85rem', color: '#94a3b8', fontWeight: 500 }}>Match Result</label>
          <span style={{ fontSize: '0.75rem', background: '#334155', padding: '2px 8px', borderRadius: '12px' }}>{matchResult.length} matches</span>
        </div>
        <div style={{ border: '1px solid rgba(255,255,255,0.1)', borderRadius: '8px', background: '#1e293b', minHeight: '120px' }}>
          {renderHighlightedString()}
        </div>
      </div>
    </div>
  );
}
