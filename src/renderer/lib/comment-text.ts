import { Marked } from 'marked';
import DOMPurify from 'dompurify';

/**
 * What a PR comment shows, for the PR tab, which draws it, and for the agent,
 * which gets its words. Anyone can comment on a public PR, so the two must
 * not differ: what you can't see in the tab isn't sent.
 */

/** Nothing here loads by itself or holds text that isn't drawn. Classes are
 *  only the renderer's own (below), and there is no colour, size or `hidden`:
 *  what a comment says can't be hidden by how it looks. */
const SHOWN_ONLY = {
  FORBID_TAGS: [
    'form', 'style', 'dialog', 'map', 'area',
    'img', 'image', 'picture', 'source', 'video', 'audio', 'track', 'svg', 'math', 'input',
    'template', 'canvas', 'progress', 'meter', 'datalist', 'select', 'option', 'optgroup', 'textarea', 'rp',
  ],
  ALLOWED_ATTR: ['href', 'class', 'title', 'start', 'colspan', 'rowspan', 'align', 'open'],
};
/** Those MarkdownBlock's renderers write. */
const OWN_CLASS = /^(?:code-block-wrapper|hljs|table-wrapper|(?:code|table)-copy-btn|language-\S+)$/;
/** Unicode's tag characters: text that no font draws. */
const UNDRAWN = /[\u{E0000}-\u{E0FFF}]/gu;

/** Made on first use, apart from the app's own, whose hooks it would share. */
let purifier: typeof DOMPurify | undefined;

function shownOnly(): typeof DOMPurify {
  if (!purifier) {
    purifier = DOMPurify(window);
    purifier.addHook('uponSanitizeAttribute', (el, attr) => {
      if (attr.attrName !== 'class') return;
      if (!OWN_CLASS.test(attr.attrValue) || (attr.attrValue.endsWith('-copy-btn') && el.tagName !== 'BUTTON')) attr.keepAttr = false;
    });
  }
  return purifier;
}

/** A comment's HTML with only what can be seen in it. */
export function sanitizeComment(html: string): string {
  return shownOnly().sanitize(html.replace(UNDRAWN, ''), SHOWN_ONLY);
}

const markdown = new Marked({ gfm: true, breaks: true });

/** Written round an element's words, so what they mean isn't lost. */
const MARKS: Record<string, string> = { CODE: '`', STRONG: '**', B: '**', EM: '*', I: '*', DEL: '~~', S: '~~' };
const BLOCKS = new Set(['P', 'DIV', 'UL', 'OL', 'LI', 'PRE', 'BLOCKQUOTE', 'TABLE', 'TR', 'DETAILS', 'SUMMARY', 'HR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

function wordsOf(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof Element) || node.tagName === 'BUTTON') return '';
  if (node.tagName === 'BR') return '\n';
  if (node.tagName === 'PRE') return `\n\`\`\`\n${(node.textContent ?? '').replace(/\n$/, '')}\n\`\`\`\n`;
  const words = [...node.childNodes].map(wordsOf).join('');
  if (!words.trim()) return words;
  if (node.tagName === 'A') {
    const href = node.getAttribute('href');
    return href && href !== words && href !== `mailto:${words}` ? `[${words}](${href})` : words;
  }
  if (node.tagName === 'TR') return `\n${[...node.children].map((cell) => wordsOf(cell).trim()).join(' | ')}\n`;
  if (node.tagName === 'LI') return `\n- ${words.trim()}\n`;
  if (BLOCKS.has(node.tagName)) return `\n${words}\n`;
  const mark = MARKS[node.tagName] ?? '';
  return `${mark}${words}${mark}`;
}

/** The words a comment shows, from its Markdown as the PR tab draws it
 *  (commentMarkdown). '' when it shows nothing. */
export function commentText(body: string): string {
  const html = markdown.parse(commentMarkdown(body)) as string;
  const shown = shownOnly().sanitize(html.replace(UNDRAWN, ''), { ...SHOWN_ONLY, RETURN_DOM_FRAGMENT: true });
  return [...(shown?.childNodes ?? [])].map(wordsOf).join('').replace(/\n\s*\n/g, '\n').trim();
}

/** Again until none is left: taking one out can join up another. */
function withoutHtmlComments(text: string): string {
  let before: string;
  do {
    before = text;
    text = text.replace(/<!--[\s\S]*?-->/g, '');
  } while (text !== before);
  return text;
}

/**
 * A comment's Markdown as the PR tab shows it: its pictures become links
 * rather than load from wherever they point, and the notes bots hide in HTML
 * comments go. MarkdownBlock sanitizes what comes of it (sanitizeComment).
 */
export function commentMarkdown(body: string): string {
  return withoutHtmlComments(body)
    .replace(/!\[([^\]]*)\]\((\S+?)(?:\s+["'][^)]*)?\)/g, (_all, alt: string, url: string) => `[${alt || 'image'}](${url})`)
    .replace(/<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi, (_all, url: string) => `<a href="${url}">image</a>`)
    .trim();
}
