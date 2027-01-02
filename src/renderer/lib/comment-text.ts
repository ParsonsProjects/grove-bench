import { Marked, type Token, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import hljs from './hljs.js';
import { lexBounded, markdownLimits, refuseDepths } from './markdown-limits.js';
import { fenceFor } from '../../shared/code-fence.js';
import { withoutHidden } from '../../shared/drawn-text.js';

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
const OWN_CLASS = /^(?:code-block-wrapper|hljs|table-wrapper|table-scroll|(?:code|table)-copy-btn|language-\S+)$/;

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

/** The HTML without its comments, and with what isn't text in words: a picture or video becomes a
 *  link, so reading a comment loads nothing, and a task its `[x]` or `[ ]`. */
function inWords(html: string): string {
  refuseDepths(html);
  // In a document of its own, where nothing loads or runs.
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  // The purifier would, but with one it drops all of a paragraph that has a `<` as text.
  const notes = document.createNodeIterator(body, NodeFilter.SHOW_COMMENT);
  for (let note = notes.nextNode(); note; note = notes.nextNode()) (note as Comment).remove();
  for (const el of body.querySelectorAll('img, video')) {
    const local = el.getAttribute('data-local-src');
    const src = el.getAttribute('src') ?? local;
    if (!src) continue;
    const name = el.getAttribute('alt')?.trim() || (el.tagName === 'IMG' ? 'image' : 'video');
    // One in a link already: its name is what the link says.
    if (el.closest('a')) { el.replaceWith(name); continue; }
    const link = document.createElement('a');
    link.textContent = name;
    link.setAttribute('href', local ? '#' : src);
    if (local) link.setAttribute('data-local-href', local);
    el.replaceWith(link);
  }
  for (const box of body.querySelectorAll('input[type="checkbox"]')) box.replaceWith(box.hasAttribute('checked') ? '[x]' : '[ ]');
  // Here, as they may have been written as entities.
  return withoutHidden(body.innerHTML);
}

/** The rendered Markdown of a comment, with only what can be seen in it. The
 *  notes bots hide in HTML comments go here, as HTML: in code they are text,
 *  as GitHub shows them. */
export function sanitizeComment(html: string): string {
  return shownOnly().sanitize(inWords(html), SHOWN_ONLY);
}

const markdown = new Marked({ gfm: true, breaks: true }, markdownLimits());

/** Written round an element's words, so what they mean isn't lost. */
const MARKS: Record<string, string> = { STRONG: '**', B: '**', EM: '*', I: '*', DEL: '~~', S: '~~' };
const BLOCKS = 'p, div, ul, ol, li, pre, blockquote, table, thead, tbody, tfoot, tr, details, summary, hr, h1, h2, h3, h4, h5, h6, dl, dt, dd, section, article, center';

const isElement = (node: Node): node is Element => node.nodeType === Node.ELEMENT_NODE;
/** Every line after `first` in, for what is under a list's mark. */
const under = (first: string, text: string) => first + text.replace(/\n(?=.)/g, `\n${' '.repeat(first.length)}`);
const oneLine = (text: string) => text.replace(/\s*\n\s*/g, ' ');

/** What is a block, or has one in it, in the comment being read. */
let blocksIn = new Set<Element>();

/** The words of what is in an element, each block on lines of its own. */
function wordsIn(parent: Node): string {
  const blocks: string[] = [];
  let line = '';
  const endLine = () => {
    const words = line.replace(/\s*\n\s*/g, '\n').trim();
    if (words) blocks.push(words);
    line = '';
  };
  for (const node of parent.childNodes) {
    if (isElement(node) && blocksIn.has(node)) {
      endLine();
      const words = blockWords(node);
      if (words) blocks.push(words);
    } else {
      line += inlineWords(node);
    }
  }
  endLine();
  return blocks.join('\n');
}

function blockWords(el: Element): string {
  switch (el.tagName) {
    case 'PRE': {
      const code = (el.textContent ?? '').replace(/\n$/, '');
      // `suggestion` says that the code goes in place of the lines the comment
      // is on. Nothing draws a word that is no language, so it isn't sent.
      const named = /language-(\S+)/.exec(el.querySelector('code')?.className ?? '')?.[1] ?? '';
      const language = named === 'suggestion' || hljs.getLanguage(named) ? named : '';
      const fence = fenceFor(code);
      return `${fence}${language}\n${code ? `${code}\n` : ''}${fence}`;
    }
    case 'BLOCKQUOTE': {
      const words = wordsIn(el);
      return words && words.replace(/^(?=.)/gm, '> ').replace(/^$/gm, '>');
    }
    case 'UL': case 'OL': {
      let number = Number(el.getAttribute('start') ?? 1);
      const items = [...el.childNodes].filter((item) => isElement(item) || item.textContent?.trim());
      return items.flatMap((item) => {
        const mark = el.tagName === 'OL' ? `${number++}. ` : '- ';
        const words = isElement(item) ? wordsIn(item) : oneLine(item.textContent ?? '').trim();
        return words ? [under(mark, words)] : [];
      }).join('\n');
    }
    case 'TR': {
      const cells = [...el.children].map((cell) => oneLine(wordsIn(cell)).replaceAll('|', '\\|'));
      return cells.some(Boolean) ? cells.join(' | ') : '';
    }
    case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': {
      const words = oneLine(wordsIn(el));
      return words && `${'#'.repeat(Number(el.tagName[1]))} ${words}`;
    }
    default: return marked(el, wordsIn(el));
  }
}

function inlineWords(node: Node): string {
  if (!isElement(node)) return node.nodeType === Node.TEXT_NODE ? node.textContent ?? '' : '';
  if (node.tagName === 'BR') return '\n';
  if (node.tagName === 'CODE') {
    const code = node.textContent ?? '';
    if (!code.includes('`')) return code && `\`${code}\``;
    const fence = fenceFor(code);
    return `${fence} ${code} ${fence}`;
  }
  return marked(node, [...node.childNodes].map(inlineWords).join(''));
}

/** An element's words with its mark round them, or its link after them. */
function marked(el: Element, words: string): string {
  if (!words.trim()) return words;
  if (el.tagName === 'A') {
    const href = el.getAttribute('href');
    return href && href !== words && href !== `mailto:${words}` ? `[${words}](${href})` : words;
  }
  const mark = MARKS[el.tagName] ?? '';
  return `${mark}${words}${mark}`;
}

/** The words a comment shows, as Markdown, from what the PR tab draws of it.
 *  '' when it shows nothing. */
export function commentText(body: string): string {
  try {
    const shown = document.createElement('template');
    shown.innerHTML = sanitizeComment(markdown.parse(body) as string);
    blocksIn = new Set();
    for (const block of shown.content.querySelectorAll(BLOCKS)) {
      for (let el: Element | null = block; el && !blocksIn.has(el); el = el.parentElement) blocksIn.add(el);
    }
    return wordsIn(shown.content);
  } catch {
    // The PR tab shows such a one as written too (MarkdownBlock).
    return withoutHidden(body).trim();
  }
}

/** Each token in `tokens`, with those in it after it. */
function* allTokens(tokens: readonly Token[]): Generator<Token> {
  for (const token of tokens) {
    yield token;
    if (token.type === 'list') yield* allTokens((token as Tokens.List).items);
    else if (token.type === 'table') for (const cell of [...(token as Tokens.Table).header, ...(token as Tokens.Table).rows.flat()]) yield* allTokens(cell.tokens);
    else if ('tokens' in token && token.tokens) yield* allTokens(token.tokens);
  }
}

/** A comment's source without the notes hidden in it, to tell whether what it
 *  says was edited, however it is drawn. */
export function commentSource(body: string): string {
  const source = body.replace(/\r\n?/g, '\n');
  let kept = '';
  // Past what was read, so a note isn't taken out of code that has the same.
  let at = 0;
  try {
    for (const token of allTokens(lexBounded(source, markdown.defaults))) {
      if (token.type === 'list' || token.type === 'table' || ('tokens' in token && token.tokens)) continue;
      const start = source.indexOf(token.raw, at);
      if (start < 0) continue;
      const end = start + token.raw.length;
      kept += source.slice(at, start) + (token.type === 'html' ? token.raw.replace(/<!--[\s\S]*?(?:-->|$)/g, '') : token.raw);
      at = end;
    }
  } catch { /* As it is, from there. */ }
  return (kept + source.slice(at)).trim();
}
