import React from 'react';

interface ChatAuthGateProps {
  onSignIn: () => void;
  theme: string;
  setTheme: React.Dispatch<React.SetStateAction<string>>;
  toggleTheme: () => void;
}

function ChatAuthGate({ onSignIn, theme, setTheme, toggleTheme }: ChatAuthGateProps) {
  return (
    <div className="auth-gate" style={{ backgroundColor: '#131314', color: '#e3e3e3', minHeight: '100vh', padding: '2rem' }}>
      <div style={{ maxWidth: '400px', margin: '0 auto' }}>
        <div style={{ border: '1px solid #37393b', borderRadius: '12px', padding: '2rem', textAlign: 'center' }}>
          <h2 style={{ color: '#e3e3e3', marginBottom: '1rem' }}>Sign in to chat</h2>
          <p style={{ color: '#9ca3af', marginBottom: '1.5rem' }}>Connect your account to start chatting with HYSA.</p>
          <button
            onClick={onSignIn}
            style={{
              background: 'none',
              border: '1px solid #6366f1',
              color: '#6366f1',
              padding: '0.75rem 1.5rem',
              borderRadius: '9999px',
              fontSize: '0.875rem',
              cursor: 'pointer',
              margin: '0.5rem',
            }}
          >
            Sign in with Google
          </button>
          <button
            onClick={toggleTheme}
            style={{
              background: 'none',
              border: '1px solid #37393b',
              color: '#9ca3af',
              padding: '0.75rem 1.5rem',
              borderRadius: '9999px',
              fontSize: '0.875rem',
              cursor: 'pointer',
              margin: '0.5rem',
            }}
          >
            Toggle theme
          </button>
        </div>
      </div>
    </div>
  );
}

export default function AppChatAuthGate(props: ChatAuthGateProps) {
  return <ChatAuthGate {...props} />;
}