/**
 * HYSA Cognitive Pipeline — Triple Performance Tier Benchmark
 *
 * Run: node ./node_modules/tsx/dist/cli.mjs scripts/benchmark-modes.ts
 * (or: npx tsx scripts/benchmark-modes.ts)
 *
 * Sends 3 identical benchmark queries through Flash / Pro / Ultra and outputs
 * a formatted comparison table covering latency, reasoning depth (output
 * length), self-correction logs (Ultra) and search context hits (Pro).
 *
 * All orchestration passes run on the shared Fast Flash model (pinned via
 * createPipelineClient/) so the tiers differ only in orchestration depth, not
 * API cost. Set HYSA_E2E_TEST_PROVIDER=true for a deterministic (offline) run.
 */
import { loadConfig } from '../src/config/keys.js';
import { resolveHysaModel, applyModelDirective } from '../src/server/modelRouter.js';
import { createPipelineClient } from '../src/ai/router.js';
import { runProPipeline, runUltraPipeline } from '../src/ai/router.js';
import type { CognitivePipelineResult, CognitivePipelineOptions } from '../src/ai/router.js';
import type { Message } from '../src/ai/types.js';

interface BenchCell {
  latencyMs: number;
  outputChars: number;
  passes: number;
  searchHits?: number;
  selfCorrection?: { refinedFrom: number; refinedTo: number };
  error?: string;
}

interface BenchRow {
  query: string;
  flash?: BenchCell;
  pro?: BenchCell;
  ultra?: BenchCell;
}

const BENCH_QUERIES: { name: string; messages: Message[] }[] = [
  {
    name: 'Simple coding',
    messages: [{ role: 'user', content: 'Write a JavaScript function that returns the first n numbers of the Fibonacci sequence.' }],
  },
  {
    name: 'Context inquiry',
    messages: [{ role: 'user', content: 'What are the key improvements in the latest React release for concurrent rendering? Provide a practical summary.' }],
  },
  {
    name: 'Complex refactoring',
    messages: [{ role: 'user', content: 'Refactor this code for performance and readability, explaining each change:\n```js\nfunction process(items){\n  let out=[];\n  for(let i=0;i<items.length;i++){\n    if(items[i]>0){\n      out.push(items[i]*2);\n    }\n  }\n  return out;\n}\n```' }],
  },
];

const DETERMINISTIC = process.env.HYSA_E2E_TEST_PROVIDER === 'true';

function collectWriter(): { write: (e: string) => void; events: string[] } {
  const events: string[] = [];
  return { write: (e: string) => events.push(e), events };
}

async function runFlashBench(config: Awaited<ReturnType<typeof loadConfig>>, messages: Message[], systemPrompt: string): Promise<BenchCell> {
  const started = performance.now();
  const client = createPipelineClient(config);
  let output = '';
  if (client.sendMessageStream) {
    await client.sendMessageStream(messages, systemPrompt, e => {
      if (e.type === 'token') output += e.text;
    });
  } else {
    const r = await client.sendMessage(messages, systemPrompt);
    output = r.message || '';
  }
  return { latencyMs: Math.round(performance.now() - started), outputChars: output.length, passes: 1 };
}

async function runProBench(
  config: Awaited<ReturnType<typeof loadConfig>>,
  systemPrompt: string,
  messages: Message[],
): Promise<BenchCell> {
  const writer = collectWriter();
  const opts: CognitivePipelineOptions = { config, messages, systemPrompt, writeEvent: writer.write };
  const started = performance.now();
  let result: CognitivePipelineResult;
  try {
    result = await runProPipeline(opts);
  } catch (err) {
    return { latencyMs: Math.round(performance.now() - started), outputChars: 0, passes: 2, error: (err as Error).message };
  }
  const searchHits = result.searchContext?.resultCount ?? 0;
  return {
    latencyMs: Math.round(performance.now() - started),
    outputChars: result.message.length,
    passes: 2,
    searchHits,
  };
}

async function runUltraBench(
  config: Awaited<ReturnType<typeof loadConfig>>,
  systemPrompt: string,
  messages: Message[],
): Promise<BenchCell> {
  const writer = collectWriter();
  const opts: CognitivePipelineOptions = { config, messages, systemPrompt, writeEvent: writer.write };
  const started = performance.now();
  let result: CognitivePipelineResult;
  try {
    result = await runUltraPipeline(opts);
  } catch (err) {
    return { latencyMs: Math.round(performance.now() - started), outputChars: 0, passes: 3, error: (err as Error).message };
  }
  return {
    latencyMs: Math.round(performance.now() - started),
    outputChars: result.message.length,
    passes: 3,
    selfCorrection: result.selfCorrection,
  };
}

function pad(s: string, width: number): string {
  const str = String(s);
  return str.length >= width ? str : str + ' '.repeat(width - str.length);
}

function padStart(s: string, width: number): string {
  const str = String(s);
  return str.length >= width ? str : ' '.repeat(width - str.length) + str;
}

function formatCell(cell: BenchCell | undefined, width: number): string {
  if (!cell) return pad('—', width);
  if (cell.error) {
    return pad('ERROR: ' + cell.error.slice(0, 28), width);
  }
  const parts = [
    `${cell.latencyMs} ms`,
    `out:${cell.outputChars} ch`,
    `passes:${cell.passes}`,
  ];
  if (cell.searchHits !== undefined) parts.push(`hits:${cell.searchHits}`);
  if (cell.selfCorrection) parts.push(`refine ${cell.selfCorrection.refinedFrom}→${cell.selfCorrection.refinedTo} ch`);
  return pad(parts.join(' | '), width);
}

async function main(): Promise<void> {
  console.log('=== benchmark:modes ===');
  const config = loadConfig();
  if (!config) {
    console.log('[FAIL] No HYSA configuration found. Run `hysa config` first.');
    console.log('=== benchmark:modes FAILED ===');
    process.exit(1);
  }
  if (DETERMINISTIC) {
    console.log('[OK] Deterministic mode active (HYSA_E2E_TEST_PROVIDER=true) — no live model calls.');
  }

  const flashModel = resolveHysaModel('hysa-3.5-flash');
  const baseSystem = `You are HYSA, a direct sovereign technical assistant. Answer concisely and precisely.`;
  const systemPrompt = applyModelDirective(baseSystem, flashModel);

  console.log(`[OK] Provider: ${config.currentProvider} | Upstream (flash pass): ${config.currentModel}`);
  console.log('[OK] 3 queries x 3 modes (flash/pro/ultra). Sequential execution.\n');

  const rows: BenchRow[] = [];
  for (const q of BENCH_QUERIES) {
    console.log(`Running: ${q.name} ...`);
    const row: BenchRow = { query: q.name };
    try {
      row.flash = await runFlashBench(config, q.messages, systemPrompt);
    } catch (err) {
      row.flash = { latencyMs: -1, outputChars: 0, passes: 1, error: (err as Error).message };
    }
    try {
      row.pro = await runProBench(config, systemPrompt, q.messages);
    } catch (err) {
      row.pro = { latencyMs: -1, outputChars: 0, passes: 2, error: (err as Error).message };
    }
    try {
      row.ultra = await runUltraBench(config, systemPrompt, q.messages);
    } catch (err) {
      row.ultra = { latencyMs: -1, outputChars: 0, passes: 3, error: (err as Error).message };
    }
    rows.push(row);
  }

  const w0 = 22;
  const w = 52;
  console.log('─'.repeat(w0 + w * 3 + 4));
  console.log(`${pad('Query', w0)}| ${pad('FLASH (1 pass)', w)}| ${pad('PRO (2 passes)', w)}|  ${pad('ULTRA (3 passes)', w)}`);
  console.log('─'.repeat(w0 + w * 3 + 4));
  for (const r of rows) {
    const line =
      pad(r.query, w0) +
      '| ' + padStart(formatCell(r.flash, w - 2), w) +
      '| ' + padStart(formatCell(r.pro, w - 2), w - 1) +
      '|  ' + formatCell(r.ultra, w - 2);
    console.log(line);
  }
  console.log('─'.repeat(w0 + w * 3 + 4));
  console.log('\n[OK] Latency = total execution ms | out = answer length (reasoning depth) | passes = model passes | hits = search context results | refine = draft → final length.');

  const anyError = rows.some(r => [r.flash, r.pro, r.ultra].some(c => c?.error));
  if (anyError) {
    console.log('\n[WARN] One or more cells hit provider errors (rate limits / network).');
    console.log('=== benchmark:modes FAILED ===');
    process.exit(1);
  }
  console.log('\n=== benchmark:modes PASSED ===');
  process.exit(0);
}

void main();