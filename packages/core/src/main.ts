import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { PayloadOf, CapabilityManifest, RuntimeFeatures } from '@workerking/shared';
import { WsServer } from './ws/server.js';
import { ConfigStore } from './config/ConfigStore.js';
import { Supervisor } from './supervisor/Supervisor.js';
import { EchoBrain, DeferredBrain, type Brain } from './brain/Brain.js';
import {
  createClaudeBackend,
  probeClaude,
  type ClaudeBackendOptions,
} from './claude/createClaudeBackend.js';
import {
  createWorkerKingToolServer,
  createBackgroundToolServer,
  untrusted,
  BACKGROUND_TOOL_ALLOWLIST,
  WORKERKING_TOOL_ALLOWLIST,
} from './claude/tools.js';
import { createToolPolicy, summarizeToolCall } from './claude/toolPolicy.js';
import { WsToolConfirmer } from './claude/WsToolConfirmer.js';
import type { ToolPermissionMode } from '@workerking/shared';
import { WsScreenContextProvider } from './screen/ScreenContextProvider.js';
import { CapabilityManager } from './capability/CapabilityManager.js';
import { realCapabilityQueryFn } from './capability/realCapabilityQuery.js';
import { computeVoiceContext, type VoiceContextLevel } from './voice/VoiceContext.js';
import { assemblePersonaAppend } from './persona/assemblePersona.js';
import { MemoryStore } from './memory/MemoryStore.js';
import { createMemoryIndex } from './memory/MemoryIndex.js';
import { InteractionLog } from './memory/InteractionLog.js';
import { ConversationStore } from './history/ConversationStore.js';
import { TaskStore } from './tasks/TaskStore.js';
import { NightlyJob, createClaudeDistiller } from './memory/NightlyJob.js';
import { ReminderStore } from './proactive/ReminderStore.js';
import { ReminderScheduler } from './proactive/ReminderScheduler.js';
import { ProactiveManager, composeWatches } from './proactive/ProactiveManager.js';
import { WatchStore } from './proactive/WatchStore.js';
import { EnvironmentContext } from './environment/EnvironmentContext.js';
import { VaultContext } from './environment/VaultContext.js';
import { SprintContext } from './sprint/SprintContext.js';
import { sprintUrl } from './sprint/sprintUrl.js';
import { SprintWatcher } from './sprint/SprintWatcher.js';
import { morningProtocolBlock } from './sprint/morning.js';
import { probeRuntimeFeatures, semanticMemoryStatus } from './runtime/features.js';
import { detectHost } from './util/host.js';
import { daemonEnvelopeContext, newToken } from './util/ids.js';
import { installFileLog } from './util/fileLog.js';
import { createLogger } from './util/logger.js';

const log = createLogger({ scope: 'workerking' });

/** The Voyager-pattern nudge: encourage Claude to grow its own skills. */
const SELF_AUTHOR_NUDGE =
  'If you find yourself doing the same multi-step task more than once, offer to save it as a ' +
  'reusable skill: write a SKILL.md under ~/.claude/skills/<name>/ so it becomes available to you ' +
  '(and voice-routable) next time.';

export const DAEMON_VERSION = '0.0.0';

/**
 * The daemon's stateful, file-backed stores. Injected rather than declared at
 * module scope so a test can point them at a temp dir (or fakes) and merely
 * importing this module has no filesystem side effects — the same
 * dependency-injection style already used by `DaemonSupervisor`/`ClaudeBackend`.
 */
export interface DaemonDeps {
  memory: MemoryStore;
  interactionLog: InteractionLog;
  conversations: ConversationStore;
  watchStore: WatchStore;
  reminderStore: ReminderStore;
  taskStore: TaskStore;
}

/** Build the real file-backed stores, overriding any provided (tests inject). */
export function createDaemonDeps(overrides: Partial<DaemonDeps> = {}): DaemonDeps {
  return {
    memory: overrides.memory ?? new MemoryStore(),
    interactionLog: overrides.interactionLog ?? new InteractionLog(),
    conversations: overrides.conversations ?? new ConversationStore(),
    watchStore: overrides.watchStore ?? new WatchStore(),
    reminderStore: overrides.reminderStore ?? new ReminderStore(),
    taskStore: overrides.taskStore ?? new TaskStore(),
  };
}

export interface StartDaemonOptions {
  port?: number;
  token?: string;
  /** Where to write the handshake file (port + token) for the Electron app. */
  handshakeFile?: string;
  /** Inject a brain (tests). If omitted, boot picks ClaudeBackend or EchoBrain. */
  brain?: Brain;
  /**
   * Force the brain choice. 'auto' (default) probes Claude and falls back to
   * echo; 'claude' requires Claude; 'echo' is the no-AI Phase 0 brain.
   */
  brainMode?: 'auto' | 'claude' | 'echo';
  /** Inject stores (tests point these at a temp dir); real ones built otherwise. */
  deps?: Partial<DaemonDeps>;
  /**
   * Inject the config store (tests use an in-memory one). Default is the real
   * file-persisted store under ~/.claude/workerking — which a test must never
   * touch.
   */
  config?: ConfigStore;
}

export interface RunningDaemon {
  port: number;
  token: string;
  server: WsServer;
  stop: () => Promise<void>;
}

/**
 * Resolve the real brain in the background and install it into `deferred`.
 * 'auto' warms/probes Claude Code; if it's authenticated it wins, otherwise we
 * fall back to EchoBrain so the daemon still works (chat UI runs, just without AI,
 * and the user sees a hint to run `claude login`). Never throws — the daemon must
 * not crash on a Claude auth/setup failure.
 */
/** Live context sources folded into the assembled system prompt each message. */
export interface PersonaContext {
  memory?: Pick<MemoryStore, 'summary'>;
  /** Current conversation, for the rolling summary of truncated history (N14). */
  conversations?: Pick<ConversationStore, 'currentSummary'>;
  /** The active project directory (claudeCwd), for orientation. */
  cwd?: string;
  /** OS-level orientation: repo roots + live listings + resolution rules. */
  environment?: Pick<EnvironmentContext, 'environmentBlock'>;
  /** Global knowledge vault excerpts + usage rules. */
  vault?: Pick<VaultContext, 'vaultBlock'>;
  /** Compact sprint/standup summary from the local Sprint dashboard. */
  sprint?: Pick<SprintContext, 'sprintBlock' | 'lastMorningFetch'>;
  /** Clock, injectable for tests. */
  now?: () => Date;
}

/**
 * Ambient context block fed to the model each message: the current time, the
 * active project, and the gist of any earlier conversation that scrolled out of
 * the window. Cheap orientation the model would otherwise spend tool calls (or
 * simply lack) to obtain — and the consumer that finally uses N14's summary.
 */
function buildAmbientContext(ctx: PersonaContext): string {
  const lines: string[] = [];
  const now = (ctx.now ?? (() => new Date()))();
  lines.push(`Current date and time: ${now.toISOString()}.`);
  if (ctx.cwd) lines.push(`Active project: ${basename(ctx.cwd)} (${ctx.cwd}).`);
  const summary = ctx.conversations?.currentSummary();
  if (summary) {
    // The rolling summary is derived from prior chat turns — treat it as data,
    // not instructions, same as any other externally influenced content.
    lines.push(
      'Earlier in this conversation (summarized, scrolled out of context):\n' +
        untrusted('conversation-summary', summary),
    );
  }
  const env = ctx.environment?.environmentBlock();
  if (env) lines.push(env);
  const vault = ctx.vault?.vaultBlock();
  if (vault) lines.push(vault);
  const sprint = ctx.sprint?.sprintBlock();
  if (sprint) {
    lines.push(sprint);
    // The standup protocol travels with the sprint data so "morning" works in
    // any working directory. It can't come from ~/.claude/CLAUDE.md the way a
    // normal Claude Code session gets it — ClaudeBackend runs with
    // `settingSources: []` and never loads user/project settings.
    lines.push(morningProtocolBlock(ctx.sprint?.lastMorningFetch()));
  }
  return lines.length ? `Ambient context:\n${lines.join('\n')}` : '';
}

/**
 * Compute the current persona append from config (name + personality), read live
 * per message so a settings change applies without a restart.
 */
export function computePersonaAppend(config: ConfigStore, ctx: PersonaContext = {}): string {
  const base = assemblePersonaAppend(config.get());

  // Layer: persona → self-authoring nudge → remembered facts → ambient context.
  const parts = [base, SELF_AUTHOR_NUDGE];
  if (ctx.memory && config.get('memoryEnabled') !== false) {
    const mem = ctx.memory.summary();
    // Memories are writable via the no-prompt `remember` tool, so a
    // prompt-injected turn can persist arbitrary text here. Fence it exactly
    // like the recall tool results do — unfenced, this system-prompt injection
    // point would be the strongest persistence channel in the product.
    if (mem) parts.push(untrusted('remembered-facts', mem));
  }
  parts.push(buildAmbientContext(ctx));
  return parts.filter(Boolean).join('\n\n');
}

interface Disposable {
  stop: () => void | Promise<void>;
}

/**
 * Build the MCP server map: always includes the in-process WorkerKing tools;
 * optionally includes LocalTranscriber's stdio MCP server when enabled in config.
 * Read once at brain-resolve time; restart required for changes to take effect.
 */
function buildMcpServers(
  workerKingServer: ReturnType<typeof createWorkerKingToolServer>,
  config: ConfigStore,
) {
  const servers: Record<string, unknown> = { workerking: workerKingServer };
  if (config.get('localTranscriberEnabled') === true) {
    const projectPath = (config.get('localTranscriberPath') as string | undefined)?.trim();
    if (projectPath) {
      servers['local-transcriber'] = {
        type: 'stdio',
        command: 'dotnet',
        args: ['run', '--project', projectPath, '--no-build'],
        timeout: 60_000,
      };
    } else {
      log.warn('LocalTranscriber is switched on, but its project path is not set in Settings');
    }
  }
  return servers as ClaudeBackendOptions['mcpServers'];
}

async function resolveBrain(
  deferred: DeferredBrain,
  config: ConfigStore,
  server: WsServer,
  mode: 'auto' | 'claude',
  registerDisposable: (d: Disposable) => void,
  deps: DaemonDeps,
  proactiveHolder: { manager?: ProactiveManager } = {},
  /** Shared with the Supervisor (folder resolution) — built in startDaemon. */
  orientation?: { environment: EnvironmentContext; vault: VaultContext; sprint?: SprintContext },
  /**
   * Live feature record the Supervisor serves over `runtime.features`. Mutated
   * here with what actually resolved, so the UI reports the real outcome rather
   * than the boot-time guess.
   */
  features?: RuntimeFeatures,
): Promise<void> {
  const { memory, interactionLog, watchStore, reminderStore, conversations } = deps;
  const cwd = config.get('claudeCwd') as string | undefined;
  /** The active project dir, read live so a Settings change applies per message. */
  const liveCwd = () => config.get('claudeCwd') as string | undefined;

  // Proactive channel: reminders + notify tool → proactive.notify broadcast.
  // If no UI client is connected yet (e.g. a reminder that came due while the
  // daemon was down, before the WS server is even listening), buffer the notice
  // and flush it when the first client connects — so nothing is silently lost.
  const pendingNotices: Array<PayloadOf<'proactive.notify'>> = [];
  const proactiveNotify = (n: {
    text: string;
    level?: 'info' | 'warn' | 'success';
    speak?: boolean;
    source?: string;
  }) => {
    const payload: PayloadOf<'proactive.notify'> = {
      text: n.text,
      level: n.level ?? 'info',
      speak: n.speak ?? true,
      source: n.source,
    };
    if (server.clientCount() === 0) pendingNotices.push(payload);
    else server.broadcast('proactive.notify', payload);
  };
  server.onClientConnected(() => {
    for (const payload of pendingNotices.splice(0)) server.broadcast('proactive.notify', payload);
  });

  // Subscribe to the SSE stream of the user's sprint dashboard for proactive diff
  // alerts. Reconnects with backoff when it is down; without an address in the
  // settings it does nothing. The app pushes its settings after boot, so follow them.
  const dashboard = () => sprintUrl(config);
  const sprintWatcher = new SprintWatcher(proactiveNotify, dashboard, log.child('sprint-watcher'));
  sprintWatcher.start();
  let watchedUrl = dashboard();
  const offSprintUrl = config.onChange((key) => {
    if (key !== 'sprintUrl' || dashboard() === watchedUrl) return;
    watchedUrl = dashboard();
    sprintWatcher.stop();
    sprintWatcher.start();
    proactiveHolder.manager?.reload(composeWatches(watchStore, watchedUrl !== undefined));
  });
  registerDisposable({
    stop: () => {
      offSprintUrl();
      sprintWatcher.stop();
    },
  });

  const reminderScheduler = new ReminderScheduler({
    store: reminderStore,
    onFire: (r) => proactiveNotify({ text: r.message, source: 'reminder' }),
  });
  reminderScheduler.start();
  registerDisposable({ stop: () => reminderScheduler.stop() });

  const scheduleReminder = (message: string, fireAtMs: number): string => {
    const id = daemonEnvelopeContext.newId();
    const reminder = reminderStore.add(message, fireAtMs, id);
    reminderScheduler.arm(reminder);
    return id;
  };

  // Retrieval backend for recall/list_memories: semantic if enabled + model present,
  // else keyword. Built once (embedding-model init is expensive); reads the store live.
  const createdIndex = await createMemoryIndex(memory, {
    semantic: config.get('semanticMemory') === true,
  });
  const memoryIndex = createdIndex.index;
  // Record what we actually got: 'semantic requested but no model installed' is a
  // silent downgrade, and the settings toggle must say so instead of lying.
  if (features) features.semanticMemory = semanticMemoryStatus(createdIndex);
  if (createdIndex.reason === 'unavailable') {
    log.warn(
      'semantic memory requested but no embedding model is installed; using keyword recall',
      {
        hint: 'pnpm add @huggingface/transformers (in @workerking/core) to enable it',
      },
    );
  }

  // Screen-awareness + memory + proactive tools (capture runs in Electron main).
  const captureConfirmer = new WsToolConfirmer(server);
  const toolServer = createWorkerKingToolServer({
    config,
    screen: new WsScreenContextProvider(server),
    // N15: route per-capture consent through the same fail-closed UI prompt as N1.
    confirmCapture: (req) =>
      captureConfirmer.confirm({
        tool: 'capture_screen',
        summary: `take a screenshot of your ${req.target}`,
      }),
    memory,
    memoryIndex,
    proactiveNotify,
    scheduleReminder,
    audit: (e) => log.child('tool').info(e.tool, { detail: e.detail }),
  });
  // N1: gate the Claude Code toolset. Every tool not known to be harmless is
  // confirmed via a fail-closed UI round-trip in 'gated' mode (the default),
  // denied outright in 'readonly', or unchecked in 'auto'. Read live from config.
  const canUseTool = createToolPolicy({
    mode: () => (config.get('toolPermissionMode') as ToolPermissionMode | undefined) ?? 'gated',
    confirmer: new WsToolConfirmer(server),
    summarize: summarizeToolCall,
  });
  // Autonomous background brains (nightly distiller, proactive watches) run with
  // no user present to approve — force them read-only so a scheduled prompt can
  // never run Bash/Write/Edit on its own.
  const backgroundCanUseTool = createToolPolicy({ mode: () => 'readonly' });
  const claudeOpts = {
    cwd,
    // Live working directory: point Claude at the current project without a
    // restart; ClaudeBackend resets the session when it changes (F1).
    cwdProvider: liveCwd,
    // Live persona + ambient context (time, project, environment, vault,
    // conversation summary), re-read on every message.
    personaProvider: () =>
      computePersonaAppend(config, {
        memory,
        conversations,
        cwd: liveCwd(),
        environment: orientation?.environment,
        vault: orientation?.vault,
        sprint: orientation?.sprint,
      }),
    mcpServers: buildMcpServers(toolServer, config),
    allowedTools: WORKERKING_TOOL_ALLOWLIST,
    canUseTool,
  };

  const startCapabilities = () => {
    let lastManifest: CapabilityManifest | undefined;
    let lastVoicePrompt: string | undefined;

    /** What the assistant calls itself; the voice base prompt uses it too. */
    const assistantName = (): string =>
      (config.get('assistantName') as string | undefined)?.trim() || 'WorkerKing';

    // Short voice persona: name + personality.
    const voicePersona = (): string => {
      const cfg = config.get();
      const name = assistantName();
      const personality = (cfg.personality as string | undefined)?.trim();
      return [`You are ${name}.`, personality, 'Keep spoken replies short and natural.']
        .filter(Boolean)
        .join(' ');
    };

    // Compact orientation: who you're helping, when, the active project, and the
    // repo names available for "work on X" routing.
    const voiceOrientation = (): string => {
      const lines: string[] = [];
      const userName = (config.get('userName') as string | undefined)?.trim();
      if (userName) lines.push(`You are assisting ${userName}.`);
      lines.push(`Current date and time: ${new Date().toISOString()}.`);
      const activeCwd = liveCwd();
      if (activeCwd) lines.push(`Active project: ${basename(activeCwd)}.`);
      const repos = orientation?.environment.voiceOrientation();
      if (repos) lines.push(repos);
      return lines.join(' ');
    };

    const voiceMemory = (): string | undefined => {
      if (config.get('memoryEnabled') === false) return undefined;
      const mem = memory.summary();
      return mem ? untrusted('remembered-facts', mem) : undefined;
    };

    // Assemble the whole voice system prompt (daemon = single source of truth)
    // and push it to the overlay, which uses it at session start and hot-patches
    // a live session. Cheap; recompute on any input change.
    const recomputeVoiceContext = () => {
      const level =
        (config.get('voiceContextLevel') as VoiceContextLevel | undefined) ?? 'standard';
      const systemPrompt = computeVoiceContext(level, {
        assistantName: assistantName(),
        hasDashboard: dashboard() !== undefined,
        capabilitySummary: lastManifest?.voiceSummary,
        persona: voicePersona(),
        orientation: voiceOrientation(),
        sprint: orientation?.sprint?.sprintBlock(),
        memory: voiceMemory(),
        environment: orientation?.environment.environmentBlock(),
      });
      if (systemPrompt === lastVoicePrompt) return; // no change → don't spam the bus
      lastVoicePrompt = systemPrompt;
      server.broadcast('voice.context', { systemPrompt });
    };

    const cm = new CapabilityManager({
      queryFn: realCapabilityQueryFn,
      sdkOptions: cwd ? { cwd } : {},
      broadcast: (manifest) => {
        lastManifest = manifest;
        server.broadcast('capability.updated', { manifest });
        recomputeVoiceContext(); // the capability list feeds the voice prompt
      },
      cwd,
    });
    // Replay the latest manifest + voice context to any client that connects after
    // they were built (chat command palette; overlay voice prompt).
    registerDisposable({
      stop: server.onClientConnected((client) => {
        if (lastManifest) client.send('capability.updated', { manifest: lastManifest });
        if (lastVoicePrompt) client.send('voice.context', { systemPrompt: lastVoicePrompt });
      }),
    });
    // Rebuild the voice prompt when a voice-relevant setting changes.
    const VOICE_KEYS = new Set([
      'voiceContextLevel',
      'assistantName',
      'personality',
      'userName',
      'claudeCwd',
      'repoRoots',
      'envNotes',
      'sprintUrl',
      'memoryEnabled',
    ]);
    registerDisposable({
      stop: config.onChange((key) => VOICE_KEYS.has(key) && recomputeVoiceContext()),
    });
    // Sprint/memory drift: refresh periodically so a new session (or live patch)
    // reflects them without waiting for a config/capability change.
    const voiceTimer = setInterval(recomputeVoiceContext, 5 * 60_000);
    if (typeof voiceTimer.unref === 'function') voiceTimer.unref();
    registerDisposable({ stop: () => clearInterval(voiceTimer) });
    // Seed an initial prompt now (no capability summary yet) so a session that
    // starts before the manifest builds still gets persona + orientation.
    recomputeVoiceContext();

    registerDisposable(cm);
    cm.start().catch((e) => log.warn('capability manifest build failed', { error: String(e) }));

    // Nightly memory consolidation (Letta sleep-time), when memory is enabled.
    if (config.get('memoryEnabled') !== false) {
      const distiller = createClaudeDistiller((prompt) =>
        createClaudeBackend({ cwd, canUseTool: backgroundCanUseTool }).respond(prompt, () => {}),
      );
      const job = new NightlyJob({ memory, log: interactionLog, distill: distiller });
      job.start();
      registerDisposable({ stop: () => job.stop() });
    }

    // Proactive/ambient watches (spends Claude quota on a timer) — opt-in.
    if (config.get('proactiveEnabled') === true) {
      // Watches need at least one tool to be worth running at all: with none,
      // every tick is a Claude call that can only ever answer NONE. They get the
      // minimal read-only server (sprint state), never the full toolset — see
      // createBackgroundToolServer for why the scoping is on the server.
      const backgroundToolServer = createBackgroundToolServer(config);
      const manager = new ProactiveManager({
        respond: (prompt) =>
          createClaudeBackend({
            cwd,
            canUseTool: backgroundCanUseTool,
            mcpServers: { workerking: backgroundToolServer } as ClaudeBackendOptions['mcpServers'],
            allowedTools: BACKGROUND_TOOL_ALLOWLIST,
          }).respond(prompt, () => {}),
        notify: proactiveNotify,
        watches: composeWatches(watchStore, dashboard() !== undefined),
      });
      manager.start();
      proactiveHolder.manager = manager; // let the supervisor live-reload it
      registerDisposable({ stop: () => manager.stop() });
    }
  };

  if (mode === 'claude') {
    deferred.set(createClaudeBackend(claudeOpts));
    startCapabilities();
    return;
  }

  const probeStartedAt = daemonEnvelopeContext.now();
  const health = await probeClaude(cwd);
  const probeMs = daemonEnvelopeContext.now() - probeStartedAt;
  if (health.ok) {
    // Plain ASCII, not an em dash: a Windows console/terminal not set to the
    // UTF-8 codepage (the common default) renders "—" as garbled "ΓÇö" mojibake,
    // corrupting exactly the log line meant to make daemon boot diagnosable.
    if (health.needsLogin) {
      // Still the real brain: it works as soon as the user has logged in, and
      // says the same in the chat until then.
      log.warn('Claude Code found, but nobody is logged in - tasks will fail', {
        hint: 'Run `claude login`.',
      });
    } else {
      log.info('Claude Code ready - using ClaudeBackend', { cwd, probeMs });
    }
    deferred.set(createClaudeBackend(claudeOpts));
    startCapabilities();
  } else {
    // Everything after this point runs on EchoBrain (`You said: ...`) until the
    // daemon is restarted — a common cause of "the AI is answering wrong": it's
    // not answering at all. cwd + probeMs are the two things that usually
    // explain a probe failure (bad/unreachable working dir, or a login/network
    // hiccup that took longer than the timeout).
    log.warn('Claude Code unavailable; falling back to EchoBrain', {
      cwd,
      probeMs,
      detail: health.detail ?? 'unknown',
      hint: 'Run `claude login` and restart for the real brain.',
    });
    deferred.set(new EchoBrain());
  }
}

/**
 * Boot the core daemon: WS server + config + supervisor + brain.
 * Returns the bound port and auth token. Callers (Electron main, or a test)
 * decide how to surface those to clients.
 */
export async function startDaemon(opts: StartDaemonOptions = {}): Promise<RunningDaemon> {
  const token = opts.token ?? process.env.WORKERKING_TOKEN ?? newToken();
  const host = detectHost();

  // Headless daemon: persist config so a standalone run doesn't reset on restart.
  const config = opts.config ?? new ConfigStore(undefined, { persist: true });
  const server = new WsServer({ token, host, daemonVersion: DAEMON_VERSION });
  // Stores are injected (tests) or built here — never module-global.
  const deps = createDaemonDeps(opts.deps);
  // N12: mark any task left mid-run by a previous crash/restart as interrupted.
  const interrupted = deps.taskStore.reconcileOnBoot();
  if (interrupted.length) log.info('reconciled interrupted tasks', { count: interrupted.length });

  // Pick the brain without blocking boot: an injected brain or the echo brain is
  // used directly; otherwise a DeferredBrain is installed now and the real Claude
  // brain resolves in the background (bounded probe) and swaps itself in.
  const mode = opts.brainMode ?? 'auto';
  const disposables: Disposable[] = [];
  // OS-level orientation (repo roots, folder resolution) + the global knowledge
  // vault — shared by the brain's ambient context and the Supervisor's
  // delegate_to_worker `folder` resolution. Caches fill lazily in the background
  // on first use: an eager boot-time scan would touch every configured root
  // (including possibly-dead \\wsl.localhost UNC paths) in tests and headless
  // runs that never need it.
  const environment = new EnvironmentContext(() => ({
    repoRoots: config.get('repoRoots') as string[] | undefined,
    envNotes: config.get('envNotes') as string | undefined,
    claudeHost: config.get('claudeHost') as string | undefined,
  }));
  const vault = new VaultContext(() => config.get('vaultPath') as string | undefined, {
    fence: untrusted,
  });
  // Compact sprint summary injected into Claude's persona — silent without a dashboard.
  const sprint = new SprintContext({ baseUrl: () => sprintUrl(config) });
  // What optional, off-by-default features this daemon can actually reach. Seeded
  // from a package probe now and corrected by resolveBrain with what really
  // loaded, so Settings can disable a control instead of letting it no-op.
  const features = probeRuntimeFeatures();
  // Tracks the async brain resolution so stop() can wait for late-registered
  // disposables (capability manager / nightly job / proactive) to exist first.
  let brainReady: Promise<void> = Promise.resolve();
  let brain: Brain;
  // Holds the running ProactiveManager (set once the real brain resolves) so the
  // supervisor can live-reload watches when the user adds/removes them.
  const proactiveHolder: { manager?: ProactiveManager } = {};
  if (opts.brain) {
    brain = opts.brain;
  } else if (mode === 'echo') {
    brain = new EchoBrain();
  } else {
    const deferred = new DeferredBrain();
    brain = deferred;
    brainReady = resolveBrain(
      deferred,
      config,
      server,
      mode,
      (d) => disposables.push(d),
      deps,
      proactiveHolder,
      { environment, vault, sprint },
      features,
    ).catch((err) => {
      // Never silent: without this log a boot-time failure (bad watch, memory
      // index init, …) is invisible; without the fallback every chat message
      // would await the never-resolving DeferredBrain forever.
      log.error('brain resolution failed', { error: String(err) });
      if (!deferred.isReady()) deferred.set(new EchoBrain());
    });
  }
  new Supervisor(
    server,
    config,
    brain,
    deps.interactionLog,
    deps.conversations,
    {
      store: deps.watchStore,
      reload: (watches) => proactiveHolder.manager?.reload(watches),
    },
    log,
    deps.taskStore,
    environment,
    sprint,
    () => features,
  );

  const requestedPort =
    opts.port ?? (process.env.WORKERKING_PORT ? Number(process.env.WORKERKING_PORT) : 0);
  const port = await server.start(requestedPort);

  const handshake = { port, token, pid: process.pid, host, daemonVersion: DAEMON_VERSION };
  const handshakeFile = opts.handshakeFile ?? process.env.WORKERKING_HANDSHAKE_FILE;
  if (handshakeFile) {
    writeFileSync(handshakeFile, JSON.stringify(handshake, null, 2), 'utf8');
  }
  // Machine-readable line so a parent process can capture the port without a file.
  process.stdout.write(`WORKERKING_READY ${JSON.stringify(handshake)}\n`);

  return {
    port,
    token,
    server,
    stop: async () => {
      // Wait for the brain probe to finish so late-registered disposables
      // (capability watcher, nightly/proactive crons) are cleaned up, not leaked.
      await brainReady;
      for (const d of disposables) await d.stop();
      await server.close();
    },
  };
}

// Run directly (node src/main.ts / node dist/main.js) — but not when imported by tests.
const isDirectRun =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith('main.ts') || process.argv[1].endsWith('main.js'));

if (isDirectRun) {
  // Tee stdout/stderr to WORKERKING_LOG_FILE (if set) before anything is printed,
  // so the READY line and startup logs are captured for the log tailer too.
  installFileLog();
  startDaemon()
    .then((d) => {
      log.info('daemon listening', { address: `127.0.0.1:${d.port}` });
      const shutdown = () => {
        d.stop().finally(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      log.error('daemon failed to start', { error: String(err) });
      process.exit(1);
    });
}
