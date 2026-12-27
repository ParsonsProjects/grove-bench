/** What fits across a project's tile: 10px monospace in its 52px. */
export const TILE_LINE = 8;

/** Where a name may break: after - _ . or a space, and before a capital
 *  that starts a word (groveBench). */
const BREAK = /(?<=[-_. ])|(?<=[a-z0-9])(?=[A-Z])/;

/**
 * A project's name on its tile, on one line or two. Whole when it fits,
 * broken between words where it can be. One too long for that keeps its end
 * as well as its start: projects that belong together often differ only in
 * the last word (customer-portal-web, customer-portal-api).
 */
export function tileName(name: string): string[] {
  if (name.length <= TILE_LINE) return [name];
  const words = name.split(BREAK);
  let tail = '';
  while (words.length > 1 && (words[words.length - 1] + tail).length <= TILE_LINE) tail = words.pop() + tail;
  const head = words.join('');
  if (tail && head.length <= TILE_LINE) return [head, tail];
  if (name.length <= TILE_LINE * 2) return [name.slice(0, TILE_LINE), name.slice(TILE_LINE)];
  return [`${name.slice(0, TILE_LINE - 1)}…`, tail || name.slice(-TILE_LINE)];
}
