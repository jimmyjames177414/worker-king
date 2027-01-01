<div align="center">
<img src="https://raw.githubusercontent.com/jimmyjames177414/worker-king/main/docs/banner.jpg" alt="jimmyjames177414" width="100%">
</div>

https://github.com/user-attachments/assets/4f7cf501-bab1-4b72-9276-854f71c2b53e

<p align="center"><sub>86 seconds: WorkerKing sorts 214 photos when you click OK, and leaves them alone when a guest says "delete" and nobody clicks. Two real runs, redrawn; the words were sent as text, and the voices in the film are computer-made.</sub></p>

# WorkerKing

> **A helper on your Windows desktop that you talk to. It hands the work to Claude Code, and asks you before it changes a file or runs a command that does more than look.**

<a href="https://github.com/jimmyjames177414/worker-king/actions/workflows/ci.yml"><img src="https://github.com/jimmyjames177414/worker-king/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
<img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT license">
<a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%E2%89%A520-brightgreen" alt="Node >= 20"></a>
<a href="https://pnpm.io"><img src="https://img.shields.io/badge/pnpm-10-orange" alt="pnpm 10"></a>
<a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-strict-blue" alt="TypeScript strict"></a>
<a href="https://www.electronjs.org"><img src="https://img.shields.io/badge/Electron-desktop-47848f" alt="Electron"></a>

## The problem with giving a voice assistant real tools

Most desktop AI assistants are a chat box with a microphone. WorkerKing hands the full
Claude Code toolset (`Bash`, `Write`, `Edit`) to something you drive by talking, and the
uncomfortable consequence is written into the source:

> Voice is an _unauthenticated_ interface - anyone within earshot can speak a turn.
>
> <sub>[`packages/core/src/claude/toolPolicy.ts`](packages/core/src/claude/toolPolicy.ts)</sub>

So the gate fails closed, in three specific ways you can check. A tool that can do more than
look pops a confirmation in the chat window, and denies if nobody answers within 120
seconds. It denies immediately if no chat window is open at all, so there is no
silent-approve path ([`WsToolConfirmer.ts`](packages/core/src/claude/WsToolConfirmer.ts)).
The policy is an _allow_-list of harmless tools, not a list of dangerous ones, precisely
because a list of dangerous ones would "fail open for any tool the SDK adds or renames
later": a tool it does not know asks (`gated`) or is refused (`readonly`). And optional features that are not installed
are reported as unavailable and disabled in the settings UI with a reason, rather than
degrading quietly ([`runtime/features.ts`](packages/core/src/runtime/features.ts)).

```bash
pnpm install && pnpm build
pnpm daemon
# → WORKERKING_READY {"port":…,"token":"…","host":"windows"}
```

That handshake line is the whole integration contract: the daemon prints its port and
token on stdout, and the Electron shell reads it to connect. Which is why the daemon runs
headless on any OS: only the desktop shell needs Windows.

## What it does

You talk to it (or type), and it routes real work (file editing, running commands,
answering questions) to Claude Code, then narrates the results back in a natural voice.
No alt-tabbing, no browser.

| Feature                  | Detail                                                                                                                                                                                                                                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Floating avatar overlay  | Transparent, click-through overlay window with an animated state machine (idle / listening / thinking / talking / alert). Lives in the corner of your desktop without stealing focus.                                                                                                     |
| Voice I/O - GPT Realtime | Full-duplex WebRTC voice via OpenAI GPT Realtime (`gpt-realtime-mini` or `gpt-4o-realtime`). Ephemeral keys are minted in the Electron main process, so your real API key never reaches the renderer.                                                                                     |
| Claude Code brain        | Rides your existing Claude Pro/Max subscription through the TypeScript Agent SDK - no extra API spend. The voice model delegates tasks and narrates progress as it streams in.                                                                                                            |
| Tool-permission policy   | Every call of a tool that is not known to be harmless is denied or escalated to a visible confirmation prompt, a sub-agent's calls too. Pure and unit-tested, separate from the SDK and the WS bus.                                                                                       |
| Push-to-talk hotkey      | Global shortcut (default `Ctrl+Shift+Space`) toggles the voice session from anywhere in Windows. Configurable.                                                                                                                                                                            |
| Explain-selection hotkey | Select text in any app, press `Ctrl+Shift+E`, and WorkerKing explains it in a toast and speaks the answer.                                                                                                                                                                                |
| Live captions            | Real-time captions bubble above the avatar as you speak and as it replies.                                                                                                                                                                                                                |
| Wake word                | Opt-in hands-free start via the community openWakeWord `computer` model (v2 also answers to "hey computer"), running over onnxruntime-web in the overlay. Models are checked in. Wake is start-only and suspended during a session, so a false fire while idle costs one listening chime. |
| Expandable chat window   | Full transcript, task list, and settings panel from the system tray.                                                                                                                                                                                                                      |
| Capability discovery     | Detects your own Claude skills, slash commands, agents, and MCP servers (not those of a project folder) and builds a live capability manifest, refreshed as you add more.                                                                                                                 |
| Proactive notices        | Reminders, watch heads-ups, and `notify` tool calls surface as Windows toasts and spoken announcements. Off by default.                                                                                                                                                                   |
| Screen awareness         | Optional screenshot capture for context, behind the same request/reply approval round-trip as tool confirmation. Off by default.                                                                                                                                                          |
| Memory                   | Conversation memory persisted across sessions, with a nightly consolidation job.                                                                                                                                                                                                          |
| Encrypted secrets        | API keys stored via Electron `safeStorage` (Windows DPAPI). Never written to disk in plaintext.                                                                                                                                                                                           |
| WSL + Windows hybrid     | The daemon runs wherever Claude Code lives - native Windows or WSL2. The UI always connects over `localhost`.                                                                                                                                                                             |

### Present, but needs optional packages you install yourself

Two features depend on multi-megabyte ML runtimes that are deliberately **not** installed
by default. The daemon probes for them at boot and reports `available` or `unavailable`,
and the settings UI disables the toggle and says why instead of letting you switch on
something that would silently do nothing:

| Feature                                                                     | Needs                                                          | Without it                                                     |
| --------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------- |
| Local cascade voice (Whisper STT → Claude → Kokoro TTS, no cloud voice API) | `@ricky0123/vad-web`, `@huggingface/transformers`, `kokoro-js` | Toggle is disabled; GPT Realtime remains the working provider. |
| Semantic memory recall                                                      | `@huggingface/transformers`                                    | Falls back to keyword recall, and says so.                     |

Install those into the workspace root or `@workerking/core`. The probe is evaluated
against the _daemon's_ module graph, so a package installed only into `packages/app` reads
as unavailable.

## How a spoken request becomes a file edit

```mermaid
flowchart TD
    V["You speak a turn<br/>(overlay, WebRTC)"] --> D["Core daemon<br/>Claude Agent SDK"]
    D --> T{"Tool call<br/>requested"}
    T -->|"On the harmless list: Read, Grep,<br/>WebFetch, WorkerKing's own tools"| A["Allow"]
    T -->|"Everything else: Bash, Write, Edit,<br/>Monitor, any tool it does not know"| M{"Permission<br/>mode"}
    M -->|"readonly"| X["Deny"]
    M -->|"gated"| C["tool.confirm_request<br/>→ chat window"]
    C -->|"approved"| A
    C -->|"rejected"| X
    C -->|"no chat client, or<br/>no answer in 120s"| X
    A --> R["Runs, result streams back<br/>and is narrated aloud"]
```

The policy module is pure: no SDK imports, no WebSocket. Every branch above is covered
by unit tests rather than by reasoning about a live session.

Three things pass without a question by design. A shell command that Claude Code itself
judges to only look (`ls`, say) runs. The tools of LocalTranscriber, which can start and
stop a recording, run once you have switched it on in the settings. And the mode `auto`,
which you have to choose in the settings, asks nothing at all. The MCP connectors of your
claude.ai account, which Claude Code can bring in by itself, do ask.

A project folder cannot bring its own hooks or MCP servers along: WorkerKing does not load
the `.claude/` settings or the `.mcp.json` of the folder it works in. What you have set up
for yourself in `~/.claude` is read at the start, to list your skills, and your own hooks
for the start of a session run then.

## Three processes, one WebSocket bus

```
┌──────────────────────────────────────────────────────────────┐
│                    Electron main process                     │
│  BrowserWindow management · tray · global hotkeys            │
│  DPAPI secrets · daemon supervisor · screen capture          │
└───────────┬──────────────────────────────────────┬───────────┘
            │  spawn + stdout handshake            │ IPC
            ▼                                      ▼
┌───────────────────────┐           ┌───────────────────────────┐
│   Core daemon (Node)  │◄──── WS ──► Renderer: overlay         │
│                       │           │  Avatar · voice (WebRTC)  │
│  Claude Agent SDK     │◄──── WS ──► Renderer: chat            │
│  WS server            │           │  Transcript · settings    │
│  Supervisor + tasks   │           └───────────────────────────┘
│  Config · memory      │
│  Capability manifest  │
└───────────────────────┘
```

| Process               | Runtime                            | Responsibility                                                                    |
| --------------------- | ---------------------------------- | --------------------------------------------------------------------------------- |
| Electron **main**     | Node (Electron)                    | Windows, tray, global hotkeys, DPAPI secrets, daemon lifecycle, screen capture    |
| Renderer: **overlay** | Chromium                           | Avatar state machine, mic/WebRTC voice session, captions, wake-word               |
| Renderer: **chat**    | Chromium                           | Text chat, task list, transcript, settings UI, tool-confirmation prompts          |
| Core **daemon**       | Plain Node (zero Electron imports) | Claude Agent SDK, WS server, task supervisor, capability manifest, config, memory |

The daemon is fully headless. Keeping it free of Electron imports is a hard rule, not a
convention: it is what lets the brain run in WSL while the UI runs on Windows.

## Monorepo layout

```
packages/
  shared/                  WS protocol + Zod schemas + domain types (the contract every process imports)
  core/                    The daemon - WS server, brain, tool policy, task supervisor, config, memory
  voice-providers/         Swappable VoiceProvider interface + GPT Realtime + local cascade
  wakeword-openwakeword/   Streaming melspec → embedding → wake-model pipeline over onnxruntime-web
  app/                     Electron shell - main, preloads, overlay renderer, chat renderer
```

All packages are TypeScript strict. `shared` is the single source of truth for message
types: change the protocol there first and let the typechecker surface the fallout.

## Install

### Prerequisites

- **Windows 10/11** for the desktop overlay, tray, and global hotkeys
- Node.js ≥ 20 ([nvm-windows](https://github.com/coreybutler/nvm-windows) recommended)
- pnpm 10: `npm install -g pnpm@10.33.0`
- A Claude Pro or Max subscription (the daemon uses Claude Code via the Agent SDK)
- An OpenAI API key, for GPT Realtime voice (not needed if you install the local cascade packages)

```bash
git clone https://github.com/jimmyjames177414/worker-king.git
cd worker-king
pnpm install
pnpm build          # shared → core → voice-providers → wakeword → app, in dependency order
pnpm typecheck      # strict TypeScript across all packages
pnpm test:headless  # unit tests, no GUI required
```

### Commands

```bash
pnpm daemon         # run the brain headless on any OS
pnpm app            # run the full Electron desktop app (Windows)
pnpm lint           # eslint across packages
pnpm format:check   # prettier
```

Build the daemon before `pnpm app`. The Electron shell spawns the built output, not
ts-node:

```bash
pnpm --filter @workerking/core run build
pnpm app
```

### Debugging

Two VS Code launch profiles (F5): **Debug Daemon (core)**, plain Node with source maps and
working breakpoints; and **Debug App (Electron main + daemon)**, full dev mode with an HMR
renderer and the daemon supervised by the shell. Both write to `tail-logs/`.

WorkerKing logs only to the console by default. The PowerShell runners capture a live
session so you (or Claude) can read it:

```powershell
scripts/run-with-logs.ps1 -Target daemon   # or app
scripts/tail-logs.ps1 -Follow -Timeout 5   # always time-bounded, never blocks
scripts/tail-logs.ps1 -Errors              # snapshot errors only
scripts/stop-logs.ps1
```

## Configuration

With `pnpm app` on Windows, settings live in `%APPDATA%\@workerking\app\config.json`
(`electron-store`). Secrets are stored separately via Windows DPAPI (`safeStorage`).

| Key                | Default               | Description                                          |
| ------------------ | --------------------- | ---------------------------------------------------- |
| `assistantName`    | `WorkerKing`          | Companion name used in prompts and notifications     |
| `personality`      | _(see source)_        | Personality injected into the system prompt          |
| `voiceProvider`    | `gpt-realtime`        | `gpt-realtime` or `local-cascade`                    |
| `openaiModel`      | `gpt-realtime-mini`   | OpenAI Realtime model                                |
| `hotkey`           | `Control+Shift+Space` | Global push-to-talk shortcut                         |
| `explainHotkey`    | `Control+Shift+E`     | Explain-selection shortcut                           |
| `claudeHost`       | `auto`                | Where Claude Code lives: `auto`, `windows`, or `wsl` |
| `wakeWordEnabled`  | `false`               | Always-listening wake-word detection                 |
| `screenAwareness`  | `false`               | Allow the daemon to capture screenshots for context  |
| `memoryEnabled`    | `true`                | Persist conversation memory across sessions          |
| `remindersEnabled` | `true`                | Allow the assistant to set and fire reminders        |
| `proactiveEnabled` | `false`               | Allow unprompted proactive check-ins                 |
| `repoRoots`        | _(empty)_             | Folders whose subfolders are your projects           |
| `envNotes`         | _(empty)_             | What it should know about your PC, in your own words |
| `sprintUrl`        | _(empty)_             | Address of a sprint dashboard of your own            |

Note which defaults are `false`. Wake-word, screen capture, and proactive check-ins are
the three settings that change what the assistant does when you are _not_ talking to it.

### Tell it about your PC

It knows nothing about your folders and your own programs until you say so, in Settings
under Workspace and Integrations. An example:

| Setting           | For example                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Repo roots        | `C:\code` and, for WSL, `\\wsl.localhost\Ubuntu\home\me\code`, one folder per line. Then "work on my-project" finds the folder. |
| Environment notes | `The shop runs with "pnpm dev" in C:\code\shop. Start servers in the background.`                                               |
| Sprint dashboard  | `http://127.0.0.1:8080`                                                                                                         |

The sprint dashboard is a small web server of your own; WorkerKing does not come with one,
and looks for none while the field is empty. It has to answer `GET /api/state` (JSON with
`sprint`, `focus`, `prs` and `staleness`), `GET /api/diff`, `POST /api/refresh`, and
`GET /events` (server-sent events named `diff`). With it, "morning" gives you a standup
briefing, and new work items are announced. If an earlier version found your dashboard by
itself: it no longer does, so enter the address once.

## Voice providers

Two backends behind one `VoiceProvider` interface. Adding a third means implementing that
interface in `packages/voice-providers/` and nothing else.

**GPT Realtime** (default): full-duplex WebRTC via OpenAI's Realtime API. Low latency
and natural turn-taking, with barge-in supported. Needs an OpenAI key, stored encrypted
via DPAPI and never handed to the renderer; the renderer receives a short-lived ephemeral
key instead.

**Local cascade**: `Whisper STT → Claude text brain → Kokoro TTS`, entirely on your
machine, no cloud voice API. Ships in the repo but needs the optional ML packages above
before the toggle will enable.

## What it will not do

- It is Windows-only in practice. The daemon is portable and the tests run on Linux
  CI, but the overlay, tray, global hotkeys, and DPAPI secret storage are all Windows APIs.
  There is no macOS or Linux desktop shell.
- It does not sandbox the tools it runs. The permission policy decides _whether_ a
  `Bash` or `Write` call happens; once approved it runs with your user's privileges, in
  your files. The gate is a confirmation prompt, not a container.
- Voice recognition is not authentication. Nothing distinguishes your voice from
  anyone else's within earshot. That is exactly why tools that can change something ask before acting. If
  you leave the session open in a shared room, treat it as an open terminal.
- Cloud voice means cloud audio. With the GPT Realtime provider, your speech goes to
  OpenAI under your key. Only the local cascade avoids that, and it needs the optional
  packages installed.
- Wake word does not survive packaging yet. The detector loads its ONNX models over
  `fetch`, which is unavailable on the `file://` page a packaged build serves. It falls
  back to a detector that never fires and logs why, so in a packaged build the wake word
  is a no-op and push-to-talk is the way in. It works in dev.
- It is a personal project, not a product. No installer, no auto-update, no telemetry,
  no support commitment. Expect to build it yourself.

## Technology

| Layer              | Technology                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| Desktop shell      | [Electron](https://www.electronjs.org)                                                              |
| Build tooling      | [electron-vite](https://electron-vite.org), [Vite](https://vitejs.dev)                              |
| Language           | TypeScript (strict, Node ≥ 20)                                                                      |
| Package manager    | [pnpm](https://pnpm.io) 10 (workspace monorepo)                                                     |
| AI brain           | [Claude Code](https://claude.ai/code) via the Claude Agent SDK                                      |
| Voice (cloud)      | [OpenAI Realtime API](https://platform.openai.com/docs/guides/realtime) (`@openai/agents-realtime`) |
| Wake word          | [onnxruntime-web](https://onnxruntime.ai) (openWakeWord pipeline)                                   |
| WS protocol        | [ws](https://github.com/websockets/ws) + [Zod](https://zod.dev) schemas                             |
| Secrets            | Electron `safeStorage` (Windows DPAPI)                                                              |
| Config persistence | [electron-store](https://github.com/sindresorhus/electron-store)                                    |
| Tests              | [Vitest](https://vitest.dev)                                                                        |

## Contributing

Pull requests welcome. Three rules that keep the architecture honest:

1. Keep `core` free of Electron imports: it is what lets the daemon run in WSL.
2. Keep `shared` the single source of protocol truth. Change types there first.
3. Run `pnpm typecheck && pnpm test:headless` before opening a PR.

Read next: [AGENTS.md](AGENTS.md) for the working conventions,
[WORKFLOW.md](WORKFLOW.md) for the delivery loop, and
[docs/phase2-windows-checklist.md](docs/phase2-windows-checklist.md) for the manual
Windows verification pass that CI cannot do.

## Credits

Created and maintained by **[jimmyjames177414](https://github.com/jimmyjames177414)** -
contact: [jimmyjames177414@gmail.com](mailto:jimmyjames177414@gmail.com)

Built on [Anthropic Claude](https://www.anthropic.com) (the brain), the
[OpenAI Realtime API](https://platform.openai.com/docs/guides/realtime) (the voice layer),
[Electron](https://www.electronjs.org) (the shell), and
[electron-vite](https://electron-vite.org) (the build).

## License

MIT © [jimmyjames177414](https://github.com/jimmyjames177414)
