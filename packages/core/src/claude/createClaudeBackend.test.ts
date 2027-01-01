import { describe, it, expect, vi } from 'vitest';
import { startup } from '@anthropic-ai/claude-agent-sdk';
import { hasNoLogin, probeClaude } from './createClaudeBackend.js';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: vi.fn(),
  startup: vi.fn().mockRejectedValue(new Error('no Claude Code in a test')),
}));

describe('probeClaude', () => {
  it('loads no settings files, so a project folder cannot run its hooks at the start', async () => {
    await probeClaude('/some/project');
    expect(vi.mocked(startup).mock.calls[0][0]?.options).toEqual({
      cwd: '/some/project',
      settingSources: [],
    });
  });
});

// The answers of the real Claude Code, one for each way to be (or not be) logged in.
describe('hasNoLogin', () => {
  it('sees that there is no login', () => {
    expect(hasNoLogin({ tokenSource: 'none', apiProvider: 'firstParty' })).toBe(true);
  });

  it('is content with a login, a token, a key or another provider', () => {
    expect(hasNoLogin({ subscriptionType: 'Claude Max', apiProvider: 'firstParty' })).toBe(false);
    expect(hasNoLogin({ tokenSource: 'CLAUDE_CODE_OAUTH_TOKEN', apiProvider: 'firstParty' })).toBe(
      false,
    );
    expect(
      hasNoLogin({
        tokenSource: 'none',
        apiKeySource: 'ANTHROPIC_API_KEY',
        apiProvider: 'firstParty',
      }),
    ).toBe(false);
    expect(hasNoLogin({ apiProvider: 'bedrock' })).toBe(false);
  });

  it('does not claim it when Claude Code says nothing', () => {
    expect(hasNoLogin({})).toBe(false);
  });
});
