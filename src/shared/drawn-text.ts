/** The tag characters that make the black flag England's, Scotland's or
 *  Wales's: the only ones anything draws. */
const FLAGS = ['gbeng', 'gbsct', 'gbwls']
  .map((code) => `${[...code].map((c) => String.fromCodePoint(0xE0000 + c.charCodeAt(0))).join('')}\u{E007F}`).join('|');

/** Letters that never need a joiner: their scripts don't join, or say so by
 *  themselves. */
const NO_JOINER = '[\\p{DI}\\p{sc=Latin}\\p{sc=Greek}\\p{sc=Cyrillic}\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}]';

/**
 * Characters nothing draws, so text written in them reaches an agent without
 * you seeing it: tags, variation selectors, zero-width characters, marks that
 * set the direction (which can also show text in another order than it is in)
 * and control characters other than tabs and line breaks. The groups are the
 * ones that change what you do see, and stay: each only where it does, and one
 * at a time.
 */
const HIDDEN = new RegExp([
  `(\\u{1F3F4}(?:${FLAGS}))`,
  // An emoji made of several, or drawn in colour or as text. A digit's keycap.
  '((?<=[\\p{ExtPict}\\p{EMod}\\uFE0F])\\u200D(?=\\p{ExtPict})|(?<=\\p{ExtPict})[\\uFE0E\\uFE0F]|(?<=[0-9#*])\\uFE0F(?=\\u20E3))',
  // Persian, Indic and other scripts, whose letters join or not by these.
  `((?<=(?!${NO_JOINER})[\\p{L}\\p{M}])[\\u200C\\u200D](?!\\p{DI}))`,
  // The form of a Mongolian letter.
  '((?<=(?!\\p{DI})\\p{sc=Mongolian})[\\u180B-\\u180D])',
  '\\p{DI}|[\\uFFF9-\\uFFFB]|(?![\\t\\n\\r\\x85])\\p{Cc}',
].join('|'), 'gu');

/** `text` with nothing in it you wouldn't see (HIDDEN). Emoji, joiners and
 *  line breaks stay as they are. */
export function withoutHidden(text: string): string {
  return text.replace(HIDDEN, (_match, ...groups: (string | undefined)[]) => groups.slice(0, 4).find((g) => g !== undefined) ?? '');
}

/** A title, name, branch or path that someone else may have written, for a
 *  line of its own in what an agent reads: on one line, so that none of it
 *  reads as the text around it, and with nothing you wouldn't see. */
export function drawnLine(text: string): string {
  return withoutHidden(text).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
}
