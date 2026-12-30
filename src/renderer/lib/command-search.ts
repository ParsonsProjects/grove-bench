import Fuse from 'fuse.js';
import type { Command } from './commands.js';

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Shorter than this, a word is only looked for at the start of words, and
 *  spelling is not guessed at: it would match half the list. */
const MIN_MIDDLE = 2;
const MIN_FUZZY = 4;

/** How well what was typed matches a word: 3 starts it, 2 is inside it, 1 is
 *  it misspelled (first letter right), 0 not at all. */
function closeness(typed: string, word: string): number {
  if (word.startsWith(typed)) return 3;
  if (typed.length >= MIN_MIDDLE && word.includes(typed)) return 2;
  if (typed.length >= MIN_FUZZY && word[0] === typed[0]
    && Fuse.match(typed, word, { ignoreLocation: true, threshold: 0.3 }).isMatch) return 1;
  return 0;
}

/** One typed word's best match in a command. How well it matches counts most,
 *  then where: the label, the keywords, then the group and the project. */
function points(typed: string, fields: readonly (readonly string[])[]): number {
  let best = 0;
  fields.forEach((field, place) => {
    for (const word of field) {
      const close = closeness(typed, word);
      if (close === 0) continue;
      // The whole of a label's word: "pr" is PR before it is Preview.
      const whole = place === 0 && word === typed ? 1 : 0;
      best = Math.max(best, close * 10 - place + whole);
    }
  });
  return best;
}

/** Less than anything else counts, so it only settles ties. */
const RECENT_NUDGE = 0.5;

/** Whether Enter may run a command just because it is at the top of the list.
 *  A careful one only once something was typed, a destructive one only when
 *  that starts words of its label. */
export function mayLead(command: Command, query: string): boolean {
  const typed = words(query);
  if (!command.destructive) return !command.careful || typed.length > 0;
  const label = words(command.label);
  return typed.length > 0 && typed.every((t) => label.some((w) => w.startsWith(t)));
}

/**
 * The commands that match every word of the query, best first, and in the
 * order given where two match as well. A destructive one that may not lead
 * comes after all the others.
 */
export function searchCommands(commands: readonly Command[], query: string, recent: readonly string[] = []): Command[] {
  const typed = [...new Set(words(query))];
  return commands
    .flatMap((command) => {
      const fields = [words(command.label), words(command.keywords ?? ''), words(`${command.group} ${command.project ?? ''}`)];
      const each = typed.map((t) => points(t, fields));
      if (each.includes(0)) return [];
      const score = each.reduce((sum, p) => sum + p, recent.includes(command.id) ? RECENT_NUDGE : 0);
      return [{ command, score, leads: mayLead(command, query) }];
    })
    .sort((a, b) => Number(b.leads) - Number(a.leads) || b.score - a.score)
    .map((r) => r.command);
}
