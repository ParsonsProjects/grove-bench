/**
 * Text as a permission prompt shows it: characters that show as nothing, or
 * that change the order text shows in (U+202E makes `gpj.exe` read as
 * `exe.jpg`), as codes. So what is approved reads as what runs.
 */

// First what stays as it is: tabs, line ends, and the joiners and variation
// selectors that make up an emoji. The flags of England, Scotland and Wales
// are a black flag and hidden letters: only those three, whole, as hidden
// letters can spell anything.
const HIDDEN = /([\t\n]|\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}|\r(?=\n|$)|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{fe0f}])\u{200d}(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic})\u{fe0f}|(?<=[0-9#*])\u{fe0f}(?=\u{20e3}))|[\p{Default_Ignorable_Code_Point}\p{Cc}\u{2028}\u{2029}]/gu;

const codeOf = (char: string) => `<U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`;

/** `text` with its hidden characters as codes, such as `<U+202E>`. */
export function visibleText(text: string): string {
  return text.replace(HIDDEN, (char, kept?: string) => (kept !== undefined ? char : codeOf(char)));
}

// Hidden characters some languages are written with, where they have a use:
// joiners inside a word, direction marks beside right-to-left text, and which
// form of a character to draw.
const JOINING = String.raw`[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}]`;
const RTL = String.raw`[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]`;
/** What can come between a direction mark and the text it is for. */
const NEUTRAL = String.raw`[\p{P}\p{S}\p{N} ]{0,8}`;
const MARK = String.raw`[\u{200e}\u{200f}\u{61c}]`;
const IN_USE = new RegExp([
  String.raw`(?<=${JOINING})[\u{200c}\u{200d}](?=${JOINING})`,
  // Malayalam and others end a word with one, after its last sign.
  String.raw`(?<=${JOINING})(?<=\p{M})\u{200d}`,
  String.raw`(?<=${RTL}${NEUTRAL})${MARK}`,
  String.raw`${MARK}(?=${NEUTRAL}${RTL})`,
  String.raw`(?<=\p{Script=Han})[\u{fe00}-\u{fe0f}\u{e0100}-\u{e01ef}]`,
  String.raw`(?<=\p{Script=Mongolian})[\u{180b}-\u{180f}]`,
  String.raw`(?<=\p{Extended_Pictographic})\u{fe0e}`,
].join('|'), 'uy');

/** `visibleText` for reading code, in a diff: leaves the characters a
 *  language is written with, where they can't mislead. An approval shows
 *  those too, as there a command has to read as it runs. */
export function visibleCode(text: string): string {
  return text.replace(HIDDEN, (char, kept: string | undefined, at: number) => {
    IN_USE.lastIndex = at;
    return kept !== undefined || IN_USE.test(text) ? char : codeOf(char);
  });
}
