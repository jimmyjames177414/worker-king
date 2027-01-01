import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

describe('avatar states', () => {
  it('has a look of its own for each state', () => {
    for (const state of ['idle', 'listening', 'thinking', 'talking', 'alert']) {
      expect(html).toContain(`.avatar--${state} {`);
    }
  });

  it('keeps the default look weaker than the states, so a state can change it', () => {
    // An id beats a class: with a plain `#avatar { background; animation }` every
    // state looked like the idle one.
    const defaults = /^ *([^\n]*#avatar\)?) \{\n\s*--avatar-level/m.exec(html)?.[1];
    expect(defaults).toBe(':where(#avatar)');
  });
});
