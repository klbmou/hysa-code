# Contributing to HYSA Code

Thank you for considering contributing! Here's how to get started.

## Development Setup

```bash
git clone https://github.com/klbmou/hysa-code.git
cd hysa-code
npm install
npm run build
npm start
```

## Project Structure

```
src/
  index.ts           # CLI entry point
  cli.ts             # CLI commands and chat loop
  agent/             # Agent planning, tool execution loop, memory-aware task flow
  ai/                # AI provider clients, routing, orchestration, quality checks
  brain/             # Persistent memory graph, recall, session tracking
  config/            # Configuration, keys, settings, provider detection
  context/           # Project context building, ranking, token budgeting
  core/              # Shared core helpers
  desktop/           # Electron desktop integration
  files/             # File reading and writing helpers
  hil/               # Human-in-the-loop approval flows
  knowledge/         # Knowledge ingestion and retrieval
  memory/            # Memory utilities and storage adapters
  personas/          # Persona definitions and selection
  prompts/           # System and task prompts
  server/            # Shared server/runtime helpers
  skills/            # Built-in and loadable skills
  tools/             # Tool implementations (read/write/run/list/search/browser/etc.)
  types/             # Shared TypeScript types
  utils/             # Utilities (git, shell, secrets, search, logging, etc.)
  web/               # Web API/server (Express) used by the UI and E2E smokes
  workspace/         # Workspace/project analysis helpers
```

## Adding a New Provider

1. Create `src/ai/your-provider.ts` implementing `AIClient`
2. Add provider type to `src/config/keys.ts`
3. Add default model and model list
4. Add provider to `src/ai/client.ts` factory
5. Add UI entry in `src/cli.ts` provider choices

## Code Style

- TypeScript strict mode
- No comments in code (self-documenting)
- ES modules with `.js` extensions in imports
- Follow existing patterns

## Before Submitting

```bash
npm run build
npm run check
```

## Reporting Issues

Use the GitHub issue templates for bugs and feature requests.
