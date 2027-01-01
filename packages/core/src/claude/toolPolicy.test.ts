import { describe, it, expect } from 'vitest';
import {
  createToolPolicy,
  isHarmlessTool,
  mustReachGate,
  summarizeToolCall,
  type ToolConfirmer,
} from './toolPolicy.js';

const yes: ToolConfirmer = { confirm: async () => true };
const no: ToolConfirmer = { confirm: async () => false };

describe('isHarmlessTool', () => {
  it('passes tools that only look, and nothing else', () => {
    expect(isHarmlessTool('Read')).toBe(true);
    expect(isHarmlessTool('Grep')).toBe(true);
    expect(isHarmlessTool('mcp__workerking__recall')).toBe(true);
    expect(isHarmlessTool('mcp__local-transcriber__tail_transcript')).toBe(true);
    expect(isHarmlessTool('Bash')).toBe(false);
    expect(isHarmlessTool('Write')).toBe(false);
    expect(isHarmlessTool('Monitor')).toBe(false);
  });

  it('does not trust an MCP server the app did not add', () => {
    expect(isHarmlessTool('mcp__claude_ai_Gmail__send_message')).toBe(false);
    expect(isHarmlessTool('mcp__workerking_lookalike__x')).toBe(false);
  });
});

describe('mustReachGate', () => {
  it('sends every tool that is not harmless to the gate', () => {
    expect(mustReachGate({ tool: 'CronCreate' })).toBe(true);
    expect(mustReachGate({ tool: 'SomeToolOfNextYear' })).toBe(true);
    expect(mustReachGate({ tool: 'Read' })).toBe(false);
    expect(mustReachGate({ tool: 'Agent' })).toBe(false);
    expect(mustReachGate({ tool: 'Agent', input: { isolation: 'remote' } })).toBe(true);
  });

  it('leaves a shell to Claude Code only where Claude Code asks', () => {
    expect(mustReachGate({ tool: 'Bash', permissionMode: 'default' })).toBe(false);
    expect(mustReachGate({ tool: 'Bash', permissionMode: 'acceptEdits' })).toBe(true);
    expect(mustReachGate({ tool: 'PowerShell', permissionMode: 'bypassPermissions' })).toBe(true);
    expect(mustReachGate({ tool: 'Bash' })).toBe(true);
  });
});

describe('createToolPolicy', () => {
  it('auto allows everything', async () => {
    const decide = createToolPolicy({ mode: () => 'auto', confirmer: no });
    expect(await decide('Bash', { command: 'rm -rf /' })).toEqual({ behavior: 'allow' });
  });

  it('readonly denies mutating tools but allows read tools', async () => {
    const decide = createToolPolicy({ mode: () => 'readonly' });
    expect((await decide('Write', { file_path: 'a' })).behavior).toBe('deny');
    expect(await decide('Read', { file_path: 'a' })).toEqual({ behavior: 'allow' });
  });

  it('gated allows a mutating tool only when the user approves', async () => {
    const approve = createToolPolicy({ mode: () => 'gated', confirmer: yes });
    const decline = createToolPolicy({ mode: () => 'gated', confirmer: no });
    expect(await approve('Bash', { command: 'ls' })).toEqual({ behavior: 'allow' });
    expect((await decline('Bash', { command: 'ls' })).behavior).toBe('deny');
  });

  it('gated fails closed when no confirmer is wired', async () => {
    const decide = createToolPolicy({ mode: () => 'gated' });
    expect((await decide('Bash', { command: 'ls' })).behavior).toBe('deny');
  });

  it('gated asks for every tool it does not know, not only for the listed shells', async () => {
    for (const tool of [
      'Monitor',
      'PowerShell',
      'KillShell',
      'CronCreate',
      'SomeToolOfNextYear',
      'mcp__claude_ai_Gmail__send_message',
    ]) {
      const asked: string[] = [];
      const confirm = async (req: { tool: string }) => {
        asked.push(req.tool);
        return false;
      };
      const decide = createToolPolicy({ mode: () => 'gated', confirmer: { confirm } });
      expect((await decide(tool, { command: 'rm *.jpg' })).behavior).toBe('deny');
      expect(asked).toEqual([tool]);
    }
  });

  it('readonly denies an MCP server the app did not add', async () => {
    const decide = createToolPolicy({ mode: () => 'readonly' });
    expect((await decide('mcp__claude_ai_Gmail__send_message', {})).behavior).toBe('deny');
    expect((await decide('mcp__workerking__get_standup_state', {})).behavior).toBe('allow');
  });

  it('tells Claude whether the user said no or nobody answered', async () => {
    const nobody: ToolConfirmer = { confirm: async () => undefined };
    const ask = (confirmer: ToolConfirmer) =>
      createToolPolicy({ mode: () => 'gated', confirmer })('Bash', { command: 'rm *' });
    expect(await ask(nobody)).toEqual({
      behavior: 'deny',
      message: expect.stringMatching(/^Nobody answered/),
    });
    expect(await ask(no)).toEqual({
      behavior: 'deny',
      message: expect.stringMatching(/^The user declined/),
    });
  });

  it('never gates harmless tools', async () => {
    const decide = createToolPolicy({ mode: () => 'gated', confirmer: no });
    expect(await decide('Read', { file_path: 'a' })).toEqual({ behavior: 'allow' });
  });
});

describe('summarizeToolCall', () => {
  it('describes a Bash command and a file edit', () => {
    expect(summarizeToolCall('Bash', { command: 'git push' })).toContain('git push');
    expect(summarizeToolCall('Write', { file_path: '/tmp/x' })).toContain('/tmp/x');
  });

  it('shows the command of any tool that runs one, and the input of an unknown tool', () => {
    expect(summarizeToolCall('Monitor', { command: 'rm *.jpg' })).toBe(
      'Run a command with Monitor: rm *.jpg',
    );
    expect(summarizeToolCall('SomeToolOfNextYear', { target: 'photos' })).toBe(
      'Use the SomeToolOfNextYear tool: {"target":"photos"}',
    );
    expect(summarizeToolCall('SomeToolOfNextYear', {})).toBe('Use the SomeToolOfNextYear tool');
  });
});
