import React, { useState } from 'react';

const isObject = (val: any) => val !== null && typeof val === 'object';

function JsonNode({ nodeKey, value, isLast }: { nodeKey: string | null; value: any; isLast: boolean }) {
  const [expanded, setExpanded] = useState(true);
  
  const handleToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    setExpanded(!expanded);
  };

  const renderKey = () => nodeKey !== null ? <span style={{ color: '#38bdf8' }}>"{nodeKey}": </span> : null;

  if (Array.isArray(value)) {
    if (value.length === 0) return <div style={{ marginLeft: nodeKey !== null ? '16px' : '0' }}>{renderKey()}<span>[]</span>{!isLast && ','}</div>;
    return (
      <div style={{ marginLeft: nodeKey !== null ? '16px' : '0' }}>
        <div onClick={handleToggle} style={{ cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'flex-start' }}>
          <span style={{ display: 'inline-block', width: '16px', color: '#64748b', fontSize: '0.7rem', paddingTop: '2px' }}>{expanded ? '▼' : '▶'}</span>
          <div>
            {renderKey()}
            <span>[</span>
            {!expanded && <span style={{ color: '#94a3b8' }}> ... {value.length} items </span>}
            {!expanded && <span>]{!isLast && ','}</span>}
          </div>
        </div>
        {expanded && (
          <div style={{ marginLeft: '16px', paddingLeft: '8px', borderLeft: '1px solid rgba(255,255,255,0.1)' }}>
            {value.map((item, idx) => (
              <JsonNode key={idx} nodeKey={null} value={item} isLast={idx === value.length - 1} />
            ))}
          </div>
        )}
        {expanded && <div style={{ marginLeft: '16px' }}>]{!isLast && ','}</div>}
      </div>
    );
  }

  if (isObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) return <div style={{ marginLeft: nodeKey !== null ? '16px' : '0' }}>{renderKey()}<span>{"{}"}</span>{!isLast && ','}</div>;
    return (
      <div style={{ marginLeft: nodeKey !== null ? '16px' : '0' }}>
        <div onClick={handleToggle} style={{ cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'flex-start' }}>
          <span style={{ display: 'inline-block', width: '16px', color: '#64748b', fontSize: '0.7rem', paddingTop: '2px' }}>{expanded ? '▼' : '▶'}</span>
          <div>
            {renderKey()}
            <span>{"{"}</span>
            {!expanded && <span style={{ color: '#94a3b8' }}> ... {keys.length} keys </span>}
            {!expanded && <span>{"}"}{!isLast && ','}</span>}
          </div>
        </div>
        {expanded && (
          <div style={{ marginLeft: '16px', paddingLeft: '8px', borderLeft: '1px solid rgba(255,255,255,0.1)' }}>
            {keys.map((k, idx) => (
              <JsonNode key={k} nodeKey={k} value={value[k]} isLast={idx === keys.length - 1} />
            ))}
          </div>
        )}
        {expanded && <div style={{ marginLeft: '16px' }}>{"}"}{!isLast && ','}</div>}
      </div>
    );
  }

  let valNode = null;
  if (typeof value === 'string') valNode = <span style={{ color: '#a3e635' }}>"{value}"</span>;
  else if (typeof value === 'number') valNode = <span style={{ color: '#f59e0b' }}>{value}</span>;
  else if (typeof value === 'boolean') valNode = <span style={{ color: '#f43f5e' }}>{value ? 'true' : 'false'}</span>;
  else if (value === null) valNode = <span style={{ color: '#94a3b8' }}>null</span>;
  else valNode = <span>{String(value)}</span>;

  return (
    <div style={{ marginLeft: nodeKey !== null ? '16px' : '0', display: 'flex' }}>
      <span style={{ display: 'inline-block', width: '16px' }}></span>
      <div>
        {renderKey()}
        {valNode}
        {!isLast && <span>,</span>}
      </div>
    </div>
  );
}

export default function JsonBeautifier({ jsonString }: { jsonString: string }) {
  let parsed = null;
  let error = null;

  try {
    parsed = JSON.parse(jsonString);
  } catch (e: any) {
    error = e.message;
  }

  if (error) {
    return (
      <div style={{ color: '#ef4444', padding: '16px', background: 'rgba(239,68,68,0.1)', borderRadius: '8px' }}>
        <strong>Invalid JSON:</strong> {error}
      </div>
    );
  }

  return (
    <div style={{ fontFamily: "'Cascadia Code', 'Consolas', monospace", fontSize: '0.9rem', color: '#e2e8f0', background: '#0f172a', padding: '16px', overflow: 'auto', height: '100%', lineHeight: 1.5 }}>
      <JsonNode nodeKey={null} value={parsed} isLast={true} />
    </div>
  );
}
