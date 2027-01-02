import DOMPurify, { type Config } from 'dompurify';
import { webAddress } from './link-address.js';
import { refuseDepths } from '../../shared/markdown-limits.js';

/** Goes on each element MarkdownBlock's renderers write, next to the classes
 *  and marks the app finds it by. Text can hold HTML of its own, which would
 *  otherwise pass for it, or for any other part of the window: a dialog, a
 *  request that waits. Random per launch, so text can't guess it. */
const OWN = crypto.randomUUID();
export const OWN_MARK = `data-own="${OWN}"`;

/** The same for an element made in code. */
export const markOwn = (el: Element) => el.setAttribute('data-own', OWN);

/** What the app finds its own elements by. */
const OF_OWN = /^(?:class$|data-|aria-)/;

/** A sanitizer that leaves those to what has the mark, which goes itself, and
 *  has each link say where it goes: its own words, a title too, may say
 *  another address. Apart from the app's own, whose hooks it would share. */
function createPurifier(): typeof DOMPurify {
  const purifier = DOMPurify(window);
  let own = false;
  purifier.addHook('beforeSanitizeAttributes', (el) => { own = el.getAttribute?.('data-own') === OWN; });
  purifier.addHook('uponSanitizeAttribute', (_el, attr) => {
    if (OF_OWN.test(attr.attrName) && (!own || attr.attrName === 'data-own')) attr.keepAttr = false;
  });
  purifier.addHook('afterSanitizeAttributes', (el) => {
    if (el.tagName !== 'A') {
      if (el.hasAttribute?.('title') && el.closest('a')) el.removeAttribute('title');
      return;
    }
    const href = el.getAttribute('data-local-href') ?? el.getAttribute('href') ?? '';
    const address = webAddress(href) ?? href;
    if (address && !address.startsWith('#') && el.textContent?.trim() !== address) el.setAttribute('title', address);
    else el.removeAttribute('title');
  });
  return purifier;
}

/** Made on first use. */
let purifier: typeof DOMPurify | undefined;

/** Rendered Markdown without what `config` leaves out, or what only the
 *  renderers may write. Throws on one nested too deep to draw. */
export function sanitizeRendered(html: string, config: Config): string {
  refuseDepths(html);
  purifier ??= createPurifier();
  return purifier.sanitize(html, config);
}
