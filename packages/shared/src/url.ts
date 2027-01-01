/** http or https, a name or a number, maybe a port, maybe a path. */
const WEB_ADDRESS = /^https?:\/\/(\[[\da-f:.]+\]|[^\s/?#:@[\]]+)(:\d{1,5})?([/?#]\S*)?$/i;

/**
 * The address of a web server as somebody types it, made complete: `http://` in
 * front when it is missing, no slash at the end. Undefined when it is no address.
 */
export function completeHttpUrl(typed: string): string | undefined {
  const text = typed.trim();
  const full = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `http://${text}`;
  if (!WEB_ADDRESS.test(full)) return undefined;
  return full.replace(/\/+$/, '');
}
