import { describe, it, expect } from 'vitest';
import type { WsServer, WsClient, MessageHandler } from '../ws/server.js';
import type { WsEnvelope, PayloadOf, WsMessageKind } from '@workerking/shared';
import { ConfigStore } from '../config/ConfigStore.js';
import type { Brain } from '../brain/Brain.js';
import type { TaskRunEvents } from '../tasks/TaskManager.js';
import { Supervisor } from './Supervisor.js';

/** Minimal fake WsServer: just enough surface for the Supervisor to route messages. */
function fakeServer() {
  let handler: MessageHandler | undefined;
  return {
    onMessage: (h: MessageHandler) => {
      handler = h;
    },
    broadcast: () => {},
    findClient: () => undefined,
    onceReply: () => () => {},
    // Test helper, not part of the real WsServer surface.
    dispatch(client: WsClient, env: WsEnvelope) {
      handler?.(client, env);
    },
  };
}

function fakeClient(id: string): WsClient & { sent: Array<{ kind: string; payload: unknown }> } {
  const sent: Array<{ kind: string; payload: unknown }> = [];
  return {
    connectionId: id,
    role: 'chat',
    raw: {} as WsClient['raw'],
    sent,
    send: <K extends WsMessageKind>(kind: K, payload: PayloadOf<K>) => {
      sent.push({ kind, payload });
    },
  };
}

/** A brain whose `respond` resolves after a tick and records concurrent calls. */
function fakeBrain(): Brain & { maxConcurrent: number } {
  let inFlight = 0;
  const state = {
    maxConcurrent: 0,
  };
  return {
    id: 'fake',
    async respond(text: string, onDelta: (delta: string) => void): Promise<string> {
      inFlight++;
      state.maxConcurrent = Math.max(state.maxConcurrent, inFlight);
      // Yield a couple of microtask turns so a second concurrent call (if the
      // Supervisor didn't serialize) would overlap this one.
      await new Promise((r) => setTimeout(r, 5));
      onDelta(text);
      inFlight--;
      return text;
    },
    async run(_prompt: string, _events: TaskRunEvents, _signal: AbortSignal): Promise<void> {},
    get maxConcurrent() {
      return state.maxConcurrent;
    },
  };
}

/** A brain whose task `run` hangs until the task is aborted. */
function hangingBrain(): Brain {
  return {
    id: 'hanging',
    async respond(): Promise<string> {
      return '';
    },
    run(_prompt: string, _events: TaskRunEvents, signal: AbortSignal): Promise<void> {
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve()));
    },
  };
}

describe('Supervisor voice tool ids', () => {
  /** Send one voice.tool_call and return the tool result payload. */
  async function callTool(
    server: ReturnType<typeof fakeServer>,
    client: ReturnType<typeof fakeClient>,
    id: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    server.dispatch(client, {
      v: 1,
      id,
      kind: 'voice.tool_call',
      ts: 0,
      payload: { name, args },
    } as WsEnvelope<'voice.tool_call'>);
    await new Promise((r) => setTimeout(r, 5));
    const last = client.sent.filter((s) => s.kind === 'voice.tool_result').at(-1);
    return (last?.payload as { result: Record<string, unknown> }).result;
  }

  it('resolves a deictic task id to the one running task', async () => {
    // The voice model reaches for "current" (or an invented slug) far more often
    // than the uuid it was handed. Taken literally, cancel_task answers
    // {cancelled: false} and the user's spoken "stop" does nothing at all.
    const server = fakeServer();
    new Supervisor(server as unknown as WsServer, new ConfigStore(), hangingBrain());
    const client = fakeClient('c1');

    const started = await callTool(server, client, 't1', 'delegate_to_worker', {
      task: 'open the sprint app',
    });
    expect(started.status).toBe('started');

    const status = await callTool(server, client, 't2', 'check_task_status', {
      task_id: 'current',
    });
    expect(status.state).toBe('running');

    const cancelled = await callTool(server, client, 't3', 'cancel_task', { task_id: 'current' });
    expect(cancelled.cancelled).toBe(true);
  });

  it('stays literal when nothing is running, rather than guessing', async () => {
    const server = fakeServer();
    new Supervisor(server as unknown as WsServer, new ConfigStore(), hangingBrain());
    const client = fakeClient('c1');

    const cancelled = await callTool(server, client, 't1', 'cancel_task', { task_id: 'current' });
    expect(cancelled.cancelled).toBe(false);
  });
});

describe('Supervisor.handleChat serialization', () => {
  it('never runs brain.respond for two turns concurrently', async () => {
    const server = fakeServer();
    const brain = fakeBrain();
    new Supervisor(server as unknown as WsServer, new ConfigStore(), brain);
    const client = fakeClient('c1');

    // Fire two chat turns back-to-back, before either has a chance to resolve.
    server.dispatch(client, {
      v: 1,
      id: 'turn-1',
      kind: 'chat.user_message',
      ts: 0,
      payload: { text: 'first', messageId: 'm1' },
    } as WsEnvelope<'chat.user_message'>);
    server.dispatch(client, {
      v: 1,
      id: 'turn-2',
      kind: 'chat.user_message',
      ts: 0,
      payload: { text: 'second', messageId: 'm2' },
    } as WsEnvelope<'chat.user_message'>);

    // Give both turns time to fully complete.
    await new Promise((r) => setTimeout(r, 50));

    expect(brain.maxConcurrent).toBe(1);
    const done = client.sent.filter((s) => s.kind === 'chat.assistant_done');
    expect(done).toHaveLength(2);
    expect((done[0].payload as { messageId: string }).messageId).toBe('m1');
    expect((done[1].payload as { messageId: string }).messageId).toBe('m2');
  });
});
