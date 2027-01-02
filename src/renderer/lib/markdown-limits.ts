/**
 * Limits on the work marked does for a text, as anyone may have written it: a
 * PR comment, a web page an agent quotes, a file. Some of its rules look
 * through all that is left from each mark that isn't closed, and it reads a
 * quote or list again for each one around it, so a few kilobytes could take
 * it seconds, or more calls than the stack holds. What is past a limit shows
 * as written. Counted, not timed, so a text always shows the same.
 */
import { Lexer, Tokenizer, type MarkedExtension, type MarkedOptions, type Token, type Tokens, type TokensList } from 'marked';

/** Quotes and lists in each other, or emphasis and links: more than anyone
 *  can follow. */
const MAX_DEPTH = 20;
/** How often the text may be read, for all that is in something else. */
const MAX_READS = 20;
/** How far emphasis may run. Code and links have no limit of their own: an
 *  image may hold its data. */
const MAX_EMPHASIS = 4000;
/** The longest web address made a link, of those written without brackets:
 *  marked goes over it again for each mark it ends in. */
const MAX_ADDRESS = 4000;
/** Characters looked through in all for the end of what has none, and the same
 *  for each character of a longer text. Ordinary text has few such marks, each
 *  in a short paragraph. */
const MAX_SEARCHED = 3_000_000;
const MAX_SEARCHES = 30;
/** Lines like the one under a table's headings, in one stretch of text with no
 *  blank line. marked reads on from each one that starts no table. */
const MAX_TABLE_LINES = 200;
/** Longer than any e-mail address, which marked looks for from each letter
 *  and mark of a word, and than any gap: it looks past each space for the end
 *  of the line. */
const MAX_WORD = 300;

const BLANK_LINE = /\n[ \t]*(?:\n|$)/g;
const TABLE_LINE = /^[ \t]*[|:-][-|: \t]*$/gm;
const UNDERLINE = /^ {0,3}(?:=+|-+) *$/m;
const LONG_WORD = new RegExp(String.raw`^[\w.!#$%&'*+/=?\x60{|}~-]{${MAX_WORD}}`);
const PART_OF_WORD = /^[^][^\\<![`*~_\s]*?(?=[\\<![`*~_\s]|https?:\/\/|ftp:\/\/|www\.|$)/i;
const ADDRESS = new RegExp(`^[^\\s<]{0,${MAX_ADDRESS + 1}}`);
const WEB_ADDRESS = /^(?:https?:\/\/|ftp:\/\/|www\.)/i;
const LONG_GAP = new RegExp(String.raw`\s{${MAX_WORD},}`, 'g');
const ENDS_IN_LETTER = /[\p{L}\p{N}]$/u;

/** marked's rules for the words of a link. They try each pair of marks two
 *  ways, for each pair, so a line of them took it forever. */
const LABEL = String.raw`((?:\[(?:\\[\s\S]|[^\[\]\\])*\]|\\[\s\S]|\x60+[^\x60]*?\x60+(?!\x60)|[^\[\]\\\x60])*?)`.replaceAll('\\x60', '`');
/** One of marked's rules that start with such words (`link`, `reflink`,
 *  `reflinkSearch`), which finds the same but reads on from each place once. */
class LabelRule {
  lastIndex = 0;
  private start: RegExp;
  private end: RegExp;
  private other?: RegExp;
  private global: boolean;
  /** Places from which the rest is no link's. */
  private dead = new Set<number>();
  private onRead: (characters: number) => void;

  /** `onRead`: told how many characters were read past what was found. */
  constructor(rule: RegExp, onRead: (characters: number) => void) {
    this.onRead = onRead;
    const [start, rest] = rule.source.split(LABEL);
    const [end, other] = rest.split('|!?\\[');
    this.start = new RegExp(start.replace('^', ''), 'y');
    this.end = new RegExp(end, 'y');
    if (other) this.other = new RegExp(`!?\\[${other}`, 'y');
    this.global = rule.global;
  }

  exec(src: string): RegExpExecArray | null {
    if (!this.global) {
      this.dead.clear();
      return this.at(src, 0);
    }
    // What was found may be written over since, but not what comes after.
    if (this.lastIndex === 0) this.dead.clear();
    for (let open = src.indexOf('[', this.lastIndex); open >= 0; open = src.indexOf('[', open + 1)) {
      const from = open > this.lastIndex && src[open - 1] === '!' ? open - 1 : open;
      const found = this.at(src, from) ?? execAt(this.other, src, from);
      if (found) {
        this.lastIndex = from + found[0].length;
        return found;
      }
    }
    this.lastIndex = 0;
    return null;
  }

  private at(src: string, from: number): RegExpExecArray | null {
    const start = execAt(this.start, src, from)?.[0].length;
    if (!start) return null;
    /** Where to go on if it ends in nothing from here, the last first. */
    const ways = [from + start];
    let read = 0;
    while (ways.length > 0) {
      let at = ways.pop()!;
      while (!this.dead.has(at)) {
        this.dead.add(at);
        if (src[at] === ']') {
          const end = execAt(this.end, src, at);
          if (!end) break;
          const all = src.slice(from, at + end[0].length);
          this.onRead(Math.max(0, read - all.length));
          const groups: string[] = end.slice(1);
          return Object.assign([all, src.slice(from + start, at), ...groups] as [string, ...string[]], { index: from, input: src });
        }
        const part = execAt(LABEL_PART, src, at)?.[0];
        if (!part) break;
        read += part.length;
        at += part.length;
        if (part[0] === '`') {
          // Code up to the next marks, or marks with nothing in them.
          if (part.length > 1) ways.push(at);
          const code = execAt(TO_NEXT_MARKS, src, at)?.[0];
          if (!code) break;
          read += code.length;
          at += code.length;
        }
      }
    }
    return null;
  }
}

/** What a link's words are made of: words in brackets, one character by its
 *  mark, the marks at either end of code, or any others. */
const LABEL_PART = /\[(?:\\[\s\S]|[^[\]\\])*\]|\\[\s\S]|`+|[^[\]\\`]+/y;
const TO_NEXT_MARKS = /[^`]+`+/y;

/** marked's rules for text that the start of some code ends. They tried each
 *  length of its marks, for all of a line of them: three say as much. */
const fenceRules = new Map<RegExp, RegExp>();
function fencesOnce(rule: RegExp): RegExp {
  let once = fenceRules.get(rule);
  if (!once) fenceRules.set(rule, once = new RegExp(rule.source.replaceAll('~{3,})[^\\n]*\\n', '~{3})[^\\n]*\\n'), rule.flags));
  return once;
}

function execAt(rule: RegExp | undefined, src: string, at: number): RegExpExecArray | null {
  if (!rule) return null;
  rule.lastIndex = at;
  return rule.exec(src);
}

const asWritten = (src: string): Tokens.Text => ({ type: 'text', raw: src, text: src, escaped: false });

/** A stretch of text with no blank line in it. */
interface Stretch {
  /** How much text is left after it. */
  after: number;
  tooManyTables: boolean;
  underlined: boolean;
}

class BoundedLexer extends Lexer {
  private depth = 0;
  private toRead = Infinity;
  private toSearch = MAX_SEARCHED;
  private stretch: Stretch | null = null;
  /** What ends a note, looked for in these words and not there. */
  private endless = new Set<string>();
  /** How deep the quote is that marked reads now, whose last block it may read
   *  again with each line after it. */
  private quote = -1;

  constructor(options?: MarkedOptions) {
    super(options);
    // Made by marked for each lexer, from rules all of them share.
    const { rules } = (this as unknown as { tokenizer: Tokenizer }).tokenizer;
    const bounded = (rule: RegExp) => new LabelRule(rule, (characters) => this.wasted(characters)) as unknown as RegExp;
    const { link, reflink, reflinkSearch } = rules.inline;
    rules.block = { ...rules.block, paragraph: fencesOnce(rules.block.paragraph), table: fencesOnce(rules.block.table), blockquote: fencesOnce(rules.block.blockquote) };
    rules.inline = { ...rules.inline, link: bounded(link), reflink: bounded(reflink), reflinkSearch: bounded(reflinkSearch) };
  }

  override lex(src: string) {
    this.toRead = MAX_READS * (src.length + 1000);
    this.toSearch = Math.max(MAX_SEARCHED, MAX_SEARCHES * src.length);
    return super.lex(src);
  }

  override blockTokens(src: string, tokens?: Token[], lastParagraphClipped?: boolean): Token[];
  override blockTokens(src: string, tokens?: TokensList, lastParagraphClipped?: boolean): TokensList;
  override blockTokens(src: string, tokens: Token[] = [], lastParagraphClipped?: boolean): Token[] {
    const stretch = this.stretch;
    this.stretch = null;
    return this.within(src, tokens, () => super.blockTokens(src, tokens, lastParagraphClipped), () => { this.stretch = stretch; });
  }

  override inlineTokens(src: string, tokens: Token[] = []): Token[] {
    // Spaces are drawn as one either way.
    const text = src.replace(LONG_GAP, (gap) => (gap.includes('\n') ? '\n' : ' '));
    const endless = this.endless;
    this.endless = new Set();
    return this.within(text, tokens, () => super.inlineTokens(text, tokens), () => { this.endless = endless; });
  }

  private within(src: string, tokens: Token[], read: () => Token[], done?: () => void): Token[] {
    this.toRead -= src.length + 1;
    if (this.depth >= MAX_DEPTH || this.toRead < 0) {
      if (src) tokens.push(asWritten(src));
      done?.();
      return tokens;
    }
    this.depth++;
    try {
      return read();
    } finally {
      this.depth--;
      done?.();
    }
  }

  /** What `find` finds at the start of `src`, unless too much was looked
   *  through already for what wasn't there. */
  search<T>(src: string, find: () => T | undefined): T | undefined {
    if (this.searchedTooMuch) return undefined;
    const found = find();
    if (!found) this.wasted(src.length);
    return found;
  }

  /** Characters looked through that were not part of what was found. */
  wasted(characters: number): void {
    this.toSearch -= characters;
  }

  get searchedTooMuch(): boolean {
    return this.toSearch < 0;
  }

  /** Whether `end` comes anywhere in `src`, the words left of a paragraph. */
  hasEnd(src: string, end: string): boolean {
    if (this.endless.has(end)) return false;
    if (src.includes(end)) return true;
    this.endless.add(end);
    return false;
  }

  /** Reads a quote, and with it its last block again (readTooOften). */
  readQuote<T>(read: () => T): T {
    const around = this.quote;
    this.quote = this.depth;
    try {
      return read();
    } finally {
      this.quote = around;
    }
  }

  /** `src` is the last block of a quote, once more, and that is too often. */
  readTooOften(src: string): boolean {
    if (this.quote !== this.depth) return false;
    this.toRead -= src.length;
    return this.toRead < 0;
  }

  /** The stretch `src` starts in. */
  stretchAt(src: string): Stretch {
    if (this.stretch && src.length > this.stretch.after) return this.stretch;
    BLANK_LINE.lastIndex = 0;
    const end = BLANK_LINE.exec(src)?.index ?? src.length;
    const text = src.slice(0, end);
    this.stretch = {
      after: src.length - end,
      tooManyTables: (text.match(TABLE_LINE)?.length ?? 0) > MAX_TABLE_LINES,
      underlined: UNDERLINE.test(text),
    };
    return this.stretch;
  }
}

/** What HTML doesn't draw, which runs on to its end: to the last of the text
 *  each time, when it has none. */
const NOTES = [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<!', '>'], ['<?', '?>']];

const own = Tokenizer.prototype;
const lexerOf = (tokenizer: unknown) => (tokenizer as { lexer: BoundedLexer }).lexer;
const at = (text: string) => text.slice(0, MAX_EMPHASIS);

/** `src` as marked's tokens, within the limits. */
export function lexBounded(src: string, options?: MarkedOptions): TokensList {
  return new BoundedLexer(options).lex(src);
}

/** marked's part of it. Use it last: it goes before the other rules. */
export function markdownLimits(): MarkedExtension {
  return {
    hooks: {
      provideLexer: () => (src, options) => lexBounded(src, options as MarkedOptions | undefined),
    },
    tokenizer: {
      blockquote(src) {
        const lexer = lexerOf(this);
        return lexer.readTooOften(src) ? asWritten(src) as never : lexer.readQuote(() => own.blockquote.call(this, src));
      },
      list(src) {
        return lexerOf(this).readTooOften(src) ? asWritten(src) as never : false;
      },
      table(src) {
        const lexer = lexerOf(this);
        const stretch = lexer.stretchAt(src);
        if (!stretch.tooManyTables) return false;
        // One with that many rows of them, or else words.
        const table = own.table.call(this, src);
        if (table) return table;
        const raw = src.slice(0, src.length - stretch.after);
        return { type: 'paragraph', raw, text: raw, tokens: lexer.inline(raw) } as unknown as Tokens.Table;
      },
      lheading(src) {
        const lexer = lexerOf(this);
        return lexer.stretchAt(src).underlined ? lexer.search(src, () => own.lheading.call(this, src)) : undefined;
      },
      tag(src) {
        const ends = src[1] === '!' || src[1] === '?' ? NOTES.find(([start]) => src.startsWith(start))?.[1] : undefined;
        return ends && !lexerOf(this).hasEnd(src, ends) ? undefined : false;
      },
      link(src) {
        return /^!?\[/.test(src) ? lexerOf(this).search(src, () => own.link.call(this, src)) : undefined;
      },
      reflink(src, links) {
        if (!/^!?\[/.test(src)) return undefined;
        // What marked makes of one that no line names.
        if (Object.keys(links).length === 0) return { type: 'text', raw: src[0], text: src[0] };
        return lexerOf(this).search(src, () => own.reflink.call(this, src, links));
      },
      emStrong(src, masked, prevChar = '') {
        if (!/^(?:\*{1,9}[^\s*]|_{1,9}[^\s_])/.test(src) || (ENDS_IN_LETTER.test(prevChar) && /^_+[^\s_\p{P}\p{S}]/u.test(src))) return undefined;
        const near = at(src);
        return lexerOf(this).search(near, () => own.emStrong.call(this, near, at(masked.slice(-src.length)), prevChar));
      },
      codespan(src) {
        return src.startsWith('`') ? lexerOf(this).search(src, () => own.codespan.call(this, src)) : undefined;
      },
      del(src, masked, prevChar = '') {
        if (!/^~~?[^\s~]/.test(src)) return undefined;
        const near = at(src);
        return lexerOf(this).search(near, () => own.del.call(this, near, at(masked.slice(-src.length)), prevChar));
      },
      url(src) {
        if (!WEB_ADDRESS.test(src)) return LONG_WORD.test(src) ? undefined : false;
        const lexer = lexerOf(this);
        const length = ADDRESS.exec(src)![0].length;
        if (length > MAX_ADDRESS || lexer.searchedTooMuch) return undefined;
        const found = own.url.call(this, src);
        lexer.wasted(length - (found?.raw.length ?? 0));
        return found;
      },
      inlineText(src) {
        const word = LONG_WORD.test(src) ? PART_OF_WORD.exec(src.slice(0, MAX_WORD))?.[0] : undefined;
        return word ? { type: 'text', raw: word, text: word, escaped: lexerOf(this).state.inRawBlock } : false;
      },
    },
  };
}

/** Tags open at once in a text's own HTML. */
const MAX_OPEN_TAGS = 300;
/** Opens or closes an element, but not one with nothing in it, or one the
 *  next of its kind closes. */
const NESTING_TAG = /<(\/?)(?!(?:br|hr|img|input|wbr|source|col|p|li|d[dt]|t[rhd]|thead|tbody|tfoot|colgroup|r[tp])\b)([a-z][\w-]*)/gi;

/** Kept open past the end of what they are in: the browser opens each again in
 *  the next block, and in each after it, until it is closed. */
const KEPT_OPEN = new Set(['a', 'b', 'big', 'code', 'em', 'font', 'i', 'nobr', 's', 'small', 'strike', 'strong', 'tt', 'u']);
/** Close nothing round them, and their end closes only what is in them. */
const IN_A_LINE = new Set(['abbr', 'bdi', 'bdo', 'br', 'cite', 'del', 'dfn', 'img', 'input', 'ins', 'kbd', 'mark', 'q', 'samp', 'span', 'sub', 'sup', 'time', 'var', 'wbr']);
/** A tag with no `<` in its values, which ends where it seems to, or
 *  the start of anything else. */
const ANY_TAG = new RegExp(String.raw`<(?:(\/?)([a-z][a-z\d]*)(?:_+[\w:@.-]+(?:_*=_*(?:"[^"<]*"|'[^'<]*'|[^\s"'<>=]+))?)*_*\/?>|([a-z][a-z\d]*)|[/!?])`.replaceAll('_', '[ \\t\\n\\f\\r]'), 'gi');
/** Elements the browser may make of tags it opens again, over this many and
 *  over this many for each tag. */
const MAX_OPENED_AGAIN = 20_000;
const MAX_AGAIN_PER_TAG = 3;

/** Throws when tags left open would be opened again too often: a few hundred
 *  over a few hundred blocks are a hundred thousand elements. One counts as
 *  closed only where that is certain: nothing but text and tags of a line
 *  since, as an end tag in a note, a value or a cell closes nothing. */
function refuseCopies(html: string): void {
  /** Open since the last tag that leaves it uncertain what closes. */
  let line: { name: string; key: string }[] = [];
  /** Those before it, each as often as the browser keeps it. */
  const kept = new Map<string, number>();
  let keptOpen = 0;
  let again = 0;
  let tags = 0;
  const keep = () => {
    for (const { name, key } of line) {
      const times = kept.get(key) ?? 0;
      if (times >= (name === 'a' ? 1 : 3)) continue;
      kept.set(key, times + 1);
      keptOpen++;
    }
    line = [];
  };
  for (const [all, close, tag, cut] of html.matchAll(ANY_TAG)) {
    tags++;
    const name = (tag ?? cut ?? '').toLowerCase();
    if (KEPT_OPEN.has(name) && !close) {
      // The next link or `nobr` closes one that is open.
      if (name === 'a' || name === 'nobr') again += keptOpen + line.length;
      line.push({ name, key: name === 'a' ? name : tag ? all : `${name} ${tags}` });
      if (!tag) keep();
    } else if (close && line.at(-1)?.name === name) {
      line.pop();
      continue;
    } else {
      const at = close ? line.findLastIndex((open) => open.name === name) : -1;
      if (at >= 0) line.splice(at, 1);
      else if (!tag || !IN_A_LINE.has(name)) keep();
      if (close || !IN_A_LINE.has(name)) again += keptOpen + line.length;
    }
    if (keptOpen + line.length > MAX_OPEN_TAGS || again > Math.max(MAX_OPENED_AGAIN, MAX_AGAIN_PER_TAG * tags)) {
      throw new RangeError('Too many tags left open');
    }
  }
}

/** Throws when `html` has too many tags in each other, which take the browser
 *  time by the square of them, or too many left open. */
export function refuseDepths(html: string): void {
  refuseCopies(html);
  const open = new Map<string, number>();
  let depth = 0;
  for (const [, close, tag] of html.matchAll(NESTING_TAG)) {
    const name = tag.toLowerCase();
    const before = open.get(name) ?? 0;
    if (close && before === 0) continue;
    open.set(name, before + (close ? -1 : 1));
    depth += close ? -1 : 1;
    if (depth > MAX_OPEN_TAGS) throw new RangeError('Too many tags in each other');
  }
}
