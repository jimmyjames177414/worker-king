import { query, startup, type AccountInfo, type WarmQuery } from '@anthropic-ai/claude-agent-sdk';
import { ClaudeBackend, type ClaudeBackendOptions } from './ClaudeBackend.js';

/**
 * Factory that wires ClaudeBackend to the real SDK `query`. Isolated here so the
 * ClaudeBackend unit (and its tests) never import SDK *values* — only types.
 */
export function createClaudeBackend(
  opts: Omit<ClaudeBackendOptions, 'queryFn'> = {},
): ClaudeBackend {
  return new ClaudeBackend({ queryFn: query, ...opts });
}

export type { ClaudeBackendOptions } from './ClaudeBackend.js';

export interface ClaudeHealth {
  ok: boolean;
  detail?: string;
  /** Claude Code runs, but has no login: the first task would fail. */
  needsLogin?: boolean;
}

/** True only when Claude Code says that it has neither a login nor a key. */
export function hasNoLogin(account: AccountInfo): boolean {
  return (
    account.apiProvider === 'firstParty' &&
    account.tokenSource === 'none' &&
    !account.apiKeySource &&
    !account.subscriptionType
  );
}

/** Ask the warm subprocess who is logged in; no prompt is sent. Unknown = false. */
async function needsLogin(warm: WarmQuery, timeoutMs: number): Promise<boolean> {
  const noPrompt = (async function* () {
    await new Promise<never>(() => {});
  })();
  try {
    const account = warm.query(noPrompt).accountInfo();
    return hasNoLogin(await withTimeout(account, timeoutMs, 'account info timed out'));
  } catch {
    return false;
  }
}

/**
 * Warm the Claude Code subprocess and confirm it can initialize. Used at daemon
 * boot: on success the first real message has no cold-start penalty; on failure
 * we surface an auth/setup hint instead of letting the daemon look broken.
 *
 * Bounded by `timeoutMs` (via the SDK's own initialize timeout plus a hard race)
 * so a hung spawn can never block daemon startup.
 */
export async function probeClaude(cwd?: string, timeoutMs = 8000): Promise<ClaudeHealth> {
  const warmPromise = startup({
    initializeTimeoutMs: timeoutMs,
    // As in the working session (ClaudeBackend): without this, the hooks and MCP
    // servers of the project folder would run here, before anybody is asked.
    options: { settingSources: [], ...(cwd ? { cwd } : {}) },
  });
  try {
    const warm = await withTimeout(warmPromise, timeoutMs + 1000, 'probe timed out');
    // `startup` resolves once the subprocess is initialized, logged in or not.
    // Close it after asking; boot spawns the working session lazily on first use.
    const loginMissing = await needsLogin(warm, 2000);
    warm.close();
    return { ok: true, needsLogin: loginMissing };
  } catch (err) {
    // On timeout the underlying startup keeps running; when it eventually
    // resolves, close it — otherwise the warmed subprocess is orphaned for the
    // daemon's whole lifetime.
    warmPromise.then(
      (w) => {
        try {
          w.close();
        } catch {
          // already closed/dead
        }
      },
      () => {},
    );
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
