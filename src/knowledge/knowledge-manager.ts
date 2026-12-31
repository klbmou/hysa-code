/**
 * HYSA Universal Knowledge Engine — dynamically injects the master
 * architectural rulebooks stored in `knowledge/*.md` plus the golden
 * boilerplate templates stored in `knowledge/templates/` into every AI
 * generation prompt (Flash / Pro / Ultra).
 *
 * Context detection is purely pattern-based and deterministic (no AI calls):
 *  - game / canvas / arcade queries +→ `canvas-game-rules.md` +→ golden canvas engine
 *  - app / website / dashboard / ui queries +→ `web-app-rules.md` +→ golden UI reset & dark tokens
 *  - every prompt +→ `clean-code-architecture.md`
 *
 * The selected rulebooks are formatted as a single high-priority block under
 * `[UNIVERSAL ARCHITECTURAL CONSTITUTION - STRICTLY FOLLOW THESE RULES]` and
 * appended to the system prompt. Golden code templates are appended under
 * `[GOLDEN CANVAS STARTER CODE - BUILD ON TOP OF THIS ENGINE]` (game intent)
 * and `[GOLDEN UI DESIGN SYSTEM & RESET]` (web/app intent). Injection is
 * idempotent (the header marker prevents double-injection when multiple layers
 * call the injector).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KNOWLEDGE_HEADER =
  '[UNIVERSAL ARCHITECTURAL CONSTITUTION - STRICTLY FOLLOW THESE RULES]';

export const GOLDEN_CANVAS_HEADER =
  '[GOLDEN CANVAS STARTER CODE - BUILD ON TOP OF THIS ENGINE]';

export const GOLDEN_UI_HEADER =
  '[GOLDEN UI DESIGN SYSTEM & RESET]';

export const KNOWLEDGE_DIR_NAME = 'knowledge';

export const TEMPLATES_DIR_NAME = 'templates';

export type KnowledgeContextKind = 'game' | 'web' | 'clean' | 'planning';

export interface KnowledgeContext {
  game: boolean;
  web: boolean;
}

export interface KnowledgeDoc {
  filename: string;
  kind: KnowledgeContextKind;
  title: string;
  content: string;
  matched: boolean;
}

export interface CodeTemplate {
  filename: string;
  kind: KnowledgeContextKind;
  content: string;
}

export interface KnowledgeBundle {
  loaded: boolean;
  root: string | null;
  docs: KnowledgeDoc[];
  templates: CodeTemplate[];
  prompt: string;
}

const FILENAME_KIND: Record<string, KnowledgeContextKind> = {
  'canvas-game-rules.md': 'game',
  'web-app-rules.md': 'web',
  'clean-code-architecture.md': 'clean',
  'planning-architecture.md': 'planning',
};

/** Golden boilerplate templates keyed by filename → intended context. */
const TEMPLATE_FILENAME_KIND: Record<string, KnowledgeContextKind> = {
  'canvas-engine-base.js': 'game',
  'base-index.html': 'web',
  'base-reset.css': 'web',
  'modern-dark-tokens.css': 'web',
};

/**
 * Context words that map a user request onto a rulebook.
 * NOTE: JS `\b` is ASCII-only — Arabic alternatives are matched bare (no
 * boundary), since the terms are distinctive enough on their own.
 */
const GAME_PATTERN =
  /\b(?:game|canvas|arcade|invaders?|invader|platformer|shooter|pong|snake|tetris|brick|sprite|metroid|roguelike|puzzle\s+game)\b|\u0644\u0639\u0628\u0629/i;
const WEB_PATTERN =
  /\b(?:app|website|web\s*app|dashboard|ui|ux|frontend|front-end|landing page|login|signup|navbar|sidebar|portfolio|landing|splash|component|tailwind)\b|\u0645\u0648\u0642\u0639|\u0645\u062a\u062c\u0631|\u062a\u0637\u0628\u064a\u0642|\u0644\u0648\u062d\u0629 \u062a\u062d\u0643\u0645|\u0648\u0627\u062c\u0647\u0629/i;

let cachedDocs: KnowledgeDoc[] | null = null;
let cachedTemplates: CodeTemplate[] | null = null;

function resolveKnowledgeRoot(overrideDir?: string): string | null {
  const candidates: string[] = [];
  if (overrideDir) candidates.push(resolve(overrideDir));
  if (process.env.HYSA_KNOWLEDGE_DIR) candidates.push(resolve(process.env.HYSA_KNOWLEDGE_DIR));
  candidates.push(join(process.cwd(), KNOWLEDGE_DIR_NAME));
  candidates.push(join(resolve(process.cwd(), '..'), KNOWLEDGE_DIR_NAME));
  try {
    const here = dirname(fileURLToPath(import.meta.url)); // <root>/src/knowledge
    candidates.push(join(here, '..', '..', KNOWLEDGE_DIR_NAME));
    candidates.push(join(here, '..', '..', '..', 'knowledge'));
  } catch {
    // module path resolution (CJS) not available — ignore.
  }
  for (const root of [...new Set(candidates.map(c => resolve(c)))]) {
    try {
      if (statSync(root).isDirectory()) return root;
    } catch {
      // continue to next candidate
    }
  }
  return null;
}

function docTitle(filename: string, content: string): string {
  const h1 = content.match(/^#\s+(.+)$/m);
  if (h1) return h1[1].trim();
  return filename.replace(/\.md$/, '').replace(/-/g, ' ');
}

function kindFor(filename: string, content: string): KnowledgeContextKind {
  const byName = FILENAME_KIND[filename];
  if (byName) return byName;
  if (GAME_PATTERN.test(content) && /canvas|game loop|requestAnimationFrame/.test(content)) return 'game';
  if (/design token|dark.?mode|glassmorphism|typography/i.test(content)) return 'web';
  if (/architecture_plan|chain-of-thought|two-stage|must.*plan/i.test(content)) return 'planning';
  return 'clean';
}

/** Loads every `.md` file from the knowledge directory (deterministic order). */
export function loadKnowledgeDocs(overrideDir?: string): KnowledgeDoc[] {
  const root = resolveKnowledgeRoot(overrideDir);
  if (!root) return [];

  const docs: KnowledgeDoc[] = [];
  for (const entry of readdirSync(root)) {
    if (!entry.toLowerCase().endsWith('.md')) continue;
    const abs = join(root, entry);
    try {
      if (!statSync(abs).isFile()) continue;
      const content = readFileSync(abs, 'utf-8');
      docs.push({
        filename: entry,
        kind: kindFor(entry, content),
        title: docTitle(entry, content),
        content,
        matched: false,
      });
    } catch {
      // unreadable file is skipped — never crash the prompt builder
    }
  }
  docs.sort((a, b) => a.filename.localeCompare(b.filename));
  return docs;
}

/** Clears the in-memory document cache (useful for tests / hot reload). */
export function clearKnowledgeCache(): void {
  cachedDocs = null;
  cachedTemplates = null;
}

function templateKindFor(filename: string): KnowledgeContextKind {
  return TEMPLATE_FILENAME_KIND[filename] ?? 'clean';
}

/**
 * Loads every golden boilerplate template from `<knowledge>/templates/`
 * (deterministic order). Missing / unreadable templates are skipped.
 */
export function loadCodeTemplates(overrideDir?: string): CodeTemplate[] {
  const root = resolveKnowledgeRoot(overrideDir);
  if (!root) return [];
  const templatesDir = join(root, TEMPLATES_DIR_NAME);
  let entries: string[] = [];
  try {
    if (!statSync(templatesDir).isDirectory()) return [];
    entries = readdirSync(templatesDir);
  } catch {
    return [];
  }

  const templates: CodeTemplate[] = [];
  for (const entry of entries) {
    if (!/\.(js|css|html)$/i.test(entry)) continue;
    const abs = join(templatesDir, entry);
    try {
      if (!statSync(abs).isFile()) continue;
      templates.push({
        filename: entry,
        kind: templateKindFor(entry),
        content: readFileSync(abs, 'utf-8'),
      });
    } catch {
      // unreadable template is skipped — never crash the prompt builder
    }
  }
  templates.sort((a, b) => a.filename.localeCompare(b.filename));
  return templates;
}

/**
 * Deterministic context detection. Returns which rulebooks apply to a request.
 */
export function detectKnowledgeContext(userText: string): KnowledgeContext {
  return {
    game: GAME_PATTERN.test(userText),
    web: WEB_PATTERN.test(userText),
  };
}

function isEmpty(text: string): boolean {
  return !text || !text.trim();
}

/**
 * Marks which docs apply for a given context. `clean` and `planning` are
 * ALWAYS included (they apply to every code-generation request).
 */
function isCodeOrBuildIntent(userText: string): boolean {
  const en = /\b(code|coding|bug|debug|fix|refactor|implement|function|class|api|script|test|build|create|make|write|generate|app|website|web ?app|game|canvas|html|css|js|ts|react|component|server|database|sql|compile|error|stack ?trace|project)\b/i.test(userText);
  const ar = ['????','???','????','????','????','?????','???','????','???','???','?????','??????','????? ??????','????','????','?????'].some(w => userText.includes(w));
  return en || ar;
}

/**
 * Marks which docs apply for a given context. Planning/clean constitutions
 * apply to code/build/game/web requests, not casual/general chat.
 */
function selectDocsForContext(docs: KnowledgeDoc[], context: KnowledgeContext, userText: string): KnowledgeDoc[] {
  const codeIntent = context.game || context.web || isCodeOrBuildIntent(userText);
  const selected: KnowledgeDoc[] = [];
  for (const doc of docs) {
    let matched = false;
    if (doc.kind === 'game') matched = context.game;
    else if (doc.kind === 'web') matched = context.web;
    else matched = codeIntent; // clean + planning only for code/build intents
    if (matched) {
      selected.push({ ...doc, matched });
    }
  }
  return selected;
}

function getDocs(options?: { knowledgeDir?: string }): KnowledgeDoc[] {
  return options?.knowledgeDir ? loadKnowledgeDocs(options.knowledgeDir) : (cachedDocs ??= loadKnowledgeDocs());
}

/** Internal shared load for golden templates (override dir bypasses cache). */
function getTemplates(options?: { knowledgeDir?: string }): CodeTemplate[] {
  return options?.knowledgeDir
    ? loadCodeTemplates(options.knowledgeDir)
    : (cachedTemplates ??= loadCodeTemplates());
}

/**
 * Selects which golden templates apply for a context.
 *  - game intent  → the canvas engine base (BUILD ON TOP OF THIS ENGINE)
 *  - web/app intent → the CSS reset + modern dark-mode design tokens
 * `base-index.html` is a reference-only boilerplate and is never injected.
 */
function selectTemplatesForContext(templates: CodeTemplate[], context: KnowledgeContext): CodeTemplate[] {
  return templates.filter(t => {
    if (t.filename === 'base-index.html') return false; // reference-only
    if (t.kind === 'game') return context.game;
    if (t.kind === 'web') return context.web;
    return false;
  });
}

/** Formats selected templates under their golden headers. */
function formatTemplates(templates: CodeTemplate[]): string {
  const panels: string[] = [];
  const canvas = templates.filter(t => t.filename === 'canvas-engine-base.js');
  // Force-injection may pass base-index.html explicitly (logic-heavy models);
  // context-based selection always excludes it (reference-only boilerplate).
  const baseIndex = templates.find(t => t.filename === 'base-index.html');
  const web = templates.filter(t => t.kind === 'web').filter(t => t.filename !== 'base-index.html');
  if (canvas.length > 0) {
    panels.push(`\n\n${GOLDEN_CANVAS_HEADER}\n${canvas.map(t => `\`\`\`js\n${t.content.trim()}\n\`\`\``).join('\n')}`);
  }
  if (baseIndex) {
    panels.push(`\n\n${GOLDEN_UI_HEADER}\n\`\`\`html\n${baseIndex.content.trim()}\n\`\`\``);
  }
  if (web.length > 0) {
    panels.push(`\n\n${GOLDEN_UI_HEADER}\n${web.map(t => `\`\`\`css\n${t.content.trim()}\n\`\`\``).join('\n')}`);
  }
  return panels.join('\n');
}

/**
 * Casual / greeting phrases in English + Arabic.
 * Matched as whole tokens (English) or as an Arabic fragment so an emphatic
 * "أهلا وسهلا!!" still lands as casual.
 */
const CASUAL_PATTERN =
  /\b(?:hi|hii+|hello|hey|yo|hola|how are you|how'r?e you|sup|greetings|morning|afternoon|evening|good (?:morning|afternoon|evening)|thank you|thanks)\b|^[^a-z0-9\u0600-\u06FF]*[\u0633\u0644\u0627\u0645](?:\s|$)|[\u0645\u0631\u062d\u0628\u0627]|[\u0643\u064a\u0641\u0643]|[\u0639\u0644\u064a\u0643\u0645]|\u0627\u0644\u0633\u0644\u0627\u0645/i;

/**
 * Detects a casual conversation / greeting request where the model should
 * respond naturally as a friendly, human-like technical companion — without
 * any knowledge constitutions or prompt-rule scaffolding.
 *
 * Pure pattern matching, intentionally conservative: greeting openers and
 * small-talk phrases ("hi", "hello", "السلام عليكم", "مرحبا", "كيفك") return
 * true; anything with actual task language returns false.
 */
export function isCasualConversation(prompt: string): boolean {
  if (!prompt || !trim(prompt)) return true; // blank/whitespace = idle greeting
  const text = trim(prompt).replace(/\s+/g, ' ');
  // A greeting at the very START (optionally with trailing softeners) is casual.
  if (/^(hi|hii+|hello|hey|yo|hola|greetings|how are you|how are u|good morning|good afternoon|good evening|morning|afternoon|evening|how's it going|مرحبا|اهلا|أهلا|السلام عليكم|وعليكم السلام|سلام|كيفك|كيف حالك|عليكم السلام)[!.,?،.!~ -]{0,12}$/i.test(text)) {
    return true;
  }
  // Short heartfelt / polite small-talk without a task instruction.
  if (text.length <= 60 && CASUAL_PATTERN.test(text) && !/test|code|game|app|build|create|write|make|help me (build|code|fix)|افتح|اكتب|انشئ|ابنِ|اعمل/.test(text)) {
    return true;
  }
  return false;
}

/** A trimmed helper that handles undefined/whitespace. */
function trim(s: string): string {
  return s == null ? '' : s.trim();
}

/**
 * Reads the knowledge directory and returns the formatted
 * `[UNIVERSAL ARCHITECTURAL CONSTITUTION ...]` block for a request.
 *
 * - `canvas-game-rules.md` +→ appended when the request mentions game/canvas/arcade
 * - `web-app-rules.md`     +→ appended when the request mentions app/website/dashboard/ui
 * - `clean-code-architecture.md` → ALWAYS appended
 *
 * Returns `''` when the knowledge directory is missing or empty, so callers
 * degrade gracefully. Optional `knowledgeDir` overrides the lookup root.
 */
export function getUniversalKnowledgePrompt(
  userText: string,
  options?: { knowledgeDir?: string; forceTemplateInjection?: boolean },
): string {
  // Intent guard: casual conversation bypasses all knowledge constitutions so
  // the model answers naturally as a friendly, human-like technical companion.
  if (isCasualConversation(userText)) return '';

  const docs = getDocs(options);
  if (docs.length === 0) return '';

  const context = detectKnowledgeContext(userText);
  const selected = selectDocsForContext(docs, context, userText);
  if (selected.length === 0) return '';

  const body = selected
    .map(doc => `\n### ${doc.title}\n${doc.content.trim()}`)
    .join('\n');

  // Logic-heavy models (Pro/Ultra) always receive the golden UI boilerplate,
  // even when the request is algorithmic — they must build INSIDE an existing
  // visual DOM tree rather than from scratch (and never output a blank screen).
  const templates = options?.forceTemplateInjection
    ? selectTemplatesForLogicHeavy(getTemplates(options))
    : selectTemplatesForContext(getTemplates(options), context);
  const templatePanels = formatTemplates(templates);

  return `\n\n${KNOWLEDGE_HEADER}\n${body}\n${templatePanels}\n`;
}

/**
 * Golden boilerplates injected for logic-heavy, UI-bound models. Unlike
 * `selectTemplatesForContext`, this NEVER drops `base-index.html` and includes
 * the canvas engine regardless of `game`/`web` intent so the model adapts the
 * provided visual DOM, never rebuilds one and never emits headless logic.
 */
function selectTemplatesForLogicHeavy(templates: CodeTemplate[]): CodeTemplate[] {
  const names = new Set(['canvas-engine-base.js', 'base-index.html', 'base-reset.css', 'modern-dark-tokens.css']);
  return templates.filter(t => names.has(t.filename));
}

/**
 * Structured variant for tests and tooling: the selected docs + golden
 * templates + final block. `docs` carries the per-doc `matched` flag for
 * introspection.
 */
export function getKnowledgeBundle(
  userText: string,
  options?: { knowledgeDir?: string },
): KnowledgeBundle {
  const root = options?.knowledgeDir ? resolve(options.knowledgeDir) : resolveKnowledgeRoot();
  const casual = isCasualConversation(userText);
  const docs = getDocs(options);
  const context = casual ? { game: false, web: false } : detectKnowledgeContext(userText);
  const selected = casual ? [] : selectDocsForContext(docs, context, userText);
  const templates = casual ? [] : selectTemplatesForContext(getTemplates(options), context);
  const prompt = getUniversalKnowledgePrompt(userText, options);
  return {
    loaded: docs.length > 0,
    root,
    docs: selected,
    templates,
    prompt,
  };
}

/** True when a prompt already carries the constitution block (idempotency). */
export function hasKnowledgeBlock(prompt: string): boolean {
  return !isEmpty(prompt) && prompt.includes(KNOWLEDGE_HEADER);
}