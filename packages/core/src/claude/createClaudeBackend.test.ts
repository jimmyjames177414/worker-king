import { describe, it, expect } from 'vitest';
import { hasNoLogin } from './createClaudeBackend.js';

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
