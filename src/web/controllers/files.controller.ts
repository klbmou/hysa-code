import { loadConfig, saveConfig, PROVIDER_DEFAULTS, PROVIDER_TIERS, PROVIDER_MODELS, TIER_LABELS, LOCAL_FREE_PROVIDERS, COMPACT_PROMPT_PROVIDERS, getDefaultProviderFromEnv } from "../../config/keys.js";
import type { ProviderType, HysaConfig } from "../../config/keys.js";
import { getProjectInfo } from "../../context/builder.js";
import { readFile, shouldIgnoreRealPath } from "../../files/reader.js";
import { writeFileWithBackup, previewEdit } from "../../files/writer.js";
import { resolveInsideRoot, isSafePathError } from "../../files/safe-path.js";
import { getGitInfo } from "../../utils/git.js";
import { createClient, createSingleClient, categorizeError } from "../../ai/client.js";
import type { Message } from "../../ai/types.js";
import { buildSystemPrompt, resolvePromptMode } from "../../prompts/system.js";
import { classifyTask } from "../../ai/task-classifier.js";
import type { TaskKind } from "../../ai/task-classifier.js";
import { generatePlan, shouldPlanFor } from "../../ai/planner.js";
import { clonePlan, markStepRunning, markStepDone, markStepFailed, inferStepFromToolCall, buildFinalReport } from "../../ai/planner.js";
import type { ExecutionPlan, PlanReport } from "../../ai/planner.js";
import { hasVisionCapability, isModelVisionCapable, isProviderVisionCapable, getVisionCapableProviders } from "../../ai/provider-capabilities.js";
import { providerModelHasActiveCredentials, shouldInjectProjectContext } from "../../ai/provider-policy.js";
import { clearNinerouterDiscoveryCache, hydrateNinerouterConfig } from "../../ai/ninerouter.js";
import { rankFiles } from "../../context/ranker.js";
import { decideProjectMode } from "../../context/project-router.js";
import { getYolo, setYolo, getProviderHealth } from "../../utils/session.js";
import { toHealthSummary, getLastError, getLastFallbackUsed, getFallbackEvents, getLastSuccessfulProvider, getLastSuccessfulModel, getAllHealth, isProviderOnCooldown, recordRequestLatency, recordRecoverySuccess } from "../../ai/model-health.js";
import { detectSecrets } from "../../utils/secrets.js";
import { translateCommand, shellInfo } from "../../utils/shell.js";
import { searchWeb, formatSearchResults, getSearchDiagnostics, isCapabilityQuestion, getCapabilityResponse } from "../../tools/web-search.js";
import { shouldSearchEntity } from "../../tools/entity-detector.js";
import { estimateTokens, truncateMessages } from "../../context/tokens.js";
import { selectContext, formatSelectedContext } from "../../brain/context-selector.js";
import { classifyCommand } from "../../utils/commands.js";
import { workingDir, LOG, supportsVision } from "./chat.controller.js";
import { getActiveWorkspaceRoot } from "../workspace.js";

export function getProjectTree(): { tree: string; files: string[]; fileCount: number } {
    const cwd = getActiveWorkspaceRoot();
    const info = getProjectInfo(cwd);
    return {
    tree: info.tree,
    files: info.importantFiles,
    fileCount: info.fileCount,
    };
}

export function getFileContent(filePath: string): { content: string | null; error?: string } {
    const cwd = getActiveWorkspaceRoot();
    let fullPath: string;
    try {
    fullPath = resolveInsideRoot(cwd, filePath);
    } catch (err) {
    return { content: null, error: isSafePathError(err) ? err.message : 'Invalid path' };
    }
    if (shouldIgnoreRealPath(fullPath, cwd)) {
    return { content: null, error: 'File is ignored (e.g. .env, node_modules)' };
    }

    const content = readFile(fullPath);
    if (content === null) {
    return { content: null, error: 'File not found or cannot be read' };
    }

    return { content };
}

export function saveFile(path: string, content: string): { success: boolean; error?: string; diff?: string } {
    const cwd = getActiveWorkspaceRoot();
    let fullPath: string;
    try {
    fullPath = resolveInsideRoot(cwd, path);
    } catch (err) {
    return { success: false, error: isSafePathError(err) ? err.message : 'Invalid path' };
    }
    if (shouldIgnoreRealPath(fullPath, cwd)) {
    return { success: false, error: 'Cannot save: file is ignored or protected' };
    }

    const secrets = detectSecrets(content);
    if (secrets.length > 0) {
    return {
      success: false,
      error: `File contains potential secrets (${secrets.length}). Save blocked for safety.`,
    };
    }

    const diff = previewEdit(fullPath, content);
    writeFileWithBackup(fullPath, content);
    return { success: true, diff: diff || undefined };
}

export function getFilePreview(path: string, content: string): string | null {
    const cwd = getActiveWorkspaceRoot();
    let fullPath: string;
    try {
    fullPath = resolveInsideRoot(cwd, path);
    } catch {
    return null;
    }
    if (shouldIgnoreRealPath(fullPath, cwd)) return null;
    return previewEdit(fullPath, content);
}

export async function runCommand(command: string): Promise<{ stdout: string; stderr: string; error?: string }> {
    try {
    const { runProcessAsync } = await import('../../utils/process.js');
    const translated = translateCommand(command);
    const needsPowerShell = translated !== command && (translated.includes('Get-') || translated.includes('Select-'));
    const cwd = getActiveWorkspaceRoot();
    const result = await runProcessAsync(translated, {
      cwd,
      timeoutMs: 30000,
      shell: process.platform === 'win32' ? (needsPowerShell ? 'powershell' : 'cmd') : 'unix',
    });
    if (result.timedOut) {
      return { stdout: result.stdout.trim(), stderr: 'Command timed out after 30000ms and was terminated.', error: 'Command timed out' };
    }
    return { stdout: result.stdout.trim(), stderr: result.stderr.trim() };
    } catch (err: unknown) {
    const e = err as { stderr?: string; message?: string; stdout?: string };
    return {
      stdout: e.stdout?.toString().trim() || '',
      stderr: e.stderr?.toString().trim() || '',
      error: e.message || 'Command failed',
    };
    }
}



