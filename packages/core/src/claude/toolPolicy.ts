import type { ToolPermissionMode } from '@workerking/shared';

/**
 * Tool-permission policy (N1).
 *
 * WorkerKing drives the full Claude Code toolset (Bash/Write/Edit/…), and voice
 * is an *unauthenticated* interface — anyone within earshot can speak a turn. So
 * no tool that can do harm may run unchecked. This module decides, per tool call,
 * whether to allow, deny, or ask — mirroring cybara's policy-filtered tool subset
 * and cicero's fail-closed confirmation gates.
 *
 * Kept pure (no SDK, no WS) so it is unit-testable; `main.ts` wires the confirmer
 * to a real UI round-trip.
 */

/**
 * The tools that run without a question. This is an allow-list on purpose, and
 * the only list there is: everything that is NOT on it asks in `gated` mode and
 * is refused in `readonly` mode. A list of dangerous tools would fail *open* for
 * any tool the SDK adds or renames later (`Monitor` and `PowerShell` run
 * commands too, and came after `Bash`).
 *
 * To be on it a tool must only look, or only touch Claude's own bookkeeping.
 * Starting a sub-agent is harmless by itself: each tool the sub-agent uses goes
 * through this same gate.
 */
export const HARMLESS_TOOLS = new Set([
  // Look
  'Read',
  'Glob',
  'Grep',
  'LS',
  'WebFetch',
  'WebSearch',
  'NotebookRead',
  'BashOutput',
  'TaskOutput',
  'CronList',
  'ToolSearch',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
  // Claude's own to-do list, sub-agents, and questions to the user
  'TodoRead',
  'TodoWrite',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskUpdate',
  'Task',
  'Agent',
  'AskUserQuestion',
]);

/**
 * MCP servers whose tools run without a question: WorkerKing's own (each tool
 * has its own setting) and LocalTranscriber (switched on by hand in Settings).
 * Any other server asks: Claude Code also brings in the connectors of the
 * user's claude.ai account by itself, and those can send mail or change files.
 */
const TRUSTED_MCP_PREFIXES = ['mcp__workerking__', 'mcp__local-transcriber__'];

/** True for a tool that may run without asking; false for every unknown one. */
export function isHarmlessTool(toolName: string, input: Record<string, unknown> = {}): boolean {
  // A sub-agent in the cloud would run its tools out of this gate's reach.
  if (input.isolation === 'remote') return false;
  return (
    HARMLESS_TOOLS.has(toolName) ||
    TRUSTED_MCP_PREFIXES.some((prefix) => toolName.startsWith(prefix))
  );
}

/**
 * Shells. Claude Code reads the command itself, runs one that only looks (`ls`)
 * and brings every other one to the gate. It does so in these two permission
 * modes only: a sub-agent can be started in a laxer one (`acceptEdits`).
 */
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const STRICT_MODES = new Set(['default', 'plan']);

/**
 * Must Claude Code be told to bring this tool to the gate? It asks by itself for
 * tools it finds risky, but lets others through unasked (`CronCreate`, say), and
 * a gate that is never consulted cannot refuse. ClaudeBackend asks this before
 * every tool call.
 */
export function mustReachGate(call: {
  tool: string;
  input?: Record<string, unknown>;
  permissionMode?: string;
}): boolean {
  if (SHELL_TOOLS.has(call.tool)) return !STRICT_MODES.has(call.permissionMode ?? '');
  return !isHarmlessTool(call.tool, call.input);
}

/**
 * Asks a UI client to approve a destructive tool call. Only `true` approves;
 * `undefined` means that nobody answered, or nobody was there to be asked.
 */
export interface ToolConfirmer {
  confirm(req: { tool: string; summary: string }): Promise<boolean | undefined>;
}

/** The subset of the SDK's PermissionResult we ever return. */
export type ToolDecision = { behavior: 'allow' } | { behavior: 'deny'; message: string };

export interface ToolPolicyOptions {
  /** Read live from config so a settings change applies without a restart. */
  mode: () => ToolPermissionMode;
  /** Confirmation channel for `gated` mode; absent → gated denies (fail-closed). */
  confirmer?: ToolConfirmer;
  /** Build the human-readable confirmation summary for a call. */
  summarize?: (tool: string, input: Record<string, unknown>) => string;
}

/** Default one-line summary of a tool call for the confirmation prompt. */
export function summarizeToolCall(tool: string, input: Record<string, unknown>): string {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // The user approves exactly this text — a tight cap would let a long
    // command hide its dangerous tail behind the ellipsis. Show generously and
    // make any elision loud.
    return `Run a shell command: ${truncate(input.command, 1000)}`;
  }
  if (typeof input.command === 'string') {
    // Any other tool that runs commands: the command is what gets approved.
    return `Run a command with ${tool}: ${truncate(input.command, 1000)}`;
  }
  const path = input.file_path ?? input.path ?? input.notebook_path;
  if (typeof path === 'string') return `${tool} ${path}`;
  // A tool we know nothing about: show what it was given, not just its name.
  const details = JSON.stringify(input);
  return `Use the ${tool} tool${details === '{}' ? '' : `: ${truncate(details, 1000)}`}`;
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}… [TRUNCATED — the full text is ${s.length} chars]` : s;
}

/**
 * Build the per-call decision function.
 * - `auto`     → allow everything (the SDK default; no WorkerKing gate).
 * - `readonly` → allow the harmless tools, deny every other one outright.
 * - `gated`    → allow the harmless tools; every other one requires confirmation,
 *   and is denied (fail-closed) if no confirmer is wired or the user declines.
 *
 * Harmless tools (Read/Grep/Glob, WorkerKing's own mcp tools, …) always pass.
 */
export function createToolPolicy(opts: ToolPolicyOptions) {
  const summarize = opts.summarize ?? summarizeToolCall;
  return async function decide(
    toolName: string,
    input: Record<string, unknown>,
  ): Promise<ToolDecision> {
    const mode = opts.mode();
    if (mode === 'auto') return { behavior: 'allow' };

    if (isHarmlessTool(toolName, input)) return { behavior: 'allow' };

    if (mode === 'readonly') {
      return {
        behavior: 'deny',
        message:
          `WorkerKing is in read-only mode, so "${toolName}" is blocked. ` +
          'Tell the user they can allow edits in settings (toolPermissionMode).',
      };
    }

    // gated: require an explicit, fail-closed approval.
    if (!opts.confirmer) {
      return {
        behavior: 'deny',
        message:
          `"${toolName}" needs the user's confirmation, but no approval channel is connected. ` +
          'Denied (fail-closed).',
      };
    }
    const approved = await opts.confirmer.confirm({
      tool: toolName,
      summary: summarize(toolName, input),
    });
    if (approved === true) return { behavior: 'allow' };
    return {
      behavior: 'deny',
      message:
        approved === undefined
          ? `Nobody answered the question on the screen, so "${toolName}" did not run.`
          : `The user declined the "${toolName}" action.`,
    };
  };
}
