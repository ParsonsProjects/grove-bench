/**
 * Sites that ask for a name and password the browser's own way (HTTP Basic
 * and the like) in your Preview page. Chromium asks here; the Preview tab
 * shows the question (PreviewPanel), one at a time, and the answer goes back.
 * Only the page's own site may ask: a picture or script from another one
 * could pass its question off as the page's. What you type goes straight to
 * Chromium, which remembers it until Grove Bench closes; it is never stored or logged.
 */
import type { PreviewLogin } from '../shared/types.js';
import { isLocalHostname } from '../shared/preview-url.js';

type Callback = (username?: string, password?: string) => void;

interface Ask extends PreviewLogin {
  /** Site and realm: requests for the same one share an answer. */
  key: string;
  callbacks: Callback[];
}

const MAX_REALM = 100;

function hostnameOf(url: string): string {
  try { return new URL(url).hostname; } catch { return ''; }
}

export class PreviewLogins {
  private asks: Ask[] = [];
  /** Cancelled on this page: a page that keeps asking (polling) isn't let. */
  private refused = new Set<string>();
  private lastId = 0;
  /** The address the page is going to, which may ask before it shows. */
  private goingTo = '';

  constructor(private readonly show: (login: PreviewLogin | null) => void) {}

  /** A request needs signing in. False when it goes without: not the page's
   *  own site, or you cancelled it. */
  ask(pageUrl: string, url: string, realm: string, firstTry: boolean, callback: Callback): boolean {
    const u = new URL(url);
    if (u.hostname !== hostnameOf(pageUrl) && u.hostname !== hostnameOf(this.goingTo)) return false;
    const key = `${u.origin} ${realm}`;
    if (this.refused.has(key)) return false;
    const same = this.asks.find((a) => a.key === key);
    if (same) {
      same.callbacks.push(callback);
      return true;
    }
    this.asks.push({
      id: ++this.lastId, site: u.host, realm: realm.slice(0, MAX_REALM), failed: !firstTry,
      encrypted: u.protocol === 'https:' || isLocalHostname(u.hostname), key, callbacks: [callback],
    });
    if (this.asks.length === 1) this.showFirst();
    return true;
  }

  /** What you answered, or null for Cancel. An answer to a question that has gone is dropped. */
  answer(id: number, signIn: { username: string; password: string } | null): void {
    const ask = this.asks[0];
    if (ask?.id !== id) return;
    this.asks.shift();
    if (signIn) for (const callback of ask.callbacks) callback(signIn.username, signIn.password);
    else this.cancel(ask);
    this.showFirst();
  }

  /** The page goes to another address: what the old one asked is off. */
  leaveFor(url: string): void {
    this.goingTo = url;
    this.refused.clear();
    this.drop();
  }

  /** The site it was going to sent it on. */
  sentOnTo(url: string): void {
    this.goingTo = url;
  }

  /** The page was stopped, closed or ended: cancel what waits. */
  drop(): void {
    if (this.asks.length === 0) return;
    for (const ask of this.asks.splice(0)) this.cancel(ask, false);
    this.showFirst();
  }

  private cancel(ask: Ask, refuse = true): void {
    if (refuse) this.refused.add(ask.key);
    for (const callback of ask.callbacks) callback();
  }

  private showFirst(): void {
    const ask = this.asks[0];
    this.show(ask ? { id: ask.id, site: ask.site, realm: ask.realm, encrypted: ask.encrypted, failed: ask.failed } : null);
  }
}
