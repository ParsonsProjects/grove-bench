<script lang="ts" module>
  import { Marked, Renderer, type Tokens } from 'marked';
  import hljs from '../lib/hljs.js';
  import { sanitizeComment } from '$lib/comment-text.js';
  import { OWN_MARK, sanitizeRendered } from '$lib/own-html.js';
  import { linkQuestion, saysAnotherAddress, webAddress } from '$lib/link-address.js';
  import { keepFocus } from '$lib/return-focus.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import { openLink } from '$lib/preview-links.js';
  import { splitStreamingMarkdown } from '$lib/markdown-stream.js';
  import { tagRules, type TagRules } from '$lib/markdown-tags.js';
  import { markdownLimits } from '$lib/markdown-limits.js';
  import { writeRichText, encodeCopyText } from '$lib/clipboard.js';
  import { COPY_MARK, isRenderedCopyButton, renderedCode, renderedTable } from '$lib/copy-mark.js';
  import { HIGHLIGHT_MARK, highlightWhenVisible } from '$lib/code-highlight.js';
  import { localFilePath, localFileTarget, openWorktreeFile, pathFrom } from '$lib/worktree-files.js';
  import { worktreeFileUrl, worktreeImageType } from '../../shared/attachments.js';
  import { withoutHidden } from '../../shared/drawn-text.js';

  const COPY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"></rect><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"></path></svg>`;

  function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /** Code renderer. With `highlight`, a block in a language highlight.js
   *  knows is marked to be coloured once it is on screen (lib/code-highlight);
   *  without it (while streaming, where the whole block is re-rendered on
   *  every flush) it stays plain. Either way it renders as escaped text. */
  function codeRenderer(highlight: boolean) {
    return {
      code({ text, lang }: { text: string; lang?: string }) {
        // Copies the block's own code text (see the click handler).
        const copyBtn = `<button ${OWN_MARK} class="code-copy-btn" data-copy="${COPY_MARK}" title="Copy"></button>`;

        if (highlight && lang && hljs.getLanguage(lang)) {
          return `<div ${OWN_MARK} class="code-block-wrapper"><pre ${OWN_MARK} class="hljs"><code ${OWN_MARK} class="language-${lang}" data-hl="${HIGHLIGHT_MARK}">${escapeHtml(text)}</code></pre>${copyBtn}</div>`;
        }
        // GitHub's change to put in place of the lines a comment is on (labelled in the styles).
        const suggestion = lang === 'suggestion' ? ` ${OWN_MARK} class="language-suggestion"` : '';
        return `<div ${OWN_MARK} class="code-block-wrapper"><pre ${OWN_MARK} class="hljs"><code${suggestion}>${escapeHtml(text)}</code></pre>${copyBtn}</div>`;
      },
    };
  }

  /** Table renderer: marked's default table plus a copy button that holds the
   *  Markdown source. A click copies the rendered table as HTML and
   *  tab-separated text; Shift+click copies the Markdown. */
  const tableRenderer = {
    table(this: Renderer, token: Tokens.Table) {
      const encoded = encodeCopyText(token.raw.trim());
      const copyBtn = `<button ${OWN_MARK} class="table-copy-btn" data-copy="${COPY_MARK}" data-code="${encoded}" aria-label="Copy table" title="Copy table (Shift+click for Markdown)"></button>`;
      return `<div ${OWN_MARK} class="table-wrapper"><div ${OWN_MARK} class="table-scroll">${Renderer.prototype.table.call(this, token)}</div>${copyBtn}</div>`;
    },
  };

  /** List renderer: marks a list whose numbers reach three digits, which need
   *  more room (see the `ol` styles). */
  const listRenderer = {
    list(this: Renderer, token: Tokens.List) {
      const html = Renderer.prototype.list.call(this, token) as string;
      const last = token.ordered ? Number(token.start || 1) + token.items.length - 1 : 0;
      return last >= 100 ? html.replace(/^<ol/, `<ol ${OWN_MARK} data-long`) : html;
    },
  };

  function escapeAttr(text: string): string {
    return escapeHtml(text).replace(/"/g, '&quot;');
  }

  /** Image renderer: an image the agent saved in its worktree (`![shot](shots/home.png)`)
   *  is written with its path in `data-local-src` and no `src`, so nothing
   *  loads it against the app's own address. The component points it at the
   *  thread's worktree once it's on screen. Web images render as usual. */
  const imageRenderer = {
    image(this: Renderer, token: Tokens.Image) {
      const local = localFilePath(token.href);
      if (local === null || !worktreeImageType(local)) return false;
      const alt = token.tokens ? this.parser.parseInline(token.tokens, this.parser.textRenderer) : token.text;
      const title = token.title ? ` title="${escapeAttr(token.title)}"` : '';
      return `<img ${OWN_MARK} data-local-src="${escapeAttr(local)}" alt="${escapeAttr(alt)}"${title}>`;
    },
  };

  /** Link renderer: a link to a local file keeps the path as written in
   *  `data-local-href`. DOMPurify would drop an absolute one (`C:\\...`,
   *  `file:///...`) from `href`, which only holds `#`. */
  const linkRenderer = {
    link(this: Renderer, token: Tokens.Link) {
      const local = localFilePath(token.href);
      if (local === null) return false;
      return `<a ${OWN_MARK} href="#" data-local-href="${escapeAttr(token.href)}">${this.parser.parseInline(token.tokens)}</a>`;
    },
  };

  /** A marked instance with the renderers above. `rules` says which HTML tags
   *  in the text work; without them all go to the sanitizer. */
  function markdownWith(highlight: boolean, rules?: TagRules): Marked {
    const instance = new Marked({ gfm: true, breaks: true });
    instance.use({ renderer: { ...codeRenderer(highlight), ...tableRenderer, ...listRenderer, ...imageRenderer, ...linkRenderer } });
    if (rules) instance.use(tagRules(rules));
    instance.use(markdownLimits());
    return instance;
  }

  // One-time setup
  const markedInstance = markdownWith(true, {});
  const markedStreaming = markdownWith(false, { streaming: true });
  const markedPlainTags = markdownWith(true, { tags: 'none' });
  const markedFile = markdownWith(true, { tags: 'file' });
  /** A PR comment, whose words the agent gets as well: sanitizeComment says
   *  what they both see of its HTML, as GitHub does. */
  const markedComment = markdownWith(true);

  /** Raw HTML a reply can't use: a form would navigate the app window, and
   *  so would an image map's link, which the click handler doesn't see (it isn't an <a>).
   *  The rest would let it draw outside its own message, over a permission
   *  prompt or in place of its command. Of attributes, only those that say
   *  what it holds and how that is laid out: the others can place it
   *  elsewhere, press one of the app's buttons (a label's `for`), or pass it
   *  off as part of the app (`role`, an id). Classes and the like are the
   *  renderers' own (lib/own-html). */
  const SANITIZE = {
    FORBID_TAGS: ['form', 'style', 'dialog', 'map', 'area'],
    ALLOWED_ATTR: [
      'href', 'title', 'class', 'src', 'srcset', 'sizes', 'media', 'type', 'alt', 'width', 'height', 'loading',
      'controls', 'poster', 'loop', 'muted', 'preload', 'open', 'checked', 'disabled', 'start', 'reversed', 'value',
      'align', 'valign', 'colspan', 'rowspan', 'headers', 'scope', 'span', 'border', 'cellpadding', 'cellspacing',
      'color', 'bgcolor', 'face', 'size', 'cite', 'datetime', 'dir', 'lang',
    ],
  };

  /** Our copy buttons, which get their icon last: the sanitizer leaves nothing
   *  an SVG is drawn with. */
  const COPY_BUTTON = new RegExp(`(<button [^>]*data-copy="${COPY_MARK}"[^>]*>)(?=</button>)`, 'g');

  export function renderMarkdown(content: string, opts: { highlight?: boolean; media?: boolean; tags?: TagRules['tags'] } = {}): string {
    const sanitize = opts.media === false ? sanitizeComment : (html: string) => sanitizeRendered(html, SANITIZE);
    const instance = opts.media === false ? markedComment
      : opts.highlight === false ? markedStreaming
        : opts.tags === 'none' ? markedPlainTags : opts.tags === 'file' ? markedFile : markedInstance;
    try {
      return sanitize(instance.parse(content) as string).replace(COPY_BUTTON, `$1${COPY_SVG}`);
    } catch {
      // As written: one that can't be drawn mustn't take the rest with it.
      return `<p>${escapeHtml(opts.media === false ? withoutHidden(content) : content).replace(/\n/g, '<br>')}</p>`;
    }
  }
</script>

<script lang="ts">
  /** `streaming`: the content is a live preview that re-renders on every
   *  flush, so skip syntax highlighting; the finalized message gets it. It
   *  is also rendered a block at a time: blocks that are done keep their
   *  HTML, and each flush re-parses only the block still growing.
   *  `sessionId`: the thread the text is in. Images and links that name a
   *  file in its worktree show and open it; without one they do nothing.
   *  `baseDir`: the folder relative ones are read from, for a Markdown file
   *  from the worktree (its own folder); the worktree's when empty.
   *  `media` off: pictures and video become links, so showing it loads
   *  nothing (a PR comment, which anyone may write).
   *  `onanchor`: opens a link within the text (`#x`), which does nothing without.
   *  `tags`: which HTML tags in it work (lib/markdown-tags): a few useful ones
   *  unless set, `none` for the user's own words, `file` for a Markdown file. */
  let { content, streaming = false, sessionId, baseDir = '', media = true, onanchor, tags }: { content: string; streaming?: boolean; sessionId?: string; baseDir?: string; media?: boolean; onanchor?: (href: string) => void; tags?: TagRules['tags'] } = $props();

  let html = $derived(streaming ? '' : renderMarkdown(content, { media, tags }));
  let streamParts = $derived(streaming ? splitStreamingMarkdown(content) : null);
  let container: HTMLDivElement;

  const checkSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
  const copySvg = COPY_SVG;

  /** Say next to a link that the file it names isn't in the worktree (gone,
   *  or outside it), or take that back when a later click finds it. */
  function showLinkMissing(anchor: HTMLAnchorElement, missing: boolean) {
    // CSS draws the note (a[data-missing]::after), so a copy leaves it out.
    anchor.toggleAttribute('data-missing', missing);
  }

  /** `markdown`: a table copies its Markdown source instead (Shift+click). */
  async function copy(btn: HTMLElement, markdown: boolean) {
    try {
      if (btn.classList.contains('table-copy-btn')) {
        const table = renderedTable(btn);
        if (!table) return;
        if (markdown) await navigator.clipboard.writeText(table.markdown);
        else await writeRichText(table.tsv, table.html);
      } else {
        const code = renderedCode(btn);
        if (code === null) return;
        await navigator.clipboard.writeText(code);
      }
      btn.innerHTML = checkSvg;
      btn.classList.add('copied');
      setTimeout(() => {
        btn.innerHTML = copySvg;
        btn.classList.remove('copied');
      }, 1500);
    } catch { /* ignore */ }
  }

  /** A link whose words say another address, waiting for you to see where it
   *  goes. As the terminal asks. */
  let asked = $state.raw<{ address: string; anchor: HTMLAnchorElement; ctrlKey: boolean; metaKey: boolean } | null>(null);

  /** Ask about a link, if its words say another address. */
  function ask(anchor: HTMLAnchorElement, { ctrlKey, metaKey }: { ctrlKey: boolean; metaKey: boolean }): boolean {
    const address = webAddress(anchor.getAttribute('href') ?? '');
    if (!address || !saysAnotherAddress(anchor.textContent ?? '', address)) return false;
    asked = { address, anchor, ctrlKey, metaKey };
    return true;
  }

  function answer(open: boolean) {
    const link = asked;
    asked = null;
    if (!link) return;
    if (open) openLink(link.address, link);
    void keepFocus(() => link.anchor);
  }

  // One listener for the whole block, so content that re-renders (or grows
  // while streaming) needs nothing re-attached.
  $effect(() => {
    if (!container) return;
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      // Only buttons this renderer made: chat content can hold its own.
      const btn = target.closest('button.code-copy-btn, button.table-copy-btn');
      if (isRenderedCopyButton(btn)) {
        void copy(btn, e.shiftKey);
        return;
      }
      // Links: localhost opens in the Preview tab, the rest in the system
      // browser. A file in the thread's worktree opens as main decides
      // (main/worktree-files.ts): a web page in the Preview tab, a Markdown
      // or other text file in the Focus panel, a PDF, video or spreadsheet in
      // its default app; a click never runs a script. Every other link (`?x`, `#x`
      // but for `onanchor`, mailto:) does nothing: followed, it would navigate or reload the app
      // window.
      const anchor = target.closest('a');
      if (!anchor) return;
      e.preventDefault();
      const href = anchor.getAttribute('href');
      if (href && /^https?:\/\//i.test(href)) {
        if (!ask(anchor, e)) openLink(href, e);
        return;
      }
      if (onanchor && href?.startsWith('#') && anchor.dataset.localHref === undefined) {
        onanchor(href);
        return;
      }
      const local = localFileTarget(anchor.dataset.localHref ?? href);
      if (local !== null && sessionId) {
        const sid = sessionId;
        openWorktreeFile(sid, pathFrom(baseDir, local.path), local.hash, local.lines)
          .then((found) => showLinkMissing(anchor, !found))
          .catch((err) => console.warn(`Could not open ${local.path}:`, err));
      }
    };
    // An image from the worktree that won't load (gone, or outside it) says so.
    // Load errors don't bubble, so this listens as they go down.
    const onError = (e: Event) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || img.dataset.localSrc === undefined) return;
      const note = document.createElement('span');
      note.className = 'local-image-missing';
      note.textContent = `Image not found: ${img.dataset.localSrc}`;
      img.replaceWith(note);
    };
    // The middle button opens a link in the system browser (main/window-guard.ts), as Ctrl+click does.
    const onAuxClick = (e: MouseEvent) => {
      const anchor = e.button === 1 ? (e.target as HTMLElement).closest('a') : null;
      if (anchor && ask(anchor, { ctrlKey: true, metaKey: false })) e.preventDefault();
    };
    container.addEventListener('click', onClick);
    container.addEventListener('auxclick', onAuxClick);
    container.addEventListener('error', onError, true);
    return () => {
      container.removeEventListener('click', onClick);
      container.removeEventListener('auxclick', onAuxClick);
      container.removeEventListener('error', onError, true);
    };
  });

  // Point images the agent saved in its worktree at it (imageRenderer), each
  // time the HTML is drawn again. Without a thread they stay unloaded.
  $effect(() => {
    void html;
    void streamParts;
    const sid = sessionId;
    const dir = baseDir;
    if (!container || !sid) return;
    for (const img of container.querySelectorAll<HTMLImageElement>('img[data-local-src]:not([src])')) {
      img.src = worktreeFileUrl(sid, pathFrom(dir, img.dataset.localSrc ?? ''));
    }
  });

  // Colour the code blocks once they are on screen (lib/code-highlight), not
  // while the reply renders. Runs again for each new render of a finished
  // reply; a streaming one stays plain.
  $effect(() => {
    void html;
    if (!container || streaming) return;
    return highlightWhenVisible(container);
  });
</script>

<div class="markdown-content" bind:this={container}>
  {#if streamParts}
    <!-- A block's string never changes once cut, so its HTML is made once. -->
    {#each streamParts.settled as block, i (i)}
      <!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes with DOMPurify -->
      {@html renderMarkdown(block, { highlight: false })}
    {/each}
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes with DOMPurify -->
    {@html renderMarkdown(streamParts.tail, { highlight: false })}
  {:else}
    <!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes with DOMPurify -->
    {@html html}
  {/if}
</div>
{#if asked}
  <!-- In view wherever the link is in a long message. -->
  <Confirm
    class="sticky bottom-0 z-10 border border-border bg-background px-3 py-2 wrap-anywhere"
    message={linkQuestion(asked.address)}
    confirm="Open"
    variant="subtle-primary"
    onkeydown={(e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); answer(false); } }}
    oncancel={() => answer(false)}
    onconfirm={() => answer(true)}
  />
{/if}

<style>
  .markdown-content {
    line-height: 1.6;
    word-wrap: break-word;
    /* Nothing in a reply shows outside its own box, whatever classes (the
       app's `fixed`) or SVG its HTML uses. */
    contain: paint;
  }
  .markdown-content :global(p) {
    margin: 0.4em 0;
  }
  .markdown-content :global(h1),
  .markdown-content :global(h2),
  .markdown-content :global(h3) {
    margin: 0.8em 0 0.4em;
    font-weight: 600;
  }
  .markdown-content :global(h1) { font-size: 1.3em; }
  .markdown-content :global(h2) { font-size: 1.15em; }
  .markdown-content :global(h3) { font-size: 1.05em; }
  .markdown-content :global(ul),
  .markdown-content :global(ol) {
    margin: 0.4em 0;
    padding-left: 1.5em;
  }
  /* A list's numbers are drawn in its padding, and "contain" above cuts off
     what doesn't fit there. */
  .markdown-content :global(ol) { padding-left: 2.5em; }
  .markdown-content :global(ol[data-long]) { padding-left: 4em; }
  /* Tailwind's base styles turn list markers off; lists here need them. */
  .markdown-content :global(ul) { list-style: disc; }
  .markdown-content :global(ul ul) { list-style: circle; }
  .markdown-content :global(ul ul ul) { list-style: square; }
  .markdown-content :global(ol) { list-style: decimal; }
  /* A bulleted task list item's checkbox is its marker (a numbered one keeps
     its number). marked puts it first in the item, or first in the item's
     paragraph when the list is loose. */
  .markdown-content :global(ul > li:has(> input[type='checkbox']:first-child)),
  .markdown-content :global(ul > li:has(> p:first-child > input[type='checkbox']:first-child)) {
    list-style: none;
  }
  .markdown-content :global(li) {
    margin: 0.2em 0;
  }
  .markdown-content :global(code) {
    background: var(--code-inline);
    padding: 0.15em 0.4em;
    font-size: 0.9em;
    font-family: 'JetBrains Mono', 'Cascadia Code', 'Fira Code', 'Consolas', monospace;
  }
  .markdown-content :global(pre) {
    background: var(--code-block);
    border: 1px solid var(--code-border);
    padding: 0.8em;
    margin: 0.5em 0;
    overflow-x: auto;
  }
  .markdown-content :global(pre code) {
    background: none;
    padding: 0;
    font-size: 0.85em;
  }
  .markdown-content :global(pre:has(> code.language-suggestion))::before {
    content: 'Suggested change';
    display: block;
    margin-bottom: 0.4em;
    font-size: 0.85em;
    color: var(--muted-foreground);
  }
  .markdown-content :global(pre:has(> code.language-suggestion:empty))::before {
    content: 'Suggested change: delete this';
    margin-bottom: 0;
  }
  .markdown-content :global(img) {
    max-width: 100%;
    max-height: 32rem;
  }
  .markdown-content :global(.local-image-missing) {
    font-size: 0.85em;
    color: var(--muted-foreground);
  }
  /* inline-block keeps the link's underline off it. */
  .markdown-content :global(a[data-missing])::after {
    content: "(not found in this thread's worktree)";
    display: inline-block;
    margin-left: 0.3em;
    font-size: 0.85em;
    color: var(--muted-foreground);
  }
  .markdown-content :global(blockquote) {
    border-left: 3px solid var(--quote-border);
    margin: 0.5em 0;
    padding: 0.2em 0.8em;
    color: var(--quote-foreground);
  }
  .markdown-content :global(table) {
    border-collapse: collapse;
    margin: 0.5em 0;
    width: 100%;
  }
  .markdown-content :global(th),
  .markdown-content :global(td) {
    border: 1px solid var(--code-border);
    padding: 0.4em 0.8em;
    text-align: left;
  }
  /* marked writes `:---:` and `---:` columns as an align attribute, which the
     rule above would override. */
  .markdown-content :global(th[align='center']),
  .markdown-content :global(td[align='center']) {
    text-align: center;
  }
  .markdown-content :global(th[align='right']),
  .markdown-content :global(td[align='right']) {
    text-align: right;
  }
  .markdown-content :global(th) {
    background: var(--code-block);
    font-weight: 600;
  }
  .markdown-content :global(a) {
    color: var(--link);
    text-decoration: underline;
  }
  .markdown-content :global(hr) {
    border: none;
    border-top: 1px solid var(--code-border);
    margin: 0.8em 0;
  }
  .markdown-content :global(.code-block-wrapper) {
    position: relative;
  }
  .markdown-content :global(.table-wrapper) {
    position: relative;
    margin: 0.5em 0;
    padding-top: 1.6em;
  }
  /* One wider than the message scrolls sideways, under its copy button. The
     keyboard can too: Chromium makes a box that scrolls a Tab stop. */
  .markdown-content :global(.table-scroll) {
    overflow-x: auto;
  }
  .markdown-content :global(.table-scroll > table) {
    margin: 0;
  }
  .markdown-content :global(.code-copy-btn),
  .markdown-content :global(.table-copy-btn) {
    position: absolute;
    top: 0.4em;
    right: 0.4em;
    padding: 0.2em;
    color: var(--copy-button);
    background: transparent;
    border: none;
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.15s, color 0.15s;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  /* Sits in a strip above the table so it never covers header text. */
  .markdown-content :global(.table-copy-btn) {
    top: 0;
    right: 0;
  }
  .markdown-content :global(.code-block-wrapper:hover .code-copy-btn),
  .markdown-content :global(.table-wrapper:hover .table-copy-btn),
  .markdown-content :global(.code-copy-btn:focus-visible),
  .markdown-content :global(.table-copy-btn:focus-visible) {
    opacity: 1;
  }
  .markdown-content :global(.code-copy-btn:hover),
  .markdown-content :global(.table-copy-btn:hover) {
    color: var(--copy-button-hover);
  }
  .markdown-content :global(.code-copy-btn.copied),
  .markdown-content :global(.table-copy-btn.copied) {
    color: var(--ok);
    opacity: 1;
  }
</style>
