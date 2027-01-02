/**
 * Links between the help pages, which are written as GitHub reads them
 * (`settings.md#model-api`, `#the-queue`), so they work in both places.
 */
import { topics } from './index.js';

const PAGE_LINK = /\]\(([\w-]+)\.md(?:#([^)\s]*))?\)/g;

/** A page with its links to other pages as in-page ones (`#settings/model-api`),
 *  which its panel opens. */
export function withPageLinks(content: string): string {
  return content.replace(PAGE_LINK, (link, page: string, heading = '') =>
    (topics.some((t) => t.id === page) ? `](#${page}/${heading})` : link));
}

/** The page and heading an in-page link names. No page: the one it is on. */
export function readPageLink(href: string): { page?: string; heading: string } {
  const [, page, heading] = /^#(?:([\w-]+)\/)?(.*)$/.exec(href) ?? [];
  return { page, heading: decodeURIComponent(heading ?? '') };
}

/** What GitHub calls each of a page's headings in a link, in their order: a
 *  name there already gets a number. */
export function headingSlugs(headings: readonly string[]): string[] {
  const taken = new Map<string, number>();
  return headings.map((text) => {
    const slug = text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-');
    let name = slug;
    while (taken.has(name)) {
      const next = (taken.get(slug) ?? 0) + 1;
      taken.set(slug, next);
      name = `${slug}-${next}`;
    }
    taken.set(name, 0);
    return name;
  });
}
