/** A link's web address as it is shown to you: lookalike letters in a host
 *  name show as xn--. Null for one that isn't on the web. */
export function webAddress(href: string): string | null {
  const url = URL.parse(href);
  return url?.protocol === 'http:' || url?.protocol === 'https:' ? url.href : null;
}
