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

/** An address with what makes it one, anywhere in the words. */
const WEB = /(?:https?:\/\/|\bwww\.)[^\s/?#\\]+/gi;
/** A host by itself or with a path. */
const BARE_HOST = /^((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})(?::\d+)?(?:[^\p{L}\p{N}.:-]\S*)?$/u;
/** How those end that aren't read as a file's name (`README.md`, `next.js`). */
const HOST_END = /\.(?:com|org|net|edu|gov|mil|int|info|biz|dev|app|cloud|io|ai|co|me|ly|tv|gg|fm|to|us|uk|eu|de|fr|nl|be|ch|es|it|se|ca|au|jp|cn|in|br|ru)$/i;

function hostOf(address: string): string | undefined {
  const url = URL.parse(/^https?:/i.test(address) ? address : `https://${address}`);
  const host = url?.hostname.replace(/^www\./, '').replace(/\.$/, '');
  return host && (isLocalHostname(host) ? 'localhost' : host);
}

/** Whether `words` read as a web address on another host than `href`'s. */
export function saysAnotherAddress(words: string, href: string): boolean {
  const text = withoutHidden(words).normalize('NFKC').trim();
  const bare = BARE_HOST.exec(text)?.[1];
  const named = [...text.match(WEB) ?? [], ...(bare && HOST_END.test(bare) ? [bare] : [])];
  const host = hostOf(href);
  return named.map((address) => hostOf(address.replace(/[\p{P}\p{S}]+$/u, ''))).some((said) => said !== undefined && said !== host);
}
