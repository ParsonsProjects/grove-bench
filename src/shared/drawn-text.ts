/** Unicode's tag characters: text that no font draws. */
export const UNDRAWN = /[\u{E0000}-\u{E0FFF}]/gu;

/** A title, name, branch or path that someone else may have written, for a
 *  line of its own in what an agent reads: on one line, so that none of it
 *  reads as the text around it, and with nothing you wouldn't see. */
export function drawnLine(text: string): string {
  return text.replace(UNDRAWN, '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
}
