import type { MarkedExtension, Token, Tokens } from 'marked';

/**
 * Which HTML tags in a message's Markdown work as tags. Most are words that
 * were meant to be read (`Promise<void>`, "set the <title>"), and as HTML they
 * would go, sometimes with all that follows them. DOMPurify still has the last
 * word on what is left as a tag.
 */

/** The ones that do something for a reader. The rest are shown as written. */
const USEFUL = new Set([
  'details', 'summary', 'p', 'div', 'blockquote', 'pre', 'code', 'kbd', 'samp', 'var', 'sub', 'sup', 'small', 'mark',
  'b', 'i', 'u', 's', 'em', 'strong', 'del', 'ins', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'picture', 'video',
  'table', 'caption', 'colgroup', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'br', 'hr', 'wbr', 'img', 'source', 'col',
]);
/** Those with nothing to close. */
const VOID = new Set(['br', 'hr', 'wbr', 'img', 'source', 'col']);

const VALUE = String.raw`\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+)`;
const NAME = String.raw`\s+[a-z_:][\w.:-]*`;
/** A whole HTML comment, or a whole tag. */
const TAG = new RegExp(String.raw`<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)(?:${NAME}(?:${VALUE})?)*\s*\/?>`, 'gi');
/** What there is of a tag that is still coming in, up to the end of the text.
 *  Two words with no value are taken for words: `a <b and c`. */
const HALF_TAG = new RegExp(String.raw`^<\/?([a-z][\w:-]*)?((?:${NAME}${VALUE})*(?:${NAME})?\s*(?:=\s*(?:"[^"]*|'[^']*)?|\/)?)$`, 'i');

const escapeTag = (tag: string) => tag.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Whether `text`, from its `<`, may yet be one of the tags above. */
function comingIn(text: string): boolean {
  const half = HALF_TAG.exec(text);
  if (!half) return false;
  const name = (half[1] ?? '').toLowerCase();
  return half[2] ? USEFUL.has(name) : [...USEFUL].some((tag) => tag.startsWith(name));
}

interface Piece {
  text: string;
  /** One of the tags above, though it works only with its other half. */
  useful?: boolean;
  works?: boolean;
}

export interface TagRules {
  /** `none`: every tag is text (a message the user wrote). `file`: the notes
   *  a Markdown file hides in HTML comments stay hidden. */
  tags?: 'none' | 'file';
  /** The text is still coming in: a tag not closed yet shows as nothing, as
   *  it may still be. */
  streaming?: boolean;
}

/** marked's part of it. Its renderer writes what `showTags` made of a token. */
export function tagRules({ tags, streaming = false }: TagRules): MarkedExtension {
  /** Work out the tags in `tokens`, which are what one element holds. A tag
   *  works if it is closed there, so none can close what it is in, or run on
   *  over what follows. */
  function showTags(tokens: Token[]): void {
    const open: { name: string; piece: Piece }[] = [];
    const drawn: { token: Tokens.HTML & { shown?: string }; pieces: Piece[] }[] = [];
    for (const token of tokens) {
      if (token.type === 'html') drawn.push({ token: token as Tokens.HTML, pieces: piecesOf(token.text as string, open) });
      // After a `<code>` or `<pre>` marked leaves text as it is, tag or not.
      else if (token.type === 'text') (token as Tokens.Text).escaped = false;
      if (token.type === 'list') for (const item of (token as Tokens.List).items) showTags(item.tokens);
      else if (token.type === 'table') for (const cell of [...(token as Tokens.Table).header, ...(token as Tokens.Table).rows.flat()]) showTags(cell.tokens);
      else if ('tokens' in token && token.tokens) showTags(token.tokens);
    }
    for (const { token, pieces } of drawn) {
      token.shown = pieces.map((p) => (p.works ? p.text : p.useful && streaming ? '' : escapeTag(p.text))).join('');
    }
  }

  /** `html` cut into its tags and the text between them, which is left as
   *  HTML: it may have entities. `open`: the tags not closed so far. */
  function piecesOf(html: string, open: { name: string; piece: Piece }[]): Piece[] {
    const pieces: Piece[] = [];
    const between = (text: string) => { if (text) pieces.push({ text: text.replace(/</g, '&lt;'), works: true }); };
    let at = 0;
    for (const match of html.matchAll(TAG)) {
      between(html.slice(at, match.index));
      at = match.index + match[0].length;
      const name = match[2]?.toLowerCase();
      if (name === undefined && tags === 'file') continue;
      const piece: Piece = { text: match[0], useful: name !== undefined && tags !== 'none' && USEFUL.has(name) };
      pieces.push(piece);
      if (!piece.useful) continue;
      if (VOID.has(name)) piece.works = !match[1];
      else if (!match[1]) open.push({ name, piece });
      else {
        const opened = open.findLastIndex((tag) => tag.name === name);
        if (opened < 0) continue;
        piece.works = open[opened].piece.works = true;
        open.length = opened;
      }
    }
    const rest = html.slice(at);
    const last = streaming ? rest.lastIndexOf('<') : -1;
    between(last >= 0 && comingIn(rest.slice(last)) ? rest.slice(0, last) : rest);
    return pieces;
  }

  return {
    tokenizer: {
      /** marked takes a line that starts with a tag, and those after it, as
       *  HTML with no Markdown in it (up to the end of the message for some).
       *  Only for a tag that works; the rest are a paragraph. */
      html(src) {
        const [, close, tag] = /^ {0,3}<(\/?)([a-z][\w-]*)/i.exec(src) ?? [];
        if (!tag) return tags === 'file' && /^ {0,3}<!--[\s\S]*?-->/.test(src) ? false : undefined;
        const name = tag.toLowerCase();
        if (tags === 'none' || !USEFUL.has(name)) return undefined;
        return close || VOID.has(name) || new RegExp(`</${name}\\s*>`, 'i').test(src) ? false : undefined;
      },
      tag(src) {
        if (streaming && tags !== 'none' && comingIn(src)) return { type: 'text', raw: src, text: '' } as unknown as Tokens.Tag;
        return false;
      },
    },
    renderer: {
      html: (token: (Tokens.HTML | Tokens.Tag) & { shown?: string }) => token.shown ?? escapeTag(token.text),
    },
    hooks: {
      processAllTokens(tokens) {
        showTags(tokens);
        return tokens;
      },
    },
  };
}
