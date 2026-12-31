import type { LineRange } from '../lib/worktree-files.js';
import { nextOpening } from './dock.svelte.js';

/** State for the Focus panel (one instance, docked in a thread by SideDock). */
class MarkdownPreviewStore {
  open = $state(false);
  title = $state('');
  content = $state('');
  /** The thread the text came from, so images in its worktree show. */
  sessionId = $state<string | undefined>(undefined);
  /** The thread the panel docks in: where it was opened from. The same as
   *  `sessionId`, except for text that isn't read from the worktree (an
   *  attached file), which still opens beside the thread it was clicked in. */
  threadId = $state<string | undefined>(undefined);
  /** The folder its relative links and images are read from: a worktree
   *  file's own (the worktree itself when empty). */
  baseDir = $state('');
  /** `content` is a Markdown file's, not a message's: the notes it hides in
   *  HTML comments stay hidden. */
  isFile = $state(false);
  /** Set when `content` is a text file to show as numbered lines rather
   *  than Markdown: its path, and the lines a link pointed at in it. */
  code = $state<{ path: string; lines: LineRange | null } | null>(null);
  /** When it was last opened (dock.svelte: nextOpening). */
  opening = $state(0);

  /** `baseDir` is given for a file, '' too. */
  show(content: string, title = 'Preview', sessionId?: string, baseDir?: string, threadId = sessionId): void {
    this.content = content;
    this.title = title;
    this.sessionId = sessionId;
    this.threadId = threadId;
    this.baseDir = baseDir ?? '';
    this.isFile = baseDir !== undefined;
    this.code = null;
    this.open = true;
    this.opening = nextOpening();
  }

  /** Show a text file read-only, scrolled to `lines` when given. */
  showCode(content: string, path: string, sessionId?: string, lines?: LineRange, threadId = sessionId): void {
    this.content = content;
    this.title = path;
    this.sessionId = sessionId;
    this.threadId = threadId;
    this.baseDir = '';
    this.code = { path, lines: lines ?? null };
    this.open = true;
    this.opening = nextOpening();
  }

  close(): void {
    this.open = false;
  }
}

export const markdownPreviewStore = new MarkdownPreviewStore();
