/**
 * What is typed in a search box, as a regular expression that finds it
 * however it is written: accents and the kind of quote mark don't count, so
 * "cafe" finds "café" and "it's" finds "it’s". The search (event-search.ts),
 * its highlighting and the jump to a match (text-anchor.ts) all use it, so
 * they agree on what matches.
 */

/** Accents written as characters of their own, after their letter. */
const MARKS = '[\\u0300-\\u036f]*';
const ONLY_MARKS = /^[\u0300-\u036f]+$/;
const QUOTES = ["'\u2018\u2019\u02bc", '"\u201c\u201d\u201e'];

/** Each Latin and Greek letter, and е, with the accented ones made from it.
 *  In other scripts a mark makes another letter (и and й). */
let accented: Map<string, string> | null = null;

function accentedLetters(): Map<string, string> {
  if (accented) return accented;
  accented = new Map();
  for (const [from, to] of [[0xc0, 0x24f], [0x370, 0x3ff], [0x450, 0x451], [0x1e00, 0x1fff]]) {
    for (let code = from; code <= to; code++) {
      const letter = String.fromCharCode(code);
      const [base, ...marks] = letter.normalize('NFD');
      if (letter !== letter.toLowerCase() || !ONLY_MARKS.test(marks.join(''))) continue;
      accented.set(base, (accented.get(base) ?? base) + letter);
    }
  }
  return accented;
}

/** The source of a case-insensitive RegExp for `text`, its spaces as they
 *  are. `composed`: what it is matched against is in Unicode's composed form
 *  (NFC), which makes it faster. */
export function searchPattern(text: string, { composed = false } = {}): string {
  let source = '';
  let afterLetter = false;
  for (const char of text.normalize('NFC')) {
    // An accent with no composed letter: it doesn't count either.
    if (afterLetter && ONLY_MARKS.test(char)) continue;
    const parts = char.normalize('NFD');
    const letters = accentedLetters().get(parts[0].toLowerCase());
    afterLetter = letters !== undefined;
    const quotes = QUOTES.find((q) => q.includes(char));
    if (letters) source += `[${letters}]${composed ? '' : MARKS}`;
    else if (quotes) source += `[${quotes}]`;
    else if (!composed && parts !== char) source += `(?:${char}|${parts})`;
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return source;
}
