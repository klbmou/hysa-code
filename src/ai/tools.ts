import { existsSync, readFileSync, writeFileSync, statSync, readdirSync, mkdirSync } from 'node:fs';
import { resolve, normalize, relative, join, extname, dirname, isAbsolute } from 'node:path';
import type { ToolCall, ToolType } from './types.js';

const VALID_TOOL_TYPES = new Set<string>([
  'read_file', 'edit_file', 'execute_command',
  'list_symbols', 'find_references', 'search_imports',
  'summarize_file', 'explain_function',
  'list_files', 'write_file', 'delegate_task',
  'move_mouse', 'click_mouse', 'type_keyboard', 'press_key',
  'grep_search', 'read_file_range', 'replace_block',
]);

// ── Protected file detection ─────────────────────────

const PROTECTED_FILE_PATTERNS = [
  /(^|[\/\\])\.env($|[\/\\.])/i,
  /(^|[\/\\])node_modules[\/\\]/,
  /(^|[\/\\])\.git[\/\\]/,
  /(^|[\/\\])dist[\/\\]/,
  /(^|[\/\\])build[\/\\]/,
  /package-lock\.json$/i,
];

export function isProtectedFilePath(filePath: string): boolean {
  if (PROTECTED_FILE_PATTERNS.some(p => p.test(filePath))) return true;
  const basename = filePath.split(/[\/\\]/).pop() || '';
  if (/^\.env($|\.)/i.test(basename)) return true;
  if (/\b(secret|key|token)\b/i.test(basename)) return true;
  return false;
}

export const PROTECTED_FILE_MESSAGE = 'Blocked: HYSA will not edit .env or secret files.';

// ── Param normalization ──────────────────────────────

const PARAM_ALIASES: Record<string, string> = {
  file: 'filePath',
  path: 'filePath',
  content: 'newContent',
  new_content: 'newContent',
  cmd: 'command',
  target: 'target_snippet',
  old_snippet: 'target_snippet',
  old_code: 'target_snippet',
  oldContent: 'target_snippet',
  replacement: 'replacement_snippet',
  new_snippet: 'replacement_snippet',
  new_code: 'replacement_snippet',
  start: 'start_line',
  startLine: 'start_line',
  end: 'end_line',
  endLine: 'end_line',
  ext: 'extension',
  pattern: 'query',
  search: 'query',
  term: 'query',
};

export function normalizeToolParams(params: Record<string, string>): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    const mappedKey = PARAM_ALIASES[key] || key;
    normalized[mappedKey] = value;
  }
  return normalized;
}

// ── Safe JSON extraction ─────────────────────────────

function safeExtractJSON(text: string, startIdx: number): { json: string; endIdx: number } | null {
  const braceStart = text.indexOf('{', startIdx);
  if (braceStart === -1) return null;

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = braceStart; i < text.length; i++) {
    const char = text[i];

    if (escape) {
      escape = false;
      continue;
    }

    if (char === '\\' && inString) {
      escape = true;
      continue;
    }

    if (char === '"') {
      inString = !inString;
      continue;
    }

    if (!inString) {
      if (char === '{') depth++;
      if (char === '}') depth--;
      if (depth === 0) {
        const json = text.substring(braceStart, i + 1);
        return { json, endIdx: i + 1 };
      }
    }
  }

  return null;
}

function tryParseJSON(raw: string): Record<string, string> | null {
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return null;
  }
}

function safeParseJSON(raw: string): Record<string, string> | null {
  // First try direct parse
  const result = tryParseJSON(raw);
  if (result) return result;

  // Try removing trailing garbage after closing brace
  const braceEnd = raw.lastIndexOf('}');
  if (braceEnd !== -1 && braceEnd < raw.length - 1) {
    const cleaned = raw.substring(0, braceEnd + 1);
    const r2 = tryParseJSON(cleaned);
    if (r2) return r2;
  }

  // Try removing trailing spaces/quotes
  const trimmed = raw.replace(/[^}]*$/, '');
  if (trimmed !== raw) {
    const r3 = tryParseJSON(trimmed);
    if (r3) return r3;
  }

  return null;
}

function extractAndParseJSON(text: string, startIdx: number): { params: Record<string, string>; endIdx: number } | null {
  const extracted = safeExtractJSON(text, startIdx);
  if (!extracted) return null;

  const params = safeParseJSON(extracted.json);
  if (!params) return null;

  return { params, endIdx: extracted.endIdx };
}

// ── Parsers ──────────────────────────────────────────

function parseParamsFromFunctionStyle(text: string): Record<string, string> {
  const params: Record<string, string> = {};
  const pairRegex = /(\w+)\s*=\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g;
  let match: RegExpExecArray | null;
  while ((match = pairRegex.exec(text)) !== null) {
    const key = match[1];
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    params[key] = value;
  }
  return normalizeToolParams(params);
}

function parseXmlFormat(content: string): ToolCall[] {
  const calls: ToolCall[] = [];
  // Match <tool_call>...<tool_name>type</tool_name>...{json}...</tool_call>
  // Also handle case where JSON has trailing garbage after closing brace
  let searchIdx = 0;
  while (true) {
    const tcStart = content.indexOf('<tool_call>', searchIdx);
    if (tcStart === -1) break;
    const tcEnd = content.indexOf('</tool_call>', tcStart);
    if (tcEnd === -1) break;
    const block = content.substring(tcStart + 11, tcEnd);

    const nameMatch = block.match(/<tool_name>\s*(\w+)\s*<\/tool_name>/);
    if (!nameMatch) { searchIdx = tcEnd + 12; continue; }
    const type = nameMatch[1].trim();
    if (!VALID_TOOL_TYPES.has(type)) { searchIdx = tcEnd + 12; continue; }

    // Try to find JSON in the block
    const extracted = extractAndParseJSON(block, nameMatch.index!);
    if (extracted) {
      calls.push({ type: type as ToolType, params: extracted.params });
    }
    searchIdx = tcEnd + 12;
  }
  return calls;
}

function parseAngleBracketFormat(content: string): ToolCall[] {
  const calls: ToolCall[] = [];
  const regex = /<\|tool_call_start\|>\s*\[(\w+)\(([\s\S]*?)\)\s*\]\s*<\|tool_call_end\|>/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const type = match[1].trim();
    if (!VALID_TOOL_TYPES.has(type)) continue;
    const params = parseParamsFromFunctionStyle(match[2]);
    calls.push({ type: type as ToolType, params });
  }
  return calls;
}

function parseFunctionStyleFormat(content: string): ToolCall[] {
  const calls: ToolCall[] = [];
  let stripped = content
    .replace(/<\|tool_call_start\|>[\s\S]*?<\|tool_call_end\|>/g, '')
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '');

  const regex = /(?<!\w)(\w+)\(([\s\S]*?)\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(stripped)) !== null) {
    const type = match[1].trim();
    if (!VALID_TOOL_TYPES.has(type)) continue;
    const params = parseParamsFromFunctionStyle(match[2]);
    if (Object.keys(params).length === 0) continue;
    calls.push({ type: type as ToolType, params });
  }
  return calls;
}

function parseToolNameFormat(content: string): ToolCall[] {
  const calls: ToolCall[] = [];

  const cleaned = content
    .replace(/```[\s\S]*?```/g, (match) => {
      const inner = match.replace(/```\w*\n?/, '').replace(/```$/, '');
      return inner;
    });

  const tryMatch = (text: string): void => {
    let searchIdx = 0;
    while (true) {
      const nameStart = text.indexOf('<tool_name>', searchIdx);
      if (nameStart === -1) break;
      const nameEnd = text.indexOf('</tool_name>', nameStart);
      if (nameEnd === -1) break;
      const type = text.substring(nameStart + 11, nameEnd).trim();
      if (!VALID_TOOL_TYPES.has(type)) { searchIdx = nameEnd + 12; continue; }

      // Look for JSON after </tool_name>
      const extracted = extractAndParseJSON(text, nameEnd + 12);
      if (extracted) {
        calls.push({ type: type as ToolType, params: extracted.params });
        searchIdx = extracted.endIdx;
      } else {
        searchIdx = nameEnd + 12;
      }
    }
  };

  tryMatch(content);
  if (calls.length === 0) {
    tryMatch(cleaned);
  }

  return calls;
}

function parseArgumentFormat(content: string): ToolCall[] {
  const calls: ToolCall[] = [];
  let searchIdx = 0;
  while (true) {
    const tcStart = content.indexOf('<tool_call>', searchIdx);
    if (tcStart === -1) break;
    const tcEnd = content.indexOf('</tool_call>', tcStart);
    if (tcEnd === -1) break;
    const block = content.substring(tcStart + 11, tcEnd);

    const nameMatch = block.match(/<tool_name>\s*(\w+)\s*<\/tool_name>/);
    if (!nameMatch) { searchIdx = tcEnd + 12; continue; }
    const type = nameMatch[1].trim();
    if (!VALID_TOOL_TYPES.has(type)) { searchIdx = tcEnd + 12; continue; }

    // Look for <arguments>...</arguments> with robust JSON extraction
    const argsMatch = block.match(/<arguments>\s*([\s\S]*?)\s*<\/arguments>/);
    if (argsMatch) {
      const parsed = safeParseJSON(argsMatch[1]);
      if (parsed) {
        calls.push({ type: type as ToolType, params: parsed });
        searchIdx = tcEnd + 12;
        continue;
      }
    }

    // Fallback: find JSON directly in block
    const extracted = extractAndParseJSON(block, nameMatch.index!);
    if (extracted) {
      calls.push({ type: type as ToolType, params: extracted.params });
    }
    searchIdx = tcEnd + 12;
  }
  return calls;
}

function parseJsonFormat(content: string): ToolCall[] {
  const calls: ToolCall[] = [];
  const jsonRegex = /({[\s\S]*?"type"\s*:\s*"(\w+)"[\s\S]*?})/g;
  let match: RegExpExecArray | null;
  while ((match = jsonRegex.exec(content)) !== null) {
    const type = match[2].trim();
    if (!VALID_TOOL_TYPES.has(type)) continue;
    try {
      const parsed = JSON.parse(match[1]);
      const { type: _t, ...params } = parsed;
      calls.push({ type: type as ToolType, params: normalizeToolParams(params) });
    } catch {
      // malformed
    }
  }
  return calls;
}

export function parseToolCalls(content: string): ToolCall[] {
  const allCalls: ToolCall[] = [];

  allCalls.push(...parseArgumentFormat(content));
  allCalls.push(...parseXmlFormat(content));
  allCalls.push(...parseAngleBracketFormat(content));
  allCalls.push(...parseToolNameFormat(content));
  allCalls.push(...parseFunctionStyleFormat(content));
  allCalls.push(...parseJsonFormat(content));

  // Deduplicate by type + params
  const seen = new Set<string>();
  return allCalls.filter(c => {
    const key = `${c.type}:${JSON.stringify(c.params)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function findToolCallErrors(content: string): string[] {
  const errors: string[] = [];

  // Detect unknown tool types in XML tool_call blocks
  const xmlBlockRegex = /<tool_call>([\s\S]*?)<\/tool_call>/g;
  let m: RegExpExecArray | null;
  while ((m = xmlBlockRegex.exec(content)) !== null) {
    const nameMatch = m[1].match(/<tool_name>\s*(\w+)\s*<\/tool_name>/);
    if (nameMatch) {
      const toolType = nameMatch[1].trim();
      if (!VALID_TOOL_TYPES.has(toolType)) {
        errors.push(`Unknown tool type "${toolType}" in <tool_call> block`);
      }
    } else if (m[1].includes('<tool_name>')) {
      // Has tool_name tag but couldn't parse — likely malformed
      errors.push('Malformed <tool_name> tag in <tool_call> block');
    }
  }

  // Detect unknown tool types in angle-bracket format
  const angleRegex = /<\|tool_call_start\|>\s*\[(\w+)\(/g;
  while ((m = angleRegex.exec(content)) !== null) {
    const toolType = m[1].trim();
    if (!VALID_TOOL_TYPES.has(toolType)) {
      errors.push(`Unknown tool type "${toolType}" in angle-bracket format`);
    }
  }

  // Detect unknown tool types in JSON format
  const jsonRegex = /"type"\s*:\s*"(\w+)"/g;
  while ((m = jsonRegex.exec(content)) !== null) {
    const toolType = m[1].trim();
    if (!VALID_TOOL_TYPES.has(toolType)) {
      errors.push(`Unknown tool type "${toolType}" in JSON format`);
    }
  }

  // Detect partial/incomplete tool_call tags (opening without closing)
  const openCount = (content.match(/<tool_call>/g) || []).length;
  const closeCount = (content.match(/<\/tool_call>/g) || []).length;
  if (openCount > closeCount) {
    errors.push(`Incomplete <tool_call>: ${openCount - closeCount} unclosed tag(s)`);
  }

  // Detect unclosed JSON braces after tool names
  const toolNameRegex = /<tool_name>\s*\w+\s*<\/tool_name>/g;
  while ((m = toolNameRegex.exec(content)) !== null) {
    const after = content.slice(m.index + m[0].length);
    const braceStart = after.indexOf('{');
    if (braceStart !== -1) {
      const afterBrace = after.slice(braceStart);
      const openBraces = (afterBrace.match(/\{/g) || []).length;
      const closeBraces = (afterBrace.match(/\}/g) || []).length;
      if (openBraces > closeBraces) {
        const snippet = afterBrace.slice(0, 60).replace(/\n/g, '\\n');
        errors.push(`Incomplete JSON after <tool_name>: \`${snippet}…\` (${openBraces - closeBraces} unclosed brace(s))`);
      }
    }
  }

  return errors;
}

export interface ParseResult {
  calls: ToolCall[];
  errors: string[];
}

export function parseToolCallsSafe(content: string): ParseResult {
  const calls = parseToolCalls(content);
  const errors = findToolCallErrors(content);
  return { calls, errors };
}

export function stripToolCallBlocks(content: string): string {
  let result = content;

  // Remove <tool_call>...</tool_call> blocks
  result = result.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '');

  // Remove bare <tool_name> + JSON (with or without trailing garbage)
  result = result.replace(/<tool_name>\s*\w+\s*<\/tool_name>[\s\S]*?(?=\n|$)/g, '');

  // Remove <tool_name> + <arguments> blocks (even with malformed JSON)
  result = result.replace(/<tool_name>\s*\w+\s*<\/tool_name>\s*<arguments>[\s\S]*?<\/arguments>/g, '');

  // Remove bare <tool_name> (unclosed or partial)
  result = result.replace(/<tool_name>\s*\w+\s*<\/tool_name>/g, '');

  // Remove bare <arguments> blocks
  result = result.replace(/<arguments>[\s\S]*?<\/arguments>/g, '');

  // Remove angle-bracket blocks
  result = result.replace(/<\|tool_call_start\|>[\s\S]*?<\|tool_call_end\|>/g, '');

  // Remove function-style tool calls
  result = result.replace(/\b(?:read_file|edit_file|execute_command|list_symbols|find_references|search_imports|summarize_file|explain_function|list_files|write_file|delegate_task|move_mouse|click_mouse|type_keyboard|press_key|grep_search|read_file_range|replace_block)\s*\([\s\S]*?\)\s*/g, '');

  // Remove JSON tool call objects
  result = result.replace(/{[\s\S]*?"type"\s*:\s*"(?:read_file|edit_file|execute_command|list_symbols|find_references|search_imports|summarize_file|explain_function|list_files|write_file|delegate_task|move_mouse|click_mouse|type_keyboard|press_key|grep_search|read_file_range|replace_block)"[\s\S]*?}/g, '');

  // Remove bare JSON after tool names that wasn't caught
  result = result.replace(/\{[^}]*"(?:filePath|file|path|newContent|content|command|cmd|symbol|module|functionName|taskId|text|key|x|y|query|extension|start_line|end_line|skeleton|target_snippet|replacement_snippet)"[^}]*\}/g, '');

  // Remove any leftover XML tags related to tools
  result = result.replace(/<\/?tool_call>/g, '');
  result = result.replace(/<\/?tool_name>/g, '');
  result = result.replace(/<\/?arguments>/g, '');
  result = result.replace(/<\|tool_call_start\|>/g, '');
  result = result.replace(/<\|tool_call_end\|>/g, '');

  // Remove markdown code fences wrapping tool calls
  result = result.replace(/```[\s\S]*?```/g, (match) => {
    if (hasToolSyntax(match)) return '';
    return match;
  });

  return result.trim();
}

export function hasToolSyntax(content: string): boolean {
  return (
    /<tool_call>/.test(content) ||
    /<\|tool_call_start\|>/.test(content) ||
    /<tool_name>\s*\w+\s*<\/tool_name>/.test(content) ||
    /<arguments>/.test(content) ||
    /\b(read_file|edit_file|execute_command|list_symbols|find_references|search_imports|summarize_file|explain_function|list_files|write_file|delegate_task|move_mouse|click_mouse|type_keyboard|press_key|grep_search|read_file_range|replace_block)\s*\(/.test(content) ||
    /"type"\s*:\s*"(?:read_file|edit_file|execute_command|list_symbols|find_references|search_imports|summarize_file|explain_function|list_files|write_file|delegate_task|move_mouse|click_mouse|type_keyboard|press_key|grep_search|read_file_range|replace_block)"/.test(content)
  );
}

export function containsOnlyToolSyntax(content: string): boolean {
  const stripped = stripToolCallBlocks(content);
  return !stripped || stripped.length === 0;
}

/**
 * Filters a single streamed LLM token fragment before it reaches the client.
 * Drops bracket-only artifacts — `<`, `>`, `<>`, `< >`, and newline-split
 * variants like `<\n>` — that models emit around tool/thinking markers, and
 * suppresses stray closing tool tags. This prevents ghost bubbles from ever
 * being rendered in the web chat.
 */
export function sanitizeStreamToken(text: string): string {
  if (!text) return '';
  const residual = text.trim();
  // `\s` covers spaces AND newlines, so `<\n>`, `< \n >`, `< >`, `<>`, `<`, `>`
  // are all caught here — the newline-split variant was previously missed.
  if (/^[<>\s\u200B-\u200D\uFEFF]+$/.test(residual)) return '';
  if (residual === '<' || residual === '>') return '';
  if (/^<\/(?:tool_call|tool_name|arguments|thinking|analysis)>$/.test(residual)) return '';
  return text;
}

// ── Sovereign Agent Engine Tools ──────────────────────

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.webp', '.avif',
  '.mp3', '.mp4', '.avi', '.mov', '.wmv', '.flv', '.mkv',
  '.zip', '.tar', '.gz', '.bz2', '.7z', '.rar',
  '.exe', '.dll', '.so', '.dylib', '.wasm',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.ttf', '.otf', '.woff', '.woff2', '.eot',
  '.o', '.obj', '.lib', '.a', '.class', '.jar',
  '.pyc', '.pyo',
]);

const EXCLUDED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '.turbo', '.cache', 'coverage', '.gemini',
]);

export function isWithinCwd(targetPath: string, cwd: string): boolean {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
  const raw = targetPath.trim();
  // UNC/device paths are never acceptable, on any platform.
  if (raw.startsWith('\\\\') || raw.startsWith('//')) return false;
  // For non-absolute inputs, apply the checks that differ per platform:
  // a Windows drive path is not absolute on POSIX, and backslash is a literal
  // character there, so "C:\..." and ".\..\x" must be rejected explicitly.
  if (!isAbsolute(raw)) {
    if (/^[A-Za-z]:/.test(raw) || raw.includes(':')) return false;
    if (raw.split(/[\\/]/).some((segment) => segment === '..')) return false;
  }

  const resolved = resolve(cwd, normalize(targetPath));
  const resolvedCwd = resolve(cwd);
  const rel = relative(resolvedCwd, resolved);
  return !rel.startsWith('..') && !rel.startsWith('\\..') && rel !== resolved;
}

function countExactOccurrences(haystack: string, needle: string): number {
  if (!needle || !haystack) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

// ── 1. grep_search ───────────────────────────────────

export interface GrepSearchParams {
  query: string;
  path?: string;
  extension?: string;
}

export function executeGrepSearch(
  params: GrepSearchParams | Record<string, any>,
  cwd: string = process.cwd(),
): string {
  const p = params as Record<string, any>;
  const rawQuery = p.query || p.pattern || p.search || '';
  const queryStr = String(rawQuery).trim();
  if (!queryStr) return 'Error: missing query parameter';

  const subPath = p.path || p.filePath || '';
  const targetDir = resolve(cwd, normalize(subPath));

  if (!isWithinCwd(targetDir, cwd)) {
    return 'Error: Path traversal blocked';
  }

  if (!existsSync(targetDir)) {
    return `Error: Directory not found: ${subPath}`;
  }

  const rawExt = p.extension || p.ext || '';
  const extFilter = rawExt
    ? (String(rawExt).startsWith('.') ? String(rawExt).toLowerCase() : '.' + String(rawExt).toLowerCase())
    : null;

  let regex: RegExp;
  try {
    regex = new RegExp(queryStr, 'i');
  } catch {
    const escaped = queryStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    regex = new RegExp(escaped, 'i');
  }

  const MAX_MATCHES = 30;
  const matches: string[] = [];
  let totalMatches = 0;

  function walk(currentDir: string): void {
    let entries;
    try {
      entries = readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const name = entry.name;
      if (EXCLUDED_DIRS.has(name)) continue;

      const fullPath = join(currentDir, name);

      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = extname(name).toLowerCase();
        if (BINARY_EXTENSIONS.has(ext) || ext === '.map') continue;
        if (extFilter && ext !== extFilter) continue;
        if (isProtectedFilePath(fullPath)) continue;

        let content = '';
        try {
          const stats = statSync(fullPath);
          if (stats.size > 1024 * 1024) continue; // Skip files > 1MB
          content = readFileSync(fullPath, 'utf-8');
        } catch {
          continue;
        }

        const relFilePath = relative(cwd, fullPath).replace(/\\/g, '/');
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (regex.test(line)) {
            totalMatches++;
            if (matches.length < MAX_MATCHES) {
              matches.push(`${relFilePath}:${i + 1}: ${line.trim()}`);
            }
          }
        }
      }
    }
  }

  walk(targetDir);

  if (matches.length === 0) {
    return `No matches found for "${queryStr}"`;
  }

  if (totalMatches > MAX_MATCHES) {
    const truncated = totalMatches - MAX_MATCHES;
    return `${matches.join('\n')}\n[Truncated: ${truncated} more matches found. Narrow your query]`;
  }

  return matches.join('\n');
}

// ── 2. read_file_range & extractSkeleton ──────────────

export function extractSkeleton(content: string): { line: number; text: string }[] {
  const rawLines = content.split(/\r?\n/);
  const items: { line: number; text: string }[] = [];

  let inBlockComment = false;
  let braceDepth = 0;
  let skippingUntilBraceDepth = -1;

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const trimmed = rawLine.trim();

    if (inBlockComment) {
      if (trimmed.includes('*/')) {
        inBlockComment = false;
      }
      continue;
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) {
        inBlockComment = true;
      }
      continue;
    }

    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#')) {
      continue;
    }

    const openBraces = (rawLine.match(/\{/g) || []).length;
    const closeBraces = (rawLine.match(/\}/g) || []).length;

    if (skippingUntilBraceDepth !== -1) {
      braceDepth += openBraces - closeBraces;
      if (braceDepth <= skippingUntilBraceDepth) {
        skippingUntilBraceDepth = -1;
      }
      continue;
    }

    if (braceDepth === 0) {
      const isImport = /^(import\s+|from\s+|const\s+.*=\s*require\(|require\()/.test(trimmed);
      const isDeclaration = /^(export\s+|function\s+|async\s+function\s+|class\s+|interface\s+|type\s+|enum\s+|def\s+|struct\s+|fn\s+|pub\s+)/.test(trimmed);
      const isTopConst = /^(const|let|var)\s+[A-Za-z0-9_$]+\s*=/.test(trimmed);

      if (isImport) {
        items.push({ line: i + 1, text: trimmed });
      } else if (isDeclaration || isTopConst) {
        let combinedHeader = trimmed;
        let lineIdx = i;
        let foundBrace = rawLine.includes('{');
        let opens = openBraces;
        let closes = closeBraces;

        if (!foundBrace && !trimmed.endsWith(';')) {
          for (let j = i + 1; j < Math.min(i + 6, rawLines.length); j++) {
            const nextTrimmed = rawLines[j].trim();
            if (rawLines[j].includes('{')) {
              foundBrace = true;
              opens = (rawLines[j].match(/\{/g) || []).length;
              closes = (rawLines[j].match(/\}/g) || []).length;
              const bIdx = rawLines[j].indexOf('{');
              combinedHeader += ' ' + rawLines[j].slice(0, bIdx).trim();
              i = j;
              break;
            } else if (nextTrimmed.endsWith(';')) {
              combinedHeader += ' ' + nextTrimmed;
              i = j;
              break;
            } else {
              combinedHeader += ' ' + nextTrimmed;
            }
          }
        }

        if (foundBrace && opens > closes) {
          const bIdx = combinedHeader.indexOf('{');
          const header = (bIdx !== -1 ? combinedHeader.slice(0, bIdx) : combinedHeader).trim();
          items.push({ line: lineIdx + 1, text: `${header} { ... }` });
          braceDepth += opens - closes;
          skippingUntilBraceDepth = 0;
        } else if (/:\s*$/.test(trimmed) && /^(def\s+|class\s+)/.test(trimmed)) {
          items.push({ line: lineIdx + 1, text: `${trimmed} ...` });
        } else {
          items.push({ line: lineIdx + 1, text: combinedHeader });
        }
      }
    }

    if (skippingUntilBraceDepth === -1) {
      braceDepth += openBraces - closeBraces;
      if (braceDepth < 0) braceDepth = 0;
    }
  }

  return items;
}

export interface ReadFileRangeParams {
  path: string;
  start_line?: number | string;
  end_line?: number | string;
  skeleton?: boolean | string;
}

export function executeReadFileRange(
  params: ReadFileRangeParams | Record<string, any>,
  cwd: string = process.cwd(),
): string {
  const p = params as Record<string, any>;
  const rel = p.path || p.filePath || p.file || '';
  if (!rel) return 'Error: missing path parameter';

  const filePath = resolve(cwd, normalize(rel));
  if (!isWithinCwd(rel, cwd) || !isWithinCwd(filePath, cwd)) {
    return `Error: Path "${rel}" is outside the working directory`;
  }

  if (!existsSync(filePath)) {
    return `Error: File not found: ${rel}`;
  }

  const ext = extname(filePath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) {
    return `Error: Binary file not readable: ${rel}`;
  }

  let content = '';
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch (err: unknown) {
    const e = err as Error;
    return `Error reading file: ${e.message}`;
  }

  const relPath = relative(cwd, filePath).replace(/\\/g, '/');
  const lines = content.split(/\r?\n/);
  const totalLines = lines.length;

  const isSkeleton = params.skeleton === true || params.skeleton === 'true';
  if (isSkeleton) {
    const skeletonItems = extractSkeleton(content);
    if (skeletonItems.length === 0) {
      const maxLines = Math.min(150, totalLines);
      const out = [`[File: ${relPath} | Lines 1-${maxLines} of ${totalLines}]`];
      for (let i = 1; i <= maxLines; i++) {
        out.push(`${i} | ${lines[i - 1]}`);
      }
      return out.join('\n');
    }
    const out = [`[File: ${relPath} | Lines 1-${totalLines} of ${totalLines}]`];
    for (const item of skeletonItems) {
      out.push(`${item.line} | ${item.text}`);
    }
    return out.join('\n');
  }

  let start = parseInt(String(params.start_line ?? 1), 10);
  if (isNaN(start) || start < 1) start = 1;

  let end = params.end_line !== undefined ? parseInt(String(params.end_line), 10) : undefined;
  if (end === undefined || isNaN(end)) {
    end = start + 150 - 1;
  }

  // Hard cap max 150 lines per call
  if (end - start + 1 > 150) {
    end = start + 150 - 1;
  }

  if (totalLines === 0) {
    return `[File: ${relPath} | Lines 0-0 of 0]`;
  }

  if (start > totalLines) start = totalLines;
  if (end > totalLines) end = totalLines;
  if (start < 1) start = 1;
  if (end < start) end = start;

  const out = [`[File: ${relPath} | Lines ${start}-${end} of ${totalLines}]`];
  for (let i = start; i <= end; i++) {
    out.push(`${i} | ${lines[i - 1]}`);
  }
  return out.join('\n');
}

// ── 3. replace_block ─────────────────────────────────

export interface ReplaceBlockParams {
  path: string;
  target_snippet: string;
  replacement_snippet: string;
}

export function executeReplaceBlock(
  params: ReplaceBlockParams | Record<string, any>,
  cwd: string = process.cwd(),
): string {
  const p = params as Record<string, any>;
  const rel = p.path || p.filePath || p.file || '';
  if (!rel) return 'Error: missing path parameter';

  const filePath = resolve(cwd, normalize(rel));
  if (!isWithinCwd(rel, cwd) || !isWithinCwd(filePath, cwd)) {
    return `Error: Path "${rel}" is outside the working directory`;
  }

  if (isProtectedFilePath(filePath)) {
    return `Error: ${PROTECTED_FILE_MESSAGE}`;
  }

  if (!existsSync(filePath)) {
    return `Error: File not found: ${rel}`;
  }

  const relPath = relative(cwd, filePath).replace(/\\/g, '/');

  const target = p.target_snippet ?? p.targetSnippet ?? p.target ?? p.old_snippet ?? p.old_code;
  if (typeof target !== 'string' || target === '') {
    return 'Error: missing target_snippet parameter';
  }

  const replacement = p.replacement_snippet ?? p.replacementSnippet ?? p.replacement ?? p.new_snippet ?? p.new_code ?? '';

  let content = '';
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch (err: unknown) {
    const e = err as Error;
    return `Error reading file: ${e.message}`;
  }

  let occurrences = countExactOccurrences(content, target);

  if (occurrences === 0) {
    const normContent = content.replace(/\r\n/g, '\n');
    const normTarget = target.replace(/\r\n/g, '\n');
    const normOccurrences = countExactOccurrences(normContent, normTarget);

    if (normOccurrences === 1) {
      const usesCRLF = content.includes('\r\n');
      const normReplacement = String(replacement).replace(/\r\n/g, '\n');
      const finalReplacement = usesCRLF ? normReplacement.replace(/\n/g, '\r\n') : normReplacement;
      const finalTarget = usesCRLF ? normTarget.replace(/\n/g, '\r\n') : normTarget;

      if (content.includes(finalTarget)) {
        content = content.replace(finalTarget, finalReplacement);
      } else {
        const replaced = normContent.replace(normTarget, normReplacement);
        content = usesCRLF ? replaced.replace(/\n/g, '\r\n') : replaced;
      }

      try {
        writeFileSync(filePath, content, 'utf-8');
      } catch (err: unknown) {
        const e = err as Error;
        return `Error writing file: ${e.message}`;
      }

      return `[Success: 1 occurrence replaced in ${relPath}]`;
    } else if (normOccurrences > 1) {
      occurrences = normOccurrences;
    }
  }

  if (occurrences === 0) {
    return 'Error: Target snippet not found in file. Use read_file_range to verify current lines.';
  }

  if (occurrences > 1) {
    return `Error: Target snippet is ambiguous (found ${occurrences} occurrences). Provide a larger snippet with surrounding context.`;
  }

  content = content.replace(target, String(replacement));
  try {
    writeFileSync(filePath, content, 'utf-8');
  } catch (err: unknown) {
    const e = err as Error;
    return `Error writing file: ${e.message}`;
  }

  return `[Success: 1 occurrence replaced in ${relPath}]`;
}

// ── 4. write_file ────────────────────────────────────

export interface WriteFileParams {
  path: string;
  content: string;
}

export function executeWriteFile(
  params: WriteFileParams | Record<string, any>,
  cwd: string = process.cwd(),
): string {
  const p = params as Record<string, any>;
  const rel = p.path || p.filePath || p.file || '';
  if (!rel) return 'Error: missing path parameter';

  const rawContent = p.content ?? p.newContent ?? p.new_content ?? '';
  const content = String(rawContent);

  const filePath = resolve(cwd, normalize(rel));
  if (!isWithinCwd(rel, cwd) || !isWithinCwd(filePath, cwd)) {
    return `Error: Path "${rel}" is outside the working directory`;
  }

  if (isProtectedFilePath(filePath)) {
    return PROTECTED_FILE_MESSAGE;
  }

  try {
    const parentDir = dirname(filePath);
    if (!existsSync(parentDir)) {
      mkdirSync(parentDir, { recursive: true });
    }
    writeFileSync(filePath, content, 'utf-8');
    const relPath = relative(cwd, filePath).replace(/\\/g, '/');
    return `[Success: wrote ${Buffer.byteLength(content, 'utf-8')} bytes to ${relPath}]`;
  } catch (err: unknown) {
    const e = err as Error;
    return `Error writing file: ${e.message}`;
  }
}

// ── Dispatch execution helper ────────────────────────

export async function executeToolCall(
  toolCall: ToolCall,
  cwd: string = process.cwd(),
): Promise<string> {
  switch (toolCall.type) {
    case 'grep_search':
      return executeGrepSearch(toolCall.params, cwd);
    case 'read_file_range':
      return executeReadFileRange(toolCall.params, cwd);
    case 'replace_block':
      return executeReplaceBlock(toolCall.params, cwd);
    case 'write_file':
      return executeWriteFile(toolCall.params, cwd);
    default:
      return `Unknown tool: ${toolCall.type}`;
  }
}

// ── Dual Schemas (OpenAI & Gemini) ───────────────────

export const SOVEREIGN_TOOL_DEFINITIONS = [
  {
    name: 'grep_search',
    description: 'Search workspace files for a string or regex pattern. Fast, token-efficient search returning up to 30 matches with path, line number, and snippet.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Substring or regular expression to search for across files.',
        },
        path: {
          type: 'string',
          description: 'Optional relative directory path to limit search scope (defaults to workspace root).',
        },
        extension: {
          type: 'string',
          description: 'Optional file extension filter, e.g. ".ts", ".py", ".json".',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_file_range',
    description: 'Read a specific window of lines or top-level structural skeleton from a file. Hard-capped at 150 lines per call to prevent context blowout.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path of the file to read.',
        },
        start_line: {
          type: 'integer',
          description: 'Starting line number (1-indexed, default: 1).',
        },
        end_line: {
          type: 'integer',
          description: 'Ending line number (inclusive, capped at start_line + 150).',
        },
        skeleton: {
          type: 'boolean',
          description: 'When true, extracts top-level declarations (imports, interfaces, types, classes, functions) with collapsed bodies { ... }.',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'replace_block',
    description: 'Surgically replace an exact code block in a file. Requires exact 1-occurrence match of target_snippet to guarantee deterministic edits.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path of the file to modify.',
        },
        target_snippet: {
          type: 'string',
          description: 'Exact block of code to find and replace. Must match exactly once.',
        },
        replacement_snippet: {
          type: 'string',
          description: 'New code block to insert in place of target_snippet.',
        },
      },
      required: ['path', 'target_snippet', 'replacement_snippet'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a new file or completely overwrite an existing file with the provided content. Automatically creates parent directories.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path inside the active workspace where the file should be written.',
        },
        content: {
          type: 'string',
          description: 'Full textual content to write to the file.',
        },
      },
      required: ['path', 'content'],
    },
  },
];

export function getOpenAIToolSchemas() {
  return SOVEREIGN_TOOL_DEFINITIONS.map(tool => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

export function getGeminiToolDeclarations() {
  return SOVEREIGN_TOOL_DEFINITIONS.map(tool => ({
    name: tool.name,
    description: tool.description,
    parameters: {
      type: 'OBJECT',
      properties: Object.fromEntries(
        Object.entries(tool.parameters.properties).map(([key, prop]: [string, any]) => [
          key,
          {
            type: prop.type === 'integer' ? 'INTEGER' : prop.type === 'boolean' ? 'BOOLEAN' : 'STRING',
            description: prop.description,
          },
        ])
      ),
      required: tool.parameters.required,
    },
  }));
}
