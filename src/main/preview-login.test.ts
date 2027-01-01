import { describe, it, expect, vi } from 'vitest';
import { PreviewLogins } from './preview-login.js';
import type { PreviewLogin } from '../shared/types.js';

const PAGE = 'http://app.test/page';

function setUp() {
  let shown: PreviewLogin | null = null;
  const logins = new PreviewLogins((login) => { shown = login; });
  const ask = (url = PAGE, { realm = 'Team', firstTry = true, page = PAGE } = {}) => {
    const callback = vi.fn();
    return { asked: logins.ask(page, url, realm, firstTry, callback), callback };
  };
  return { logins, ask, shown: () => shown };
}

describe('PreviewLogins', () => {
  it('gives one answer to every request for the same site and name, and asks the others after it', () => {
    const { logins, ask, shown } = setUp();
    const [a, b, other] = [ask(), ask('http://app.test/style.css'), ask(PAGE, { realm: 'Admin' })];
    expect(shown()).toMatchObject({ realm: 'Team' });
    logins.answer(shown()!.id, { username: 'ann', password: 'pw' });
    for (const { callback } of [a, b]) expect(callback).toHaveBeenCalledExactlyOnceWith('ann', 'pw');
    expect(other.callback).not.toHaveBeenCalled();
    expect(shown()).toMatchObject({ realm: 'Admin' });
  });

  it('shows nothing of the answer in what it asks, and says when it was wrong', () => {
    const { logins, ask, shown } = setUp();
    ask();
    logins.answer(shown()!.id, { username: 'ann', password: 'pw' });
    ask(PAGE, { firstTry: false });
    expect(shown()).toEqual({ id: 2, site: 'app.test', realm: 'Team', encrypted: false, failed: true });
  });

  it('drops an answer to a question that has gone', () => {
    const { logins, ask, shown } = setUp();
    ask();
    const old = shown()!.id;
    logins.leaveFor(PAGE);
    const { callback } = ask('http://app.test/b', { realm: 'Admin' });
    logins.answer(old, { username: 'ann', password: 'pw' });
    expect(callback).not.toHaveBeenCalled();
    expect(shown()).toMatchObject({ realm: 'Admin' });
  });

  it('does not ask again after Cancel until the page goes elsewhere', () => {
    const { logins, ask, shown } = setUp();
    const { callback } = ask();
    logins.answer(shown()!.id, null);
    expect(callback).toHaveBeenCalledExactlyOnceWith();
    expect(ask().asked).toBe(false);
    expect(shown()).toBeNull();
    logins.leaveFor(PAGE);
    expect(ask().asked).toBe(true);
  });

  it("asks only for the page's own site, or the one it is going to or was sent on to", () => {
    const { logins, ask } = setUp();
    expect(ask('http://other.test/a.png').asked).toBe(false);
    expect(ask('http://app.test:8080/api').asked).toBe(true);
    logins.leaveFor('http://other.test/');
    expect(ask('http://other.test/', { page: '' }).asked).toBe(true);
    logins.sentOnTo('https://sso.test/');
    expect(ask('https://sso.test/').asked).toBe(true);
  });

  it('counts https and this computer as safe to send a password to', () => {
    for (const [url, encrypted] of [['https://app.test/', true], ['http://localhost:3000/', true], ['http://192.168.1.5/', false]] as const) {
      const { ask, shown } = setUp();
      ask(url, { page: url });
      expect(shown()).toMatchObject({ encrypted });
    }
  });

  it("cuts a site's long words short", () => {
    const { ask, shown } = setUp();
    ask(PAGE, { realm: 'x'.repeat(5000) });
    expect(shown()!.realm).toHaveLength(100);
  });
});
