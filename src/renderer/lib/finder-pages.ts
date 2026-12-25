/**
 * The pages the finder can go to beside threads: a project's Follow-ups,
 * Memory and Skills, the board, Bookmarks, Help and each part of Settings.
 * So a page you rarely use is a few letters away ("mem api") and needs no
 * button of its own.
 */

export interface FinderPage {
  /** Its name: "Memory", "Settings: Git". */
  label: string;
  /** The project it is about, when there is more than one. */
  project?: string;
  open: () => void;
}

const MAX_PAGES = 6;
/** Shorter than this, a word would match half the pages. */
const MIN_LETTERS = 3;

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Pages the query names. Every word of it must start a word of the page's
 * name or its project's, and one of them, of three letters or more, the
 * page's own name: they go above the threads, so a query about a thread
 * must not bring them up.
 */
export function matchPages(pages: readonly FinderPage[], query: string): FinderPage[] {
  const asked = words(query);
  if (asked.length === 0) return [];
  return pages.filter((p) => {
    const own = words(p.label);
    const all = [...own, ...words(p.project ?? '')];
    return asked.every((q) => all.some((w) => w.startsWith(q)))
      && asked.some((q) => q.length >= MIN_LETTERS && own.some((w) => w.startsWith(q)));
  }).slice(0, MAX_PAGES);
}
