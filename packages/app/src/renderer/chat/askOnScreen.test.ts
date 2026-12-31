import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { askOnScreen } from './askOnScreen.js';

/** As much of a page as the question needs: elements that can be found and clicked. */
class FakeElement {
  textContent = '';
  children: FakeElement[] = [];
  listeners: Record<string, () => void> = {};
  parent?: FakeElement;
  focused = false;
  addEventListener(type: string, fn: () => void) {
    this.listeners[type] = fn;
  }
  append(...els: FakeElement[]) {
    for (const el of els) el.parent = this;
    this.children.push(...els);
  }
  remove() {
    const siblings = this.parent!.children;
    siblings.splice(siblings.indexOf(this), 1);
  }
  showModal() {}
  focus() {
    this.focused = true;
  }
}

describe('askOnScreen', () => {
  let body: FakeElement;
  const questions = () => body.children.map((d) => d.children[0].textContent);
  const button = (label: string) =>
    body.children[0].children[1].children.find((b) => b.textContent === label)!;
  const settle = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    vi.useFakeTimers();
    body = new FakeElement();
    vi.stubGlobal('document', { body, createElement: () => new FakeElement() });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('answers with the button that was clicked, and Cancel has the focus', async () => {
    const yes = askOnScreen('rm *', 1000);
    await settle();
    expect(questions()).toEqual(['rm *']);
    expect(button('Cancel').focused).toBe(true);
    button('OK').listeners.click();
    expect(await yes).toBe(true);

    const no = askOnScreen('rm *', 1000);
    await settle();
    button('Cancel').listeners.click();
    expect(await no).toBe(false);

    const escape = askOnScreen('rm *', 1000);
    await settle();
    body.children[0].listeners.cancel();
    expect(await escape).toBe(false);
    expect(questions()).toEqual([]);
  });

  it('goes away when the time is up, and that is not a no', async () => {
    const answer = askOnScreen('rm *', 1000);
    await vi.advanceTimersByTimeAsync(999);
    expect(questions()).toEqual(['rm *']);
    await vi.advanceTimersByTimeAsync(1);
    expect(questions()).toEqual([]);
    expect(await answer).toBeUndefined();
  });

  it('asks one question at a time and never one whose time is over', async () => {
    const first = askOnScreen('first', 1000);
    const second = askOnScreen('second', 1000);
    const third = askOnScreen('third', 3000);
    await settle();
    expect(questions()).toEqual(['first']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(questions()).toEqual(['third']);
    button('OK').listeners.click();
    expect([await first, await second, await third]).toEqual([undefined, undefined, true]);
  });
});
