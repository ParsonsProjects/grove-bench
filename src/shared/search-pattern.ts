/**
 * What is typed in a search box, as a regular expression that finds it
 * however it is written: accents and the kind of quote mark don't count, so
 * "cafe" finds "café" and "it's" finds "it’s". The search (event-search.ts),
 * its highlighting and the jump to a match (text-anchor.ts) all use it, so
 * they agree on what matches. The search has its text in Unicode's composed
 * form (NFC), which still holds accents that compose with no letter (ọ́).
 */

/** Accents written as characters of their own, after their letter. Without
 *  U+0345, an iota under its letter: in any case, that is ι too. */
const MARKS = '[\\u0300-\\u0344\\u0346-\\u036f]*';
const ONLY_MARKS = /^[\u0300-\u036f]+$/;
const IOTA_BELOW = '\u0345';
/** Accents that say how a Cyrillic word is stressed, where they don't make
 *  another letter (к and ќ). */
const STRESS = ['\u0300', '\u0301'];
const CYRILLIC = /\p{Script=Cyrillic}/u;
const LATIN = /^\p{Script=Latin}$/u;
const QUOTES = ["'\u2018\u2019\u02bc", '"\u201c\u201d\u201e'];

/** Each Latin and Greek letter, and е, with the accented ones made from it.
 *  In other scripts a mark makes another letter (и and й). */
let accented: Map<string, string> | null = null;

function accentedLetters(): Map<string, string> {
  if (accented) return accented;
  // Turkish has two: I is ı in lower case, and İ is i. The i flag can't tell
  // that ẞ is ß.
  accented = new Map([['i', 'i\u0131'], ['ß', 'ßẞ']]);
  for (const [from, to] of [[0xc0, 0x24f], [0x370, 0x3ff], [0x450, 0x451], [0x4d6, 0x4d7], [0x1e00, 0x1fff], [0x2126, 0x212b]]) {
    for (let code = from; code <= to; code++) {
      const letter = String.fromCharCode(code);
      const [first, ...marks] = letter.normalize('NFD');
      if (first === letter || (marks.length > 0 && !ONLY_MARKS.test(marks.join('')))) continue;
      const lower = letter.toLowerCase();
      // The i flag finds most capitals, but not İ or ᾈ.
      if (lower !== letter && lower.toUpperCase() === letter) continue;
      const base = first.toLowerCase();
      accented.set(base, (accented.get(base) ?? base) + letter);
    }
  }
  return accented;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The source of a case-insensitive RegExp for `text`, its spaces as they
 *  are. */
export function searchPattern(text: string): string {
  const composed = text.normalize('NFC');
  let source = '';
  /** Whether a mark after the last letter doesn't count, as the pattern has
   *  any there already. */
  let skips = (_mark: string) => false;
  for (const char of composed) {
    if (skips(char)) continue;
    skips = () => false;
    const parts = char.normalize('NFD');
    // ɛ has no accented letters, but can have an accent after it.
    const letters = accentedLetters().get(char === '\u0131' ? 'i' : parts[0].toLowerCase()) ?? (LATIN.test(char) && char.length === 1 ? char : undefined);
    const quotes = QUOTES.find((q) => q.includes(char));
    if (letters) {
      source += `[${letters}]${MARKS}${parts.includes(IOTA_BELOW) ? `${IOTA_BELOW}?` : ''}`;
      skips = (mark) => ONLY_MARKS.test(mark);
    } else if (quotes) {
      source += `[${quotes}]`;
    } else {
      // Past U+FFFF a letter is two characters, which the i flag reads apart.
      const ways = [...new Set([char, parts, ...(char.length > 1 ? [char.toLowerCase(), char.toUpperCase()] : [])])];
      source += ways.length > 1 ? `(?:${ways.join('|')})` : escaped(char);
      const stress = CYRILLIC.test(char) ? STRESS.filter((mark) => (char + mark).normalize('NFC') === char + mark) : [];
      if (stress.length > 0) source += `[${stress.join('')}]*`;
      skips = (mark) => stress.includes(mark);
    }
  }
  // As typed too: what it is matched against may hold characters that
  // composing replaces (豈).
  return composed === text ? source : `(?:${source}|${escaped(text)})`;
}
