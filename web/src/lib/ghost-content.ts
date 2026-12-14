/**
 * Ghost-message eradication (shared).
 *
 * Detects messages whose content is ONLY brackets / whitespace / invisible
 * chars / HTML-entity brackets ("<", ">", "<>", "< >", "&lt;&gt;", unicode
 * angle brackets) and scrubs raw LLM bracket tokens from streaming text.
 *
 * Used at EVERY boundary: localStorage load, session switch, render
 * (MessageBubble) and SSE streaming, so a ghost artifact never renders.
 */

export function isGhostContent(value: string | null | undefined): boolean {
  const contentStr = typeof value === 'string' ? value.trim() : '';
  if (!contentStr) return true;
  if (/^[\s<>]+$/.test(contentStr)) return true;
  if (/^[<>\s\u200B-\u200D\uFEFF]+$/.test(contentStr)) return true;
  if (contentStr === '<' || contentStr === '>' || contentStr === '<>' || contentStr === '< >') return true;
  if (contentStr === '&lt;' || contentStr === '&gt;' || contentStr === '&lt;&gt;' || contentStr === '&lt; &gt;') return true;
  if (contentStr.includes('&lt;&gt;') || contentStr.includes('&lt; &gt;') || contentStr.includes('< >')) return true;
  if (/^\s*[\u3008\u3009\u2329\u232A\uFE64\uFE65\u276E\u276F\u2039\u203A\uFF1C\uFF1E\u2750\u2751\u2752\u2753\u2754\u2755\u2756\u2757\u2758\u2759\u275A\u275B\u275C\u275D\u275E\u275F\u2760\u2761\u2762\u2763\u2764\u2765\u2766\u2767\u2768\u2769\u276A\u276B\u276C\u276D\u276E\u276F]+\s*$/.test(contentStr)) return true;
  return false;
}

/**
 * Scrubs raw LLM bracket tokens out of accumulated streaming text BEFORE it
 * reaches message state: drops XML/HTML-ish tags (<tool_call>, </tool_name>,
 * etc.) and removes whole lines that are pure bracket artifacts.
 *
 * The not-yet-complete final line is left untouched while streaming so markers
 * like Markdown blockquotes ("> note") and comparisons are never corrupted by a
 * partial "<" or ">" token - the render layer's isGhostContent still guarantees
 * a pure-ghost message never paints.
 */
export function scrubBracketArtifacts(text: string, options?: { allLines?: boolean }): string {
  if (!text) return '';
  const cleaned = text
    .replace(/<\s*[\r\n\s]*>\s*/g, '')
    .replace(/<\/?[a-zA-Z][^<>]*>/g, '')
    .replace(/&lt;\s*(?:[\r\n\s]*)?&gt;/g, '');
  const lines = cleaned.split('\n');
  const hasTrailingNewline = /[\n\r]$/.test(cleaned);
  const protectedLines = options?.allLines || hasTrailingNewline ? 0 : 1;
  const scrubbed = lines.slice(0, lines.length - protectedLines).map(l => (isGhostContent(l) ? '' : l));
  const kept = lines.slice(lines.length - protectedLines);
  return [...scrubbed, ...kept].join('\n');
}
