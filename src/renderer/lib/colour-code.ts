import DOMPurify from 'dompurify';
import hljs from './hljs.js';

/** Stands for what is left out of a word. One character, so highlight.js
 *  can't draw it in two parts. */
const LEFT_OUT = '\uE000';
/** What goes on past 100 characters, of one word or of the same character. */
const LONG_WORD = new RegExp(String.raw`(?<word>[\p{L}\p{N}_$.-]{100})[\p{L}\p{N}_$.-]+|(?<same>(\S)\3{99})\3+|${LEFT_OUT}`, 'gu');

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** `code` coloured for `language`, which highlight.js must know, as safe HTML.
 *  Only the start of a long word is given to highlight.js: many of its rules
 *  read on to the end of a word from each character of it, so one of 32,000
 *  froze the window for seconds, and one twice as long for four times that. */
export function colourCode(code: string, language: string): string {
  const leftOut: string[] = [];
  const short = code.replace(LONG_WORD, (all, word: string | undefined, same: string | undefined) => {
    const start = word ?? same ?? '';
    leftOut.push(all.slice(start.length));
    return start + LEFT_OUT;
  });
  let html = hljs.highlight(short, { language }).value;
  if (leftOut.length > 0) {
    let i = 0;
    html = html.replaceAll(LEFT_OUT, () => escapeHtml(leftOut[i++]));
  }
  return DOMPurify.sanitize(html);
}
