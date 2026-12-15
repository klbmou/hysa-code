const DANGEROUS_PATTERNS: RegExp[] = [
  /^rm\s+-[rf]/i, /^rm\s+\//i,
  /^del\s+/i, /^rd\s+\/s/i, /^rmdir\s+\/s/i,
  /^format\s+/i, /^sudo\s+(rm|dd|mkfs|fdisk|shutdown|reboot|poweroff)/i,
  /^dd\s+/i, /^mkfs/i, /^fdisk\s+/i, /^pvcreate/i,
  /^chmod\s+-?r?\s*777/i,
  /^chown\s+/i,
  /^:\(\)\{/,
  />.*\/dev\/(sda|sdb|sdc|nvme|hd)/,
  /npm.*--force.*install/i,
  /pip.*--force-reinstall/i,
  /Remove-Item/i,
  /git\s+reset\s+--hard/i,
  /git\s+clean/i,
  /npm\s+publish/i,
  /--force\b/,
];

const SAFE_PATTERNS: RegExp[] = [
  /^npm\s+(run|test|build|start|ci|audit|ls|outdated)\b/i,
  /^cargo\s+(build|test|check|run|clippy|fmt)\b/i,
  /^go\s+(build|test|run|mod|fmt|vet)\b/i,
  /^pip(3)?\s+(list|show|freeze)\b/i,
  /^tsx\s+/i,
  /^tsc\s+/i,
  /^vitest\s+/i,
  /^jest\s+/i,
  /^mocha\s+/i,
  // Read-only git only: state-changing subcommands are handled below.
  /^git\s+(status|log|diff|show|blame)\b/i,
  /^ls\b/i, /^dir\b/i, /^pwd\b/i, /^whoami\b/i, /^which\s+/i,
  /^cat\s+/i, /^type\s+/i, /^head\s+/i, /^tail\s+/i,
  /^echo\s+/i, /^printf\s+/i,
  /^cd\s+/i,
  /^rg\s+/i, /^grep\s+/i, /^find\s+/i,
  /^sort\s+/i, /^uniq\s+/i, /^wc\s+/i,
  /^date\s+/i, /^time\s+/i,
  /^uname\s+/i, /^hostname\s+/i,
];

const CAUTION_PATTERNS: RegExp[] = [
  /^git\s+(push\s+--force|reset|rebase|merge|cherry-pick)\b/i,
  // State-changing git subcommands: never auto-safe.
  /^git\s+(add|commit|pull|checkout|switch|stash|branch|restore|tag|remote)\b/i,
  // Filesystem mutations: overwrite or move arbitrary destinations.
  /^(cp|copy|mv|move|mkdir|md|robocopy|xcopy)\s+/i,
  // Environment dumps/wrappers can print or override secrets.
  /^(env|printenv)\b/i,
  // `git push` can publish code/credentials — never auto-safe.
  /^git\s+push\b/i,
  /^rm\s+/i,
  /^del\s+/i,
  // Package installs run lifecycle/postinstall scripts.
  /^npm\s+(install|i|add|uninstall|remove|prune|audit\s+fix)\b/i,
  /^npx\s+/i,
  /^pip(3)?\s+(install|uninstall|download)\b/i,
  // Interpreters and network fetchers execute/ingest arbitrary content.
  /^node\s+/i,
  /^python3?\s+/i,
  /^curl\s+/i,
  /^wget\s+/i,
  /^docker\s+(rm|rmi|system\s+prune|volume\s+rm)\b/i,
  /^kill\s+/i,
  /^taskkill\s+/i,
];

/** Unquoted shell output/input redirection (`>`, `>>`, `<`, heredoc). */
function hasShellRedirection(segment: string): boolean {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && (ch === '>' || ch === '<')) return true;
  }
  return false;
}

/** Download-then-execute pipe (e.g. `curl <url> | bash`), detected on the full command line. */
const PIPE_TO_SHELL_RE = /\b(curl|wget|Invoke-WebRequest|iwr)\b[^;&|\n]*\|\s*\b(bash|sh|zsh|cmd|powershell|pwsh)\b/i;

/** Any pipe into a shell/interpreter executes unfiltered stdin (`echo … | sh`). */
const PIPE_TO_INTERPRETER_RE = /\|\s*(?:bash|sh|zsh|dash|cmd|powershell|pwsh|node|python3?|perl|ruby|php)\b/i;

/**
 * Shell-execution wrapper prefixes whose quoted payload must be re-classified
 * (`bash -c "…"`, `cmd /c …`, `powershell -Command "…"`). Anchored segment-only
 * patterns cannot see through these, so we unwrap and classify recursively.
 */
const SHELL_WRAPPER_RE = /^(?:bash|sh|zsh|dash|cmd|powershell|pwsh)(?:\.exe)?\s+/i;

/** Process substitution — `bash <(curl …)` executes the FD as a script. */
const PROCESS_SUBSTITUTION_RE = /\b(?:bash|sh|zsh|dash)\s+<\s*\(/i;

/** Base64-obfuscated PowerShell — `powershell -EncodedCommand <b64>`. */
const ENCODED_SHELL_RE = /\b(?:powershell|pwsh)\b[^\n]*\s-(?:enc|encodedcommand)\b/i;

/** Arbitrary code-execution primitive. */
const INVOKE_EXPRESSION_RE = /\bInvoke-Expression\b/i;

/** Shell eval of a command substitution — `eval "$(curl …)"` executes fetched output. */
const EVAL_SUBSTITUTION_RE = /\beval\s+["']?\$\(/i;

/**
 * Interpreters invoked with a code payload that reaches a code-exec / shell
 * primitive (`python3 -c "os.system('rm -rf /')"`, `node -e "execSync(...)"`).
 * SAFE_PATTERNS (/^python3?\s+/ , /^node\s+/) would short-circuit these to
 * `safe`, so detection runs on the full command line instead.
 */
function isDangerousCodeExec(command: string): boolean {
  if (!/^(?:python3?|node|perl|ruby|php|bash|sh|zsh|dash)\b[^\n]*\s-(?:c|e|r)\b/i.test(command)) return false;
  return /(?:os\.(?:system|popen)|subprocess|child_process|execSync|spawnSync|\bexec\(|Remove-Item|\brm\s+-[rf])/i.test(command);
}

const MAX_UNWRAP_DEPTH = 8;

/** Download-then-execute across a `&&`/`;` chain: `wget … && bash file`. */
function isDownloadThenExecute(segments: string[]): boolean {
  let sawDownload = false;
  for (const seg of segments) {
    if (/^(?:curl|wget)\s+/i.test(seg)) {
      sawDownload = true;
    } else if (sawDownload && /^(?:bash|sh|zsh|dash)\b/i.test(seg)) {
      return true;
    }
  }
  return false;
}

/** Strip one layer of outer shell quotes from a string if present. */
function stripShellQuotes(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length < 2) return trimmed;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Extract the payload of a shell-exec wrapper (`bash -c "…"`, `cmd /d /s /c …`,
 * `powershell -NoProfile -Command "…"`). Returns null when there is no wrapper
 * or no payload token following the final command qualifier.
 */
function unwrapShellWrapper(segment: string): string | null {
  if (!SHELL_WRAPPER_RE.test(segment)) return null;
  const rest = segment.replace(SHELL_WRAPPER_RE, '');
  const tokens = rest.split(/\s+/).filter(Boolean);
  let valueStart = -1;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i].toLowerCase();
    if (t === '-c' || t === '/c' || t === '-command') valueStart = i + 1;
  }
  if (valueStart <= 0 || valueStart >= tokens.length) return null;
  return stripShellQuotes(tokens.slice(valueStart).join(' '));
}

export type CommandSafety = 'safe' | 'dangerous' | 'caution' | 'unknown';

export interface CommandAnalysis {
  safety: CommandSafety;
  segments: string[];
  segmentSafety: CommandSafety[];
  interpolations: string[];
  dangerousSegments: string[];
  hasChaining: boolean;
}

/**
 * Split a shell command into independently-classified segments.
 * Splits on `;`, `&`, `&&`, `||`, `|` and newlines at top level only —
 * quoted strings and `$( ... )` substitutions are preserved as literals.
 */
function splitCommandSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let subDepth = 0;
  let sawSeparator = false;

  const flush = () => {
    const seg = current.trim();
    if (seg) segments.push(seg);
    current = '';
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inDouble) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '$' && command[i + 1] === '(') {
        subDepth++;
        current += ch;
        continue;
      }
      if (ch === ')' && subDepth > 0) {
        subDepth--;
        current += ch;
        continue;
      }
      if (subDepth === 0 && (ch === ';' || ch === '&' || ch === '|' || ch === '\n')) {
        sawSeparator = true;
        flush();
        if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && command[i + 1] === '|')) i++;
        continue;
      }
    }
    current += ch;
  }
  flush();
  void sawSeparator;
  return segments;
}

/**
 * Extract `$( ... )` and backtick command substitutions for recursive
 * classification (bash / PowerShell interpolation).
 */
function extractInterpolations(command: string): string[] {
  const inner: string[] = [];
  const backtickRe = /`([^`]+)`/g;
  let m: RegExpExecArray | null;
  while ((m = backtickRe.exec(command)) !== null) {
    const sub = m[1].trim();
    if (sub) inner.push(sub);
  }
  let depth = 0;
  let start = -1;
  for (let i = 0; i < command.length; i++) {
    if (command[i] === '$' && command[i + 1] === '(') {
      if (depth === 0) start = i + 2;
      depth++;
      i++;
      continue;
    }
    if (command[i] === ')' && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        const sub = command.slice(start, i).trim();
        if (sub) inner.push(sub);
        start = -1;
      }
    }
  }
  return inner;
}

/** Paths whose CONTENT is secret: reading them must never be "safe". */
const SENSITIVE_PATH_RE = /(^|[\s"'=:\\/])(\.env(\.|\s|$|[\\/])|\.ssh([\\/]|\s|$)|[^\s]*\.pem\b|id_rsa|id_dsa|id_ed25519|credentials(\.json)?|\.hysa([\\/]|\s|$)|HYSA_MEMORY\.json)/i;

/** Read-only commands that could read a secret file. */
const READER_RE = /^(cat|type|more|less|head|tail|grep|rg|Get-Content|gc|Select-String|find|findstr)\b/i;

function classifySegment(segment: string, depth: number = 0): CommandSafety {
  for (const pattern of DANGEROUS_PATTERNS) {
    if (pattern.test(segment)) return 'dangerous';
  }
  // Reading a secret file is never safe, however harmless the command looks.
  if (READER_RE.test(segment) && SENSITIVE_PATH_RE.test(segment)) return 'dangerous';
  // find can delete, execute or write via its action flags.
  if (/^find\b/i.test(segment) && /\s-(delete|exec|execdir|ok|fprint|fprint0|fprintf|ls)\b/i.test(segment)) return 'dangerous';
  // Redirection writes to attacker-chosen paths or reads arbitrary files —
  // force approval even for otherwise-safe commands (`echo … > ~/.bashrc`).
  if (hasShellRedirection(segment)) return 'caution';
  for (const pattern of SAFE_PATTERNS) {
    if (pattern.test(segment)) return 'safe';
  }
  for (const pattern of CAUTION_PATTERNS) {
    if (pattern.test(segment)) return 'caution';
  }
  // Hardening: re-classify the payload of shell-exec wrappers. Anchored
  // segment patterns can never see through `bash -c "rm -rf /"`, so the
  // wrapper is unwrapped and its inner command classified recursively
  // (handles chaining, interpolation, and pipe-to-shell inside the quotes).
  // `depth` is a real recursion counter incremented on each unwrap and capped
  // at MAX_UNWRAP_DEPTH so arbitrarily deep wrapper nesting terminates.
  if (depth < MAX_UNWRAP_DEPTH && SHELL_WRAPPER_RE.test(segment)) {
    const inner = unwrapShellWrapper(segment);
    if (inner !== null) {
      const innerSafety = analyzeCommand(inner, depth + 1).safety;
      if (innerSafety === 'dangerous' || innerSafety === 'caution') return innerSafety;
    }
  }
  return 'unknown';
}

export function analyzeCommand(command: string, depth: number = 0): CommandAnalysis {
  const normalized = command.trim();
  const segments = splitCommandSegments(normalized);
  const interpolations = extractInterpolations(normalized);

  const classifyAtDepth = (seg: string) => classifySegment(seg, depth);
  const segmentSafety = segments.map(classifyAtDepth);
  const interpSegments = interpolations.map(i => splitCommandSegments(i)).flat();
  const interpolationSafety = interpSegments.map(classifyAtDepth);

  const all = [...segmentSafety, ...interpolationSafety];
  const dangerousSegments = segments.filter((_, i) => segmentSafety[i] === 'dangerous');

  // Pipe-to-shell download execution (curl … | bash) is erased by segment
  // splitting, so detect it on the full command line: segment-level patterns
  // can never flag it and `bash` alone is a legitimate tool.
  const pipeToShell = PIPE_TO_SHELL_RE.test(normalized);
  const pipeToInterpreter = PIPE_TO_INTERPRETER_RE.test(normalized);
  // Full-command wrapper/obfuscation detections that segment classification
  // cannot reach: process substitution, base64 PowerShell, and IEX.
  const processSubstitution = PROCESS_SUBSTITUTION_RE.test(normalized);
  const encodedShell = ENCODED_SHELL_RE.test(normalized);
  const invokeExpression = INVOKE_EXPRESSION_RE.test(normalized);
  // eval of a command substitution and interpreter `-c`/`-e` code-exec payloads
  // that reach shell/primitives — both invisible to anchored segment patterns.
  const evalSubstitution = EVAL_SUBSTITUTION_RE.test(normalized);
  const codeExec = isDangerousCodeExec(normalized);

  let safety: CommandSafety;
  if (pipeToShell || pipeToInterpreter || processSubstitution || encodedShell || invokeExpression || evalSubstitution || codeExec || isDownloadThenExecute(segments)) {
    safety = 'dangerous';
  } else if (segments.length === 0 && interpolations.length === 0) {
    safety = 'unknown';
  } else if (all.length === 0) {
    safety = 'unknown';
  } else if (all.some(s => s === 'dangerous')) {
    safety = 'dangerous';
  } else if (all.some(s => s === 'caution')) {
    safety = 'caution';
  } else if (all.every(s => s === 'safe')) {
    safety = 'safe';
  } else {
    safety = 'unknown';
  }

  return {
    safety,
    segments,
    segmentSafety,
    interpolations,
    dangerousSegments: pipeToShell
      ? [...dangerousSegments, 'pipe-to-shell']
      : pipeToInterpreter
      ? [...dangerousSegments, 'pipe-to-interpreter']
      : processSubstitution
      ? [...dangerousSegments, 'process-substitution']
      : encodedShell
      ? [...dangerousSegments, 'encoded-shell']
      : invokeExpression
      ? [...dangerousSegments, 'invoke-expression']
      : evalSubstitution
      ? [...dangerousSegments, 'eval-substitution']
      : codeExec
      ? [...dangerousSegments, 'code-exec']
      : isDownloadThenExecute(segments)
      ? [...dangerousSegments, 'download-then-execute']
      : dangerousSegments,
    hasChaining: segments.length > 1,
  };
}

export function classifyCommand(command: string): CommandSafety {
  return analyzeCommand(command).safety;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label?: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      const id = setTimeout(() => {
        clearTimeout(id);
        reject(new Error(`${label || 'Operation'} timed out after ${ms}ms`));
      }, ms);
    }),
  ]);
}

export function formatCommandOutput(stdout: string, maxLines: number = 80): string {
  const lines = stdout.split('\n');
  if (lines.length <= maxLines) return stdout;
  const head = lines.slice(0, Math.floor(maxLines / 2));
  const tail = lines.slice(-Math.floor(maxLines / 2));
  return [...head, `... (${lines.length - maxLines} lines truncated)`, ...tail].join('\n');
}
