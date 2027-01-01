import { describe, it, expect } from 'vitest';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { CapabilityManager } from './CapabilityManager.js';

describe('CapabilityManager', () => {
  it("loads the user's own settings, never those of the project folder", async () => {
    let seen: Options | undefined;
    const manager = new CapabilityManager({
      queryFn: ({ options }) => {
        seen = options;
        return {
          supportedCommands: async () => [],
          supportedAgents: async () => [],
          mcpServerStatus: async () => [],
        };
      },
      sdkOptions: { cwd: '/some/project' },
      broadcast: () => {},
    });
    await manager.refresh();
    expect(seen).toMatchObject({ cwd: '/some/project', settingSources: ['user'] });
  });
});
