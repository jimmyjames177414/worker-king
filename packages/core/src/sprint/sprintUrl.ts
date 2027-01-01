import { completeHttpUrl } from '@workerking/shared';
import type { ConfigStore } from '../config/ConfigStore.js';

/**
 * Address of the user's own sprint dashboard (config `sprintUrl`), or undefined
 * when none is set. Nothing in the daemon looks for a dashboard until it is.
 */
export function sprintUrl(config: Pick<ConfigStore, 'get'>): string | undefined {
  return completeHttpUrl((config.get('sprintUrl') as string | undefined) ?? '');
}
