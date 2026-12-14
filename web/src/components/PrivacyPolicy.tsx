import React from 'react';

interface PrivacyPolicyProps {
  onBack: () => void;
}

/**
 * Privacy Policy — documents that HYSA Code is a local-first tool:
 * all data resides, and all operations run, on the user's own machine.
 * No telemetry, no analytics, no remote code execution.
 */
export default function PrivacyPolicy({ onBack }: PrivacyPolicyProps) {
  return (
    <div className="pp-root">
      <nav className="pp-nav">
        <span className="pp-brand">HYSA Code</span>
        <button className="pp-back" onClick={onBack} title="Back to landing page">
          &larr; Back
        </button>
      </nav>

      <main className="pp-main">
        <p className="pp-eyebrow">Privacy Policy</p>
        <h1 className="pp-title">Your code stays on your machine.</h1>
        <p className="pp-lead">
          HYSA Code is a local-first AI coding assistant. It reads, proposes, and edits
          files in the project directory you open — everything runs on your computer.
        </p>

        <section className="pp-section">
          <h2>1. Local execution</h2>
          <p>
            All tool operations — reading files, producing diffs, writing files, and running
            commands — execute on your own machine inside the workspace you select. HYSA never
            uploads your source code, sessions, or diffs to a HYSA-operated server.
          </p>
        </section>

        <section className="pp-section">
          <h2>2. What leaves your machine</h2>
          <p>
            The only data transmitted is exactly what is required to generate a response, when
            you use a remote AI provider: your chat prompt and the specific file contents you ask
            the model to work on are sent to the third-party AI provider you configure (OpenRouter,
            Gemini, Groq, Ollama, Anthropic, OpenAI, and others). No provider key or credentials
            are ever shared with HYSA.
          </p>
        </section>

        <section className="pp-section">
          <h2>3. No telemetry, no analytics, no tracking</h2>
          <p>
            HYSA Code contains no call-home analytics, no usage tracking, and no advertising. The
            standalone Windows executable and the CLI both run fully offline except for the remote
            AI provider calls described above.
          </p>
        </section>

        <section className="pp-section">
          <h2>4. Local storage</h2>
          <p>
            Chat sessions, preferences, memory facts, and settings are stored locally — the web
            UI uses your browser&apos;s localStorage; the CLI stores configuration and memory in a
            local config directory. Nothing is written to a HYSA cloud database.
          </p>
        </section>

        <section className="pp-section">
          <h2>5. Your approval, always</h2>
          <p>
            HYSA never modifies files or runs commands without your explicit approval. Proposed
            changes are shown as diffs, and destructive commands are always blocked or gated behind
            confirmation. You remain in control of every change.
          </p>
        </section>

        <section className="pp-section">
          <h2>6. Third-party providers</h2>
          <p>
            When you use a remote AI provider, that provider sets its own policies. We recommend
            reviewing each provider&apos;s privacy terms before use. Ollama and other fully-local
            providers keep every byte on your machine.
          </p>
        </section>

        <footer className="pp-footer">
          <p>HYSA Code — open-source, MIT licensed. Questions? Open an issue on GitHub.</p>
          <button className="pp-back-inline" onClick={onBack}>Back to landing</button>
        </footer>
      </main>
    </div>
  );
}