$ErrorActionPreference = "Stop"

# Use determinisitc test provider to prevent network unreliability
$env:HYSA_E2E_TEST_PROVIDER = "true"
# Use short test config for the planner module
$env:HYSA_PROMPT_MODE = "minimal"

Write-Host "=== smoke:agent-orchestration ===" -ForegroundColor Cyan

# We invoke the index.ts directly to simulate a CLI command
# The CLI parses `--json` to output deterministically

$tempScript = @"
import { ensureNinerouterEnvVar } from './src/ai/ninerouter-orchestrator.js';
import { TaskGraphOrchestrator } from './src/agent/delegation.js';

async function run() {
  ensureNinerouterEnvVar(); // Loads the .env file

  const orchestrator = new TaskGraphOrchestrator();
  const tasks = [
    { id: 't1', role: 'test-agent', instruction: 'Do a simple test action', state: 'pending' as any },
    { id: 't2', role: 'dependent-agent', instruction: 'Do another simple test action after t1', dependencies: ['t1'], state: 'pending' as any }
  ];

  try {
    const results = await orchestrator.executeGraph(tasks);
    
    // Check results
    if (results.length !== 2) throw new Error('Expected 2 results');
    if (!results.every(r => r.success)) throw new Error('Not all tasks succeeded');
    
    console.log('[OK] Agent Swarm graph executed successfully.');
    process.exit(0);
  } catch (err) {
    console.error('[FAIL] Agent Swarm execution failed: ' + err.message);
    process.exit(1);
  }
}
run();
"@

$tempFile = "smoke-agent-orchestration.temp.ts"
Set-Content -Path $tempFile -Value $tempScript

try {
  $process = Start-Process -FilePath "npx" -ArgumentList "tsx", $tempFile -Wait -PassThru -NoNewWindow
  $code = $process.ExitCode
} catch {
  $code = 1
}

Remove-Item $tempFile -Force -ErrorAction SilentlyContinue

if ($code -ne 0) {
  Write-Host "=== smoke:agent-orchestration FAILED ($code) ===" -ForegroundColor Red
  exit 1
}

Write-Host "=== smoke:agent-orchestration PASSED ===" -ForegroundColor Green
exit 0
