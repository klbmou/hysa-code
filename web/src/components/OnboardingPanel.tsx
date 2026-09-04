import React, { useState } from 'react';

interface OnboardingPanelProps {
  email?: string;
  onComplete: (name: string, age: string) => void;
}

/**
 * First-login onboarding. Shown immediately after a user signs in for the
 * first time. Collects Name + Age before unlocking the chat. There is no
 * skip option — every signed-in user completes this step exactly once.
 */
export default function OnboardingPanel({ email, onComplete }: OnboardingPanelProps) {
  const [name, setName] = useState('');
  const [age, setAge] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      setError('Please enter your name (at least 2 characters).');
      return;
    }
    const ageNum = Number(age);
    if (!age || Number.isNaN(ageNum) || ageNum < 5 || ageNum > 120) {
      setError('Please enter a valid age (5–120).');
      return;
    }
    setError(null);
    onComplete(trimmed, String(Math.trunc(ageNum)));
  };

  return (
    <div className="onboarding auth-gate">
      <div className="onboarding-body">
        <div className="auth-eyebrow">HYSA</div>
        <h2 className="auth-title">Let's set you up</h2>
        <p className="auth-subtitle">
          Just a couple of details so HYSA knows you. You can change these anytime from your profile menu.
        </p>

        <form className="onboarding-form" onSubmit={handleSubmit}>
          <div className="auth-field">
            <label htmlFor="onboarding-name">Your name</label>
            <input
              id="onboarding-name"
              className="auth-input"
              placeholder="e.g. Alex"
              value={name}
              onChange={e => setName(e.target.value)}
              autoComplete="name"
              autoFocus
            />
          </div>
          <div className="auth-field">
            <label htmlFor="onboarding-age">Your age</label>
            <input
              id="onboarding-age"
              className="auth-input"
              type="number"
              min={5}
              max={120}
              placeholder="e.g. 22"
              value={age}
              onChange={e => setAge(e.target.value)}
              autoComplete="off"
            />
          </div>

          {error && <p className="auth-error">{error}</p>}
          {email && <p className="onboarding-email">Signed in as {email}</p>}

          <button className="auth-cta-btn" type="submit">
            Start chatting
          </button>
        </form>
      </div>
    </div>
  );
}