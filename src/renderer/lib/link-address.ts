import { isLocalHostname } from '../../shared/preview-url.js';
import { withoutHidden } from '../../shared/drawn-text.js';

/** A link's web address as it is shown to you: lookalike letters in a host
 *  name show as xn--. Null for one that isn't on the web. */
export function webAddress(href: string): string | null {
  const url = URL.parse(href);
  return url?.protocol === 'http:' || url?.protocol === 'https:' ? url.href : null;
}

/** The question before a link opens whose words don't say where it goes. */
export const linkQuestion = (address: string) => `This link goes to ${address}`;

/** A link that waits for its answer, with how it was clicked. */
export interface AskedLink { address: string; anchor: HTMLAnchorElement; ctrlKey: boolean; metaKey: boolean }

/** An address with what makes it one, anywhere in the words, and what goes on
 *  from it: one in its path or query isn't where it goes. */
const WEB = /((?:https?:\/\/|\bwww\.)[^\s/?#\\]+)\S*/gi;
/** A host by itself or with a path. */
const BARE_HOST = /^((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})(?::\d+)?(?:[^\p{L}\p{N}.:-]\S*)?$/u;
/** How those end that aren't read as a file's name (`README.md`, `next.js`,
 *  `MANIFEST.in`). */
const HOST_END = /\.(?:com|org|net|edu|gov|mil|int|info|biz|dev|app|cloud|io|ai|co|me|ly|tv|gg|fm|to|us|uk|eu|de|fr|nl|be|ch|es|it|se|ca|au|jp|cn|(?:co|gov|org|net|ac)\.in|br|ru)$/i;
/** As often the name of what runs on it: `ASP.NET`, `socket.io`. */
const NAME = /^[^.]+\.(?:net|io)$/i;
/** From the first letter or number to the last, without the marks round them. */
const UNMARKED = /[\p{L}\p{N}](?:.*[\p{L}\p{N}])?/su;

function hostOf(address: string): string | undefined {
  const url = URL.parse(/^https?:/i.test(address) ? address : `https://${address}`);
  const host = url?.hostname.replace(/^www\./, '').replace(/\.$/, '');
  return host && (isLocalHostname(host) ? 'localhost' : host);
}

/** Whether `words` read as a web address on another host than `href`'s. */
export function saysAnotherAddress(words: string, href: string): boolean {
  const text = UNMARKED.exec(withoutHidden(words).normalize('NFKC'))?.[0] ?? '';
  const host = hostOf(href);
  const [first] = text.split(/\s/, 1);
  // A Go package by the path it is imported from, on the page about it.
  if (host === 'pkg.go.dev' && URL.parse(href)?.pathname.split('@')[0] === `/${text}`) return false;
  const bare = BARE_HOST.exec(text)?.[1];
  const addresses = [...text.matchAll(WEB)];
  if (bare) {
    // Where it goes, whatever its end.
    const same = hostOf(bare) === host;
    const isName = NAME.test(bare) && !/^[:/?#]/.test(text.slice(bare.length));
    if (!same && HOST_END.test(bare) && !isName) return true;
    // One that goes on from it is in its path or query.
    if (same && addresses[0]?.index < first.length) addresses.shift();
  }
  return addresses
    .map(([, address]) => hostOf(UNMARKED.exec(address)?.[0] ?? ''))
    .some((said) => said !== undefined && said !== host);
}
