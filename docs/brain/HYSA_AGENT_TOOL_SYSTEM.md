# HYSA Agent Tool System

> Phase 4 MVP — Tool System + Approval System
> Generated: 2026-06-22

## 1. Why HYSA Needs Tools

HYSA is evolving from a stateless chat wrapper into a local agent that can:

- Read and write project files
- Run commands and interpret results
- Execute multi-step plans with human oversight
- Eventually automate browser, email, and desktop tasks

Without a structured tool system, actions are ad-hoc (CLI `handleToolCall()` switch, web `executeToolCalls()` inline). There is no:
- Centralized registry of available tools
- Consistent approval/safety policy
- Execution audit trail
- Dry-run mode for proposed actions

## 2. Difference Between Thinking and Executing

| Phase | What | Safety |
|-------|------|--------|
| **Thinking** | AI proposes actions (tool calls) | Not executed — safe to propose anything |
| **Reviewing** | Approval system evaluates risk, checks policy | Proposals are classified, not executed |
| **Approving** | Human (or YOLO policy) grants permission | Only after risk assessment |
| **Executing** | Tool runs with approved parameters | Logged, output captured, errors handled |
| **Logging** | Result recorded in action log | Secrets redacted, size limited |

In this MVP, HYSA does NOT autonomously call tools from AI output. The tool system is a **library** that tests and CLI commands can invoke. Autonomous execution (Agent Planner → Tool Proposal) is a future phase.

## 3. Tool Registry Design

The registry (`src/tools/registry.ts`) is a `Map<string, ToolDefinition>`.

Each tool has:
- `name` — unique identifier
- `description` — human-readable
- `riskLevel` — `'safe' | 'review' | 'dangerous'`
- `approvalPolicy` — `'auto' | 'requires_approval' | 'blocked'`
- `inputSchema` — optional JSON schema (future)
- `run(input, context)` — async executor

The registry is the single source of truth. All tool execution goes through `runTool()`.

## 4. Approval System Design

The approval system (`src/tools/approval.ts`) provides:

| Function | Purpose |
|----------|---------|
| `classifyToolRisk(tool)` | Maps tool to risk level |
| `requiresApproval(tool)` | Checks if execution needs approval |
| `createApprovalRequest(tool, input)` | Creates structured approval request for UI/CLI |
| `assertApprovedOrDryRun(input, context)` | Guards execution — throws if not approved and not dry-run |
| `isDangerousCommand(cmd)` | Checks command against dangerous patterns |
| `sanitizeToolInputForLog(input)` | Redacts secrets for logging |

## 5. Risk Levels

| Level | Description | Policy |
|-------|-------------|--------|
| `safe` | Read-only, no side effects | Auto-approve |
| `review` | Can modify files or run commands | Requires approval |
| `dangerous` | Destructive or system-level | Blocked by default, requires explicit override |

## 6. Safe Tools vs Dangerous Tools

### Safe (auto-approve)
- `list_files` — list directory contents
- `read_file` — read text file content

### Review (requires approval)
- `write_file` — write/overwrite files
- `run_command` — execute shell commands

### Dangerous (blocked by default)
- `rm -rf`, `del /s /q`, `format`, `shutdown`
- Registry edits, credential dumping
- Commands matched by `DANGEROUS_PATTERNS` in `commands.ts`

## 7. Dry-Run Behavior

- All tools support `dryRun = true` in context
- Dry-run returns the **proposed action** without executing
- `write_file` returns the diff that would be applied
- `run_command` returns the command that would be executed
- `read_file` and `list_files` execute normally in dry-run (read-only)

## 8. Action Log Behavior

The action log (`src/tools/action-log.ts`) records:

| Field | Description |
|-------|-------------|
| `timestamp` | ISO 8601 |
| `toolName` | Tool identifier |
| `riskLevel` | safe / review / dangerous |
| `approved` | Whether approved |
| `dryRun` | Whether dry-run |
| `source` | cli / web / test |
| `cwd` | Working directory |
| `inputSummary` | Safe summary of input (no secrets) |
| `resultSummary` | Output summary (truncated) |
| `error` | Error message if any |
| `sessionId` | Session ID if available |

Secrets, full file contents, API keys, large outputs, and raw env values are NOT logged.

Logging failures are non-fatal — tool execution continues with a warning.

## 9. Web vs CLI Behavior

| Aspect | CLI | Web |
|--------|-----|-----|
| Tool invocation | `hysa tool dry-run read_file --path X` | Future: AI-proposed tool calls |
| Approval | Terminal prompts | Future: UI approval dialogs |
| Dry-run | Default | Future default |
| Action log | Console output | Future: log endpoint |
| This MVP | CLI dev command + unit tests | No web changes needed |

## 10. Agent Planner → Tool Proposal MVP (Phase 5 ✅)

### 10.1 Why Tool Proposals Are Needed
Before this MVP, there was no way to convert a user task into a structured, reviewable tool plan. The tool system existed as a library, but no component asked "what tools should I run for this task?".

### 10.2 Difference Between Proposal and Execution
- **Proposal**: Deterministic function `planToolActionsForTask()` classifies task kind, extracts mentioned files, and proposes structured `ProposedToolAction[]`
- **Execution**: `executeApprovedToolPlan()` only runs approved actions through the existing tool system. Default is dry-run.

### 10.3 How Task Kind Influences Tools
| Task Kind | Proposed Tools | Approval |
|-----------|---------------|----------|
| `simple_chat` | None | — |
| `arabic_explanation` | None (educational query) | — |
| `code_edit` | read_file for mentioned files + optionally run_command | write_file/run_command require approval |
| `debug_error` | list_files + read_file for mentioned files | read_file is safe/auto |
| `run_tests` | run_command (npm test) | Requires approval |
| `run_build` | run_command (npm run build, tsc) | Requires approval |
| `web_research` | None (no local tools) unless files mentioned | — |
| `file_read` | read_file for mentioned files | Safe/auto |

### 10.4 Approval Attached Per Action
Each `ProposedToolAction` carries its own `riskLevel`, `approvalPolicy`, and `status`. This allows granular review.

### 10.5 Risk Display
`formatPlanForDisplay()` produces human-readable output showing tool name, risk level, approval status, reason, and input.

### 10.6 What Gets Executed Automatically
Nothing. `executeApprovedToolPlan()` requires explicit `approved: true` context parameter. Default is dry-run.

### 10.7 What Never Gets Executed Automatically
- write_file never auto-approved
- run_command never auto-approved
- dangerous commands always blocked
- web research tasks produce no local tool actions

### 10.8 CLI Preview Command
```
hysa plan-tools plan "fix failing tests in src/index.ts"
hysa plan-tools plan "run npm test" --json
```

The `--json` flag provides deterministic output for smoke testing.

### 10.9 Implementation
- `src/agent/tool-planner.ts` (~350 lines): `planToolActionsForTask()`, `executeApprovedToolPlan()`, `formatPlanForDisplay()`
- `tests/agent-tool-planner.test.ts`: 25 deterministic tests
- `scripts/smoke-agent-tool-planner.ps1`: Smoke = unit tests + direct import checks + CLI verification

## 11. Tool Execution Loop MVP (Phase 6 ✅)

### 11.1 Purpose
Before this MVP, there was no runtime that could take a user task, propose tools, execute approved ones, and return results to the caller. The tool system existed as a library, and the agent planner was a standalone function. The execution loop bridges the gap.

### 11.2 Difference Between Tool Proposal and Tool Execution
| Aspect | Proposal | Execution |
|--------|----------|-----------|
| Function | `planToolActionsForTask()` | `runToolExecutionLoop()` |
| Safety | No side effects — pure planning | Uses `approval.ts` gates |
| State | Stateless, deterministic | Tracks approved/pending/blocked |
| Output | `AgentToolPlan` with `ProposedToolAction[]` | `ToolExecutionLoopResult` with executed results |

### 11.3 Approval Requirements
- `read_file` and `list_files` are `safe` — auto-approved if policy allows
- `write_file` and `run_command` are `review` — require explicit approval via `approvedActionIds`
- Dangerous commands (matched by `DANGEROUS_COMMAND_BLOCKLIST`) are `blocked` — never execute
- Default mode is dry-run (proposal only, no execution)

### 11.4 CLI Behavior
- Command: `hysa agent run --message "<task>" [--dry-run] [--approve id1,id2] [--json]`
- Without `--approve`: shows plan with pending actions, no execution
- With `--approve`: only specified action IDs execute
- `--json` produces deterministic output for smoke testing

### 11.5 Web Behavior
- The web API does NOT execute write_file or run_command unless an approval UI exists
- Currently, the old `executeToolCalls()` path is YOLO-only and only handles read_file + safe commands
- The new execution loop is CLI-only in this MVP
- Future: Web approval UI will enable safe execution in the web chat

### 11.6 What Can Execute Automatically
- `read_file` and `list_files` — read-only, no side effects
- Only when `source` policy and dryRun=false allow it

### 11.7 What Can Never Execute Automatically
- `write_file` — always requires explicit approval
- `run_command` — always requires explicit approval
- Dangerous commands — always blocked
- Web source never executes review tools without approval

### 11.8 How Results Are Fed Back to AI
- `toolContextForAi` in `ToolExecutionLoopResult` is a compact text summary
- Includes: action count, per-action status (✓/✗), truncated output (300-500 chars), errors (200 chars)
- Secrets are redacted, output is size-limited
- Future: full AI re-generation loop with tool context injected into messages

### 11.9 Safety Limits
- Output truncation: 1000 chars max per result, 500 for summaries, 300 for errors
- Secret redaction: 9 regex patterns for API keys, tokens, passwords
- Path traversal: blocked by `isWithinCwd()` in each tool
- Binary files: blocked by extension check in read_file
- File size: 1MB max for read_file
- Command timeout: 30s default for run_command

### 11.10 Failure Behavior
- Tool execution failures return `ok: false` with error message
- One failing action does not block other actions
- Action log failures are non-fatal
- Blocked plan returns immediately with no execution

### 11.11 Implementation
- `src/agent/execution-loop.ts` (~215 lines): `runToolExecutionLoop()`, `formatExecutionResult()`
- `tests/tool-execution-loop.test.ts`: 18 deterministic tests
- `scripts/smoke-tool-execution-loop.ps1`: Smoke = unit tests + dry-run + approval + blocking checks

## 12. Web Approval UI MVP (Phase 7 ✅)

### 12.1 Purpose
Before this MVP, tool approval was only available in the CLI. The web chat showed command cards and diff cards but had no way for the user to approve, reject, or block tool actions interactively.

### 12.2 Architecture
The Web Approval UI works at two layers:

**Backend API** (`src/web/agent-api.ts`):
- `POST /api/agent/plan-tools` — Takes `{ message }`, calls `planToolActionsForTask()` (deterministic, no AI calls), stores the plan in `Map<string, AgentToolPlan>`, returns actions with status/risk/approval info
- `POST /api/agent/execute-tools` — Takes `{ planId, approvedActionIds, rejectedActionIds }`, retrieves the stored plan, executes only approved non-blocked actions, returns results + `toolContextForAi` for AI continuation
- `resetPlans()` — Clears stored plans (used in tests)
- `getStoredPlan()` — Exposes plan for inspection (used in tests)

**Frontend Components** (`web/src/components/`):
- `ToolActionCard.tsx` — Per-action card showing tool name, reason, input preview, approve/reject toggle, blocked badge, result display
- `ToolPlanPanel.tsx` — Container that renders all action cards with "Approve All" / "Reject All" batch controls and a single "Execute Approved Actions" button

### 12.3 Security Properties
| Requirement | Enforcement |
|------------|-------------|
| Client can approve/reject action IDs only | Execute request only contains `planId`, `approvedActionIds[]`, `rejectedActionIds[]` |
| Client cannot mutate tool inputs | Server retrieves plan from `Map<string, AgentToolPlan>` — uses original `action.input` |
| write_file requires approval | `buildApprovalInfo()` sets `approvalPolicy: 'requires_approval'` |
| run_command requires approval | `buildApprovalInfo()` sets `approvalPolicy: 'requires_approval'` (unless dangerous → blocked) |
| Blocked actions never execute | `status: 'blocked'` check happens BEFORE approval check in execute loop |
| Dangerous commands remain blocked | `isDangerousCommand()` in both planner and tool itself |
| Output preview redacted & size-limited | `truncateOutput(stripSecrets(...), 500)` applied to every result |

### 12.4 Integration in App.tsx
- After every AI response (both streaming and non-streaming), calls `/api/agent/plan-tools` with the user's original message
- If actions are returned, adds a `tool_plan` ChatItem to the message list
- `ToolPlanPanel` renders inline in the chat flow, below the AI message
- When user clicks "Execute Approved Actions", `handleExecuteTools` calls the execute-tools API
- Tool results are added as `tool_result` items, and an auto-continue message is sent to the AI

### 12.5 What Never Executes Automatically
- `write_file` never auto-approved — always requires explicit user click
- `run_command` never auto-approved — always requires explicit user click
- Blocked/dangerous actions never execute regardless of approval
- Simple chat produces no tool actions at all
- plan-tools is pattern-based — makes zero AI calls, so it's free to call after every message

### 12.6 Implementation
- `src/web/agent-api.ts` (~270 lines): handlePlanTools(), handleExecuteTools(), sanitization/redaction helpers
- `web/src/components/ToolActionCard.tsx` (~132 lines): Per-action card with approve/reject/blocked/result states
- `web/src/components/ToolPlanPanel.tsx` (~122 lines): Panel container with batch controls and execute button
- Integration in `web/src/App.tsx`: ChatItem type, plan-tools call, execute handler, render case
- `tests/agent-api.test.ts`: 16+ deterministic tests
- `scripts/smoke-web-agent-approval.ps1`: Smoke = unit tests + direct import checks + security enforcement validation

## 13. Future Phases

1. ✅ **True E2E Chat Smoke** — End-to-end smoke that tests a real chat request through the full stack
2. ✅ **Agent Planner → Tool Proposal** ✅ DONE (Phase 5)
3. ✅ **Tool Execution Loop MVP** — AI proposes → review → execute → feed results back to AI (loop)
4. ✅ **Web Approval UI** — Approval dialogs in web frontend
5. **Code Editing Agent** — AI-driven multi-file edits with verification
6. **Browser Agent** — Playwright-based browser automation with approval
7. **Email Agent** — Email composition, search, calendar
8. **Desktop EXE** — System tray, hotkeys, clipboard monitoring
9. **Windows Repair Agent** — Diagnostics, registry, recovery playbooks
