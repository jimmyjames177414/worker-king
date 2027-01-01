import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { askOnScreen, OK_WAITS_MS } from './askOnScreen.js';

/** As much of a page as the question needs: elements that can be found and clicked. */
class FakeElement {
  textContent = '';
  children: FakeElement[] = [];
  listeners: Record<string, (e?: unknown) => void> = {};
  parent?: FakeElement;
  focused = false;
  hidden = false;
  disabled = false;
  scrollHeight = 0;
  clientHeight = 0;
  scrollTop = 0;
  /** As in a browser: a disabled button takes no click. */
  click() {
    this.listeners.pointerdown?.();
    this.letGo();
  }
  letGo() {
    if (!this.disabled) this.listeners.click({ detail: 1 });
  }
  addEventListener(type: string, fn: (e?: unknown) => void) {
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
    body.children[0].children[2].children.find((b) => b.textContent === label)!;
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  let resize: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    body = new FakeElement();
    vi.stubGlobal('document', { body, createElement: () => new FakeElement() });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(fn: () => void) {
          resize = fn;
        }
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('answers with the button that was clicked, and Cancel has the focus', async () => {
    const yes = askOnScreen('rm *', 1000);
    await wait(OK_WAITS_MS);
    expect(questions()).toEqual(['rm *']);
    expect(button('Cancel').focused).toBe(true);
    button('OK').click();
    expect(await yes).toBe(true);

    const no = askOnScreen('rm *', 1000);
    await settle();
    button('Cancel').click();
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
    await wait(OK_WAITS_MS);
    button('OK').click();
    expect([await first, await second, await third]).toEqual([undefined, undefined, true]);
  });

  it('takes no second click of a double click for the next question', async () => {
    const first = askOnScreen('rm a', 120_000);
    const second = askOnScreen('rm b', 120_000);
    await wait(OK_WAITS_MS);
    button('OK').click();
    expect(await first).toBe(true);
    await settle();
    let answered = false;
    void second.then(() => (answered = true));
    for (const pause of [120, 180, 400]) {
      await wait(pause); // 120, 300 and 700 ms after the first click
      expect(button('OK').disabled).toBe(true);
      button('OK').click();
      await settle();
      expect(answered).toBe(false);
      expect(questions()).toEqual(['rm b']);
    }
    await wait(100);
    button('OK').click();
    expect(await second).toBe(true);
  });

  it('takes no click that began before OK was ready', async () => {
    const answer = askOnScreen('rm a', 1000);
    await settle();
    button('OK').listeners.pointerdown();
    await wait(OK_WAITS_MS);
    button('OK').letGo();
    await wait(200);
    expect(await answer).toBeUndefined();
  });

  it('takes a no for a new question at once', async () => {
    const cancel = askOnScreen('rm a', 120_000);
    const escape = askOnScreen('rm b', 120_000);
    await settle();
    button('Cancel').click();
    expect(await cancel).toBe(false);
    await settle();
    body.children[0].listeners.cancel();
    expect(await escape).toBe(false);
  });

  it('does not take a key that is held down for a yes', async () => {
    void askOnScreen('rm a', 1000);
    await settle();
    const preventDefault = vi.fn();
    button('OK').listeners.keydown({ repeat: false, preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    button('OK').listeners.keydown({ repeat: true, preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce(); // so the browser makes no click of it
    await wait(1000);
  });

  it('says that a long command goes on below the edge, until its end is reached', async () => {
    void askOnScreen('line\n'.repeat(60) + 'rm *', 1000);
    await settle();
    const [words, more] = body.children[0].children;
    Object.assign(words, { scrollHeight: 100, clientHeight: 100 });
    resize();
    expect(more.hidden).toBe(true);
    Object.assign(words, { scrollHeight: 720, clientHeight: 360 });
    resize();
    expect(more.hidden).toBe(false);
    expect(more.textContent).toContain('There is more');
    words.scrollTop = 360;
    words.listeners.scroll();
    expect(more.textContent).not.toContain('There is more');
    await wait(1000);
  });
});
