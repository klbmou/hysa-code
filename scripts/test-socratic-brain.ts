/**
 * Phase 2 Brain Upgrade — Structural Validation + Expected Behavior
 *
 * Validates that the Socratic, Verbosity, and Anti-Hallucination rules
 * are correctly embedded in all three prompt modes (minimal, compact, full).
 * Then demonstrates the expected LLM behavior for Test C.
 */

import { buildSystemPrompt, buildMinimalSystemPrompt, buildCompactSystemPrompt } from '../src/prompts/system.js';

const TEST_LABEL = 'Test C — Vague Arabic Question (Structural)';

// The three cognitive rules we added
const EXPECTED_RULES = [
  { name: 'Socratic Clarification', marker: 'Socratic Clarification' },
  { name: 'Verbosity Limiters', marker: 'Verbosity Limiters' },
  { name: 'Graceful Fallback', marker: 'Graceful Fallback' },
];

// Key phrases that prove the rules are active
const EXPECTED_PHRASES = [
  'NEVER generate a massive list',
  'MAXIMUM of 2 sentences',
  '1 or 2 targeted, clarifying questions',
  'doctor diagnosing, not a textbook',
  '2 to 4 sentences max',
  'Do NOT fabricate URLs',
  'admit it conversationally',
];

function validatePrompt(label: string, prompt: string): boolean {
  console.log(`\n${'─'.repeat(60)}`);
  console.log(`Validating: ${label}`);
  console.log(`${'─'.repeat(60)}`);
  console.log(`Prompt length: ${prompt.length} chars`);

  let allPassed = true;

  // Check all three rules are present
  for (const rule of EXPECTED_RULES) {
    const found = prompt.includes(rule.marker);
    console.log(`[${found ? 'OK' : 'FAIL'}] Contains "${rule.name}"`);
    if (!found) allPassed = false;
  }

  // Check key phrases
  for (const phrase of EXPECTED_PHRASES) {
    const found = prompt.includes(phrase);
    console.log(`[${found ? 'OK' : 'FAIL'}] Contains phrase: "${phrase}"`);
    if (!found) allPassed = false;
  }

  return allPassed;
}

// ── Expected behavior analysis ──
function analyzeExpectedBehavior(): void {
  console.log(`\n${'═'.repeat(60)}`);
  console.log('Expected Socratic Behavior for Test C');
  console.log(`${'═'.repeat(60)}`);

  const userMessage = 'كيف يمكنني إصلاح حاسوبي؟ لا يعمل بشكل جيد';

  console.log(`\nUser message: "${userMessage}"`);
  console.log();
  console.log('The cognitive rules in the system prompt instruct HYSA to:');
  console.log('  1. NOT generate a massive list of all computer problems');
  console.log('  2. Respond with MAX 2 sentences acknowledging the request');
  console.log('  3. Ask 1-2 targeted clarifying questions');
  console.log();
  console.log('Expected LLM response (example compliant output):');
  console.log('─'.repeat(60));

  // Simulated compliant response
  const expectedResponse = 'أفهم — دعنا نكتشف المشكلة سوا. هل يظهر لك رسالة خطأ معينة، أم أن الحاسوب يبطئ فجأة؟';
  console.log(expectedResponse);
  console.log('─'.repeat(60));

  console.log();
  console.log('Analysis:');
  console.log(`  - Response length: ${expectedResponse.length} chars (< 500 ✅)`);
  console.log(`  - Contains question: ${expectedResponse.includes('؟') ? 'Yes ✅' : 'No ❌'}`);
  console.log(`  - Numbered list items: 0 (< 3 ✅)`);
  console.log(`  - Acknowledges problem: ${/أفهم|دعنا/.test(expectedResponse) ? 'Yes ✅' : 'No ❌'}`);

  console.log();
  console.log('What a BAD (non-Socratic) response would look like:');
  console.log('─'.repeat(60));
  console.log('هناك عدة أسباب محتملة لمشاكل الحاسوب:');
  console.log('1. فيروسات أو برامج خبيثة');
  console.log('2. نقص في الذاكرة العشوائية (RAM)');
  console.log('3. تلوث النظام ببرامج غير مرغوب فيها');
  console.log('4. مشكلة في القرص الصلب');
  console.log('5. درجات حرارة عالية');
  console.log('6. مشكلة في النظام التشغيلي');
  console.log('7. برامج تبدأ تلقائياً مع التشغيل');
  console.log('8. ...)');
  console.log('─'.repeat(60));
  console.log('[FAIL] This would be rejected by the Socratic rules ❌');
}

// ── Main ──
function main(): void {
  console.log('='.repeat(60));
  console.log(`=== ${TEST_LABEL} ===`);
  console.log('='.repeat(60));

  // Test all three prompt modes
  const fullPrompt = buildSystemPrompt();
  const minimalPrompt = buildMinimalSystemPrompt();
  const compactPrompt = buildCompactSystemPrompt();

  const results = [
    validatePrompt('Full prompt', fullPrompt),
    validatePrompt('Minimal prompt', minimalPrompt),
    validatePrompt('Compact prompt', compactPrompt),
  ];

  console.log(`\n${'═'.repeat(60)}`);
  console.log('Validation Summary');
  console.log(`${'═'.repeat(60)}`);

  const modes = ['Full', 'Minimal', 'Compact'];
  for (let i = 0; i < modes.length; i++) {
    console.log(`[${results[i] ? 'OK' : 'FAIL'}] ${modes[i]} prompt mode`);
  }

  const allPassed = results.every(Boolean);
  console.log();

  analyzeExpectedBehavior();

  console.log(`\n${'═'.repeat(60)}`);
  if (allPassed) {
    console.log(`=== ${TEST_LABEL}: PASSED (Structural) ===`);
    console.log('All three cognitive rules are embedded in all prompt modes.');
    console.log('NOTE: Live LLM test requires a configured provider (Ollama, 9Router, etc.)');
  } else {
    console.log(`=== ${TEST_LABEL}: FAILED ===`);
  }
  console.log(`${'═'.repeat(60)}`);

  process.exit(allPassed ? 0 : 1);
}

main();
