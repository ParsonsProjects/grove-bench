/**
 * Text as a permission prompt shows it: characters that show as nothing, or
 * that change the order text shows in (U+202E makes `gpj.exe` read as
 * `exe.jpg`), as codes. So what is approved reads as what runs.
 */

// First what stays as it is: tabs, line ends, and the joiners and variation
// selectors that make up an emoji.
const HIDDEN = /([\t\n]|\r(?=\n|$)|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{fe0f}])\u{200d}(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic})\u{fe0f}|(?<=[0-9#*])\u{fe0f}(?=\u{20e3}))|[\p{Default_Ignorable_Code_Point}\p{Cc}\u{2028}\u{2029}]/gu;

/** `text` with its hidden characters as codes, such as `<U+202E>`. */
export function visibleText(text: string): string {
  return text.replace(HIDDEN, (char, kept?: string) =>
    kept !== undefined ? char : `<U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`);
}
