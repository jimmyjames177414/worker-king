/**
 * The question before a tool runs (N1). A dialog of our own instead of
 * `window.confirm`, which nothing but a click can close: this one goes away when
 * the time is up, so nobody is left clicking OK on a question that is long over.
 *
 * Resolves true only for a click on OK, false for Cancel or Escape, and undefined
 * when nobody answered in time. Cancel has the focus, so a key pressed while the
 * question pops up can never approve it.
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
    const buttons = document.createElement('div');
    buttons.className = 'ask__buttons';

    const finish = (answer: boolean | undefined) => {
      clearTimeout(timer);
      dialog.remove();
      resolve(answer);
    };
    const button = (label: string, className: string, answer: boolean) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = className;
      b.textContent = label;
      b.addEventListener('click', () => finish(answer));
      buttons.append(b);
      return b;
    };
    button('OK', 'btn btn--primary', true);
    const cancel = button('Cancel', 'btn', false);
    dialog.addEventListener('cancel', () => finish(false)); // Escape
    const timer = setTimeout(() => finish(undefined), timeoutMs);

    dialog.append(words, buttons);
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}
