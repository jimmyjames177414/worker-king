/** How long a new question takes no OK. A no counts at once. */
export const OK_WAITS_MS = 800;

/**
 * The question before a tool runs (N1). A dialog of our own instead of
 * `window.confirm`, which nothing but a click can close: this one goes away when
 * the time is up, so nobody is left clicking OK on a question that is long over.
 *
 * Resolves true only for a click on OK, false for Cancel or Escape, and undefined
 * when nobody answered in time. Cancel has the focus, so a key pressed while the
 * question pops up can never approve it. OK takes no click at first: the next
 * question comes up on the same spot, and the second click of a double click
 * would approve a command that nobody has read.
 */
export function askOnScreen(text: string, timeoutMs: number): Promise<boolean | undefined> {
  const until = Date.now() + timeoutMs;
  // One question at a time, but the clock of each runs from its arrival, as it
  // does in the daemon.
  const answer = lastQuestion.then(() => show(text, until - Date.now()));
  lastQuestion = answer;
  return answer;
}

let lastQuestion: Promise<unknown> = Promise.resolve();

function show(text: string, timeoutMs: number): Promise<boolean | undefined> {
  if (timeoutMs <= 0) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'ask';
    const words = document.createElement('div');
    words.className = 'ask__text';
    words.textContent = text; // never HTML: the command comes from the model
    // A long command runs on below the edge: say so, and say when it has ended.
    const more = document.createElement('div');
    more.className = 'ask__more';
    const showMore = () => {
      const below = words.scrollHeight - words.clientHeight - words.scrollTop;
      more.hidden = words.scrollHeight <= words.clientHeight;
      more.textContent = below > 1 ? '↓ There is more. Scroll down to read it all.' : 'The end.';
    };
    words.addEventListener('scroll', showMore);
    const resized = new ResizeObserver(showMore); // also reports the first size
    resized.observe(words);
    const buttons = document.createElement('div');
    buttons.className = 'ask__buttons';

    const finish = (answer: boolean | undefined) => {
      clearTimeout(timer);
      clearTimeout(okTimer);
      resized.disconnect();
      dialog.remove();
      resolve(answer);
    };
    let pressed = false; // the mouse went down on OK when it was ready
    const button = (label: string, className: string, answer: boolean) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = className;
      b.textContent = label;
      b.addEventListener('click', (e) => {
        // A mouse click (detail 1 or more) has to start on a button that is ready,
        // not only end there.
        if (answer && e.detail > 0 && !pressed) return;
        finish(answer);
      });
      buttons.append(b);
      return b;
    };
    const ok = button('OK', 'btn btn--primary', true);
    ok.disabled = true;
    const okTimer = setTimeout(() => (ok.disabled = false), OK_WAITS_MS);
    ok.addEventListener('pointerdown', () => (pressed = !ok.disabled));
    // A key that is held down repeats: only a fresh press is an answer.
    ok.addEventListener('keydown', (e) => e.repeat && e.preventDefault());
    const cancel = button('Cancel', 'btn', false);
    dialog.addEventListener('cancel', () => finish(false)); // Escape
    const timer = setTimeout(() => finish(undefined), timeoutMs);

    dialog.append(words, more, buttons);
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}
