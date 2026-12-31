import { describe, it, expect, vi } from 'vitest';
import type {
  Options,
  PreToolUseHookInput,
  SDKMessage,
  SyncHookJSONOutput,
} from '@anthropic-ai/claude-agent-sdk';
import {
  ClaudeBackend,
  ClaudeAuthError,
  ClaudeRateLimitError,
  extractTextDelta,
  extractThinking,
  extractToolResults,
  extractToolUseBlocks,
  extractUsage,
  type ClaudeQueryFn,
} from './ClaudeBackend.js';

/** Build a fake stream_event carrying a text delta. */
function textDelta(text: string): SDKMessage {
  return {
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
    parent_tool_use_id: null,
    uuid: 'u',
    session_id: 's',
  } as unknown as SDKMessage;
}

/** An assistant message carrying tool_use + thinking blocks. */
function assistantMsg(content: unknown[], parentToolUseId: string | null = null): SDKMessage {
  return {
    type: 'assistant',
    message: { role: 'assistant', content },
    parent_tool_use_id: parentToolUseId,
    uuid: 'u',
    session_id: 's',
  } as unknown as SDKMessage;
}

/** A user message carrying tool_result blocks (how the SDK feeds output back). */
function userToolResult(content: unknown[], parentToolUseId: string | null = null): SDKMessage {
  return {
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: parentToolUseId,
    uuid: 'u',
    session_id: 's',
  } as unknown as SDKMessage;
}

function successResult(sessionId: string, result: string): SDKMessage {
  return {
    type: 'result',
    subtype: 'success',
    session_id: sessionId,
    result,
    is_error: false,
    num_turns: 1,
  } as unknown as SDKMessage;
}

/** Turn an array of messages into a queryFn that yields them. */
function fakeQuery(messages: SDKMessage[], onParams?: (p: unknown) => void): ClaudeQueryFn {
  return (params) => {
    onParams?.(params);
    return (async function* () {
      for (const m of messages) yield m;
    })();
  };
}

describe('extractTextDelta', () => {
  it('extracts text from a content_block_delta/text_delta', () => {
    expect(
      extractTextDelta({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } }),
    ).toBe('hi');
  });
  it('ignores non-text events', () => {
    expect(extractTextDelta({ type: 'message_start' })).toBeUndefined();
    expect(extractTextDelta(null)).toBeUndefined();
    expect(
      extractTextDelta({ type: 'content_block_delta', delta: { type: 'input_json_delta' } }),
    ).toBeUndefined();
  });
});

describe('ClaudeBackend.respond', () => {
  it('streams text deltas and returns the accumulated text', async () => {
    const backend = new ClaudeBackend({
      queryFn: fakeQuery([
        textDelta('Hello'),
        textDelta(', '),
        textDelta('world'),
        successResult('sess-1', 'Hello, world'),
      ]),
    });

    const deltas: string[] = [];
    const full = await backend.respond('hi', (d) => deltas.push(d));

    expect(deltas).toEqual(['Hello', ', ', 'world']);
    expect(full).toBe('Hello, world');
  });

  it('falls back to result text when no deltas were streamed', async () => {
    const backend = new ClaudeBackend({
      queryFn: fakeQuery([successResult('s', 'terse answer')]),
    });
    const full = await backend.respond('hi', () => {});
    expect(full).toBe('terse answer');
  });

  it('captures session_id and resumes it on the next message', async () => {
    const seenParams: unknown[] = [];
    const qf = vi
      .fn<ClaudeQueryFn>()
      .mockImplementationOnce(
        fakeQuery([textDelta('one'), successResult('sess-A', 'one')], (p) => seenParams.push(p)),
      )
      .mockImplementationOnce(
        fakeQuery([textDelta('two'), successResult('sess-A', 'two')], (p) => seenParams.push(p)),
      );

    const backend = new ClaudeBackend({ queryFn: qf as ClaudeQueryFn });

    await backend.respond('first', () => {});
    expect(backend.getSessionId()).toBe('sess-A');
    await backend.respond('second', () => {});

    // First call has no resume; second resumes the captured session.
    const opts0 = (seenParams[0] as { options?: { resume?: string } }).options;
    const opts1 = (seenParams[1] as { options?: { resume?: string } }).options;
    expect(opts0?.resume).toBeUndefined();
    expect(opts1?.resume).toBe('sess-A');
  });

  it('reads cwd live and resets the session when the project changes (F1)', async () => {
    let cwd: string | undefined = '/repo/a';
    const seen: unknown[] = [];
    const qf = vi
      .fn<ClaudeQueryFn>()
      .mockImplementationOnce(fakeQuery([successResult('s1', 'ok')], (p) => seen.push(p)))
      .mockImplementationOnce(fakeQuery([successResult('s2', 'ok')], (p) => seen.push(p)))
      .mockImplementationOnce(fakeQuery([successResult('s3', 'ok')], (p) => seen.push(p)));
    const backend = new ClaudeBackend({ queryFn: qf as ClaudeQueryFn, cwdProvider: () => cwd });

    await backend.respond('one', () => {}); // session s1, cwd a
    await backend.respond('two', () => {}); // same cwd → resumes s1
    cwd = '/repo/b';
    await backend.respond('three', () => {}); // cwd changed → no resume

    const opts = (i: number) =>
      (seen[i] as { options?: { resume?: string; cwd?: string } }).options;
    expect(opts(1)?.resume).toBe('s1'); // 2nd call resumed within the same project
    expect(opts(1)?.cwd).toBe('/repo/a');
    expect(opts(2)?.resume).toBeUndefined(); // 3rd call: project switched → fresh session
    expect(opts(2)?.cwd).toBe('/repo/b');
  });

  it('applies the persona as a preset+append system prompt', async () => {
    let captured: { options?: { systemPrompt?: unknown } } | undefined;
    const backend = new ClaudeBackend({
      personaAppend: 'You are Jarvis.',
      queryFn: fakeQuery([successResult('s', 'ok')], (p) => {
        captured = p as typeof captured;
      }),
    });
    await backend.respond('hi', () => {});
    expect(captured?.options?.systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
      append: 'You are Jarvis.',
    });
  });

  it('brings every tool that is not known to be harmless to canUseTool', async () => {
    let options: Options | undefined;
    const backend = new ClaudeBackend({
      canUseTool: async () => ({ behavior: 'deny', message: 'no' }),
      queryFn: fakeQuery([successResult('s', 'ok')], (p) => {
        options = (p as { options?: Options }).options;
      }),
    });
    await backend.respond('hi', () => {});
    const hook = options?.hooks?.PreToolUse?.[0]?.hooks[0];
    const decision = async (tool_name: string, permission_mode = 'default') => {
      const input = { hook_event_name: 'PreToolUse', tool_name, tool_input: {}, permission_mode };
      const out = await hook?.(input as unknown as PreToolUseHookInput, 'id', {
        signal: new AbortController().signal,
      });
      return (out as SyncHookJSONOutput).hookSpecificOutput;
    };
    const ask = { hookEventName: 'PreToolUse', permissionDecision: 'ask' };
    expect(await decision('CronCreate')).toEqual(ask);
    expect(await decision('SomeToolOfNextYear')).toEqual(ask);
    expect(await decision('Bash', 'acceptEdits')).toEqual(ask);
    expect(await decision('Read')).toBeUndefined();
    expect(await decision('mcp__workerking__recall')).toBeUndefined();
  });

  it('maps auth-shaped failures to ClaudeAuthError', async () => {
    const backend = new ClaudeBackend({
      queryFn: () =>
        (async function* (): AsyncGenerator<SDKMessage> {
          throw new Error('Not logged in: please run claude login');
        })(),
    });
    await expect(backend.respond('hi', () => {})).rejects.toBeInstanceOf(ClaudeAuthError);
  });

  it('throws on a non-success result subtype', async () => {
    const backend = new ClaudeBackend({
      queryFn: fakeQuery([
        { type: 'result', subtype: 'error_max_turns', session_id: 's' } as unknown as SDKMessage,
      ]),
    });
    await expect(backend.respond('hi', () => {})).rejects.toThrow(/error_max_turns/);
  });

  it('maps a 429 to ClaudeRateLimitError, parsing retry-after', async () => {
    const backend = new ClaudeBackend({
      queryFn: () =>
        (async function* (): AsyncGenerator<SDKMessage> {
          throw new Error('HTTP 429 too many requests; retry-after: 30');
        })(),
    });
    const err = await backend.respond('hi', () => {}).catch((e) => e);
    expect(err).toBeInstanceOf(ClaudeRateLimitError);
    expect((err as ClaudeRateLimitError).retryAfterSec).toBe(30);
  });

  it('maps an error_usage_limit subtype to ClaudeRateLimitError', async () => {
    const backend = new ClaudeBackend({
      queryFn: fakeQuery([
        { type: 'result', subtype: 'error_usage_limit', session_id: 's' } as unknown as SDKMessage,
      ]),
    });
    await expect(backend.respond('hi', () => {})).rejects.toBeInstanceOf(ClaudeRateLimitError);
  });

  it('captures usage from the result message', async () => {
    const backend = new ClaudeBackend({
      queryFn: fakeQuery([
        {
          type: 'result',
          subtype: 'success',
          session_id: 's',
          result: 'ok',
          usage: { input_tokens: 12, output_tokens: 34 },
          total_cost_usd: 0.001,
        } as unknown as SDKMessage,
      ]),
    });
    await backend.respond('hi', () => {});
    expect(backend.getLastUsage()).toEqual({
      inputTokens: 12,
      outputTokens: 34,
      totalCostUsd: 0.001,
    });
  });
});

describe('extractUsage', () => {
  it('returns undefined when no usage fields are present', () => {
    expect(extractUsage({ type: 'result' })).toBeUndefined();
    expect(extractUsage(null)).toBeUndefined();
  });
});

describe('activity extractors', () => {
  it('extractToolUseBlocks returns id + name + input for each tool_use', () => {
    const msg = assistantMsg([
      { type: 'text', text: 'let me look' },
      { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts' } },
      { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'ls' } },
    ]);
    expect(extractToolUseBlocks(msg)).toEqual([
      { id: 't1', name: 'Read', input: { file_path: 'a.ts' } },
      { id: 't2', name: 'Bash', input: { command: 'ls' } },
    ]);
  });

  it('extractToolResults reads tool_use_id + is_error + content from a user msg', () => {
    const msg = userToolResult([
      { type: 'tool_result', tool_use_id: 't1', is_error: false, content: 'ok' },
      { type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'boom' },
    ]);
    expect(extractToolResults(msg)).toEqual([
      { toolId: 't1', isError: false, content: 'ok' },
      { toolId: 't2', isError: true, content: 'boom' },
    ]);
  });

  it('extractThinking pulls complete thinking blocks', () => {
    const msg = assistantMsg([
      { type: 'thinking', thinking: 'first' },
      { type: 'text', text: 'visible' },
      { type: 'thinking', thinking: 'second' },
    ]);
    expect(extractThinking(msg)).toEqual(['first', 'second']);
  });
});

describe('ClaudeBackend.respond activity', () => {
  it('surfaces tool inputs, results, and thinking to the activity handlers', async () => {
    const backend = new ClaudeBackend({
      queryFn: fakeQuery([
        assistantMsg([
          { type: 'thinking', thinking: 'planning' },
          { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.ts' } },
        ]),
        userToolResult([
          { type: 'tool_result', tool_use_id: 't1', is_error: false, content: 'code' },
        ]),
        successResult('s', 'done'),
      ]),
    });

    const tools: Array<{ id: string; name: string }> = [];
    const results: Array<{ toolId: string; isError: boolean }> = [];
    const thinks: string[] = [];
    await backend.respond('go', () => {}, {
      onToolInput: ({ id, name }) => tools.push({ id, name }),
      onToolResult: ({ toolId, isError }) => results.push({ toolId, isError }),
      onThinking: (t) => thinks.push(t),
    });

    expect(tools).toEqual([{ id: 't1', name: 'Read' }]);
    expect(results).toEqual([{ toolId: 't1', isError: false }]);
    expect(thinks).toEqual(['planning']);
  });

  it('skips sub-agent (parent_tool_use_id) tool activity', async () => {
    const backend = new ClaudeBackend({
      queryFn: fakeQuery([
        assistantMsg(
          [{ type: 'tool_use', id: 'nested', name: 'Bash', input: { command: 'rm' } }],
          'parent-1',
        ),
        userToolResult(
          [{ type: 'tool_result', tool_use_id: 'nested', is_error: false, content: 'x' }],
          'parent-1',
        ),
        successResult('s', 'done'),
      ]),
    });

    const tools: string[] = [];
    const results: string[] = [];
    await backend.respond('go', () => {}, {
      onToolInput: ({ id }) => tools.push(id),
      onToolResult: ({ toolId }) => results.push(toolId),
    });

    expect(tools).toEqual([]); // nested tool_use filtered
    expect(results).toEqual([]); // nested tool_result filtered
  });
});
