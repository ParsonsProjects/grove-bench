// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { KEPT_SHUT, __test, locateScript, openInTabScript, plainValueFunction, readScript } from './preview-scripts.js';

const { locateInPage, readInPage, plainValueInPage, focusedInPage, openInTab, quietWhileHidden, keepShut } = __test;

/** jsdom has no layout: give every element a box unless it's marked zero-size,
 *  and let tests decide what sits on top at a point. */
let topElement: (() => Element | null) | null = null;

beforeEach(() => {
  document.body.innerHTML = '';
  topElement = null;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const zero = this.hasAttribute('data-zero');
    return { left: 10, top: 20, width: zero ? 0 : 100, height: zero ? 0 : 30, right: 110, bottom: 50, x: 10, y: 20, toJSON() {} };
  });
  Element.prototype.scrollIntoView = vi.fn();
  document.elementFromPoint = vi.fn((_x: number, _y: number) => topElement?.() ?? null);
  // Text straight in an element has a box unless that is marked not drawn.
  Range.prototype.getClientRects = function () {
    const host = (this.startContainer.getRootNode() as Partial<ShadowRoot>).host;
    return (host?.hasAttribute('data-off') ? [] : [{}]) as unknown as DOMRectList;
  };
});

describe('locateInPage', () => {
  it('finds an element by selector and returns its centre', () => {
    document.body.innerHTML = '<button id="save">Save</button>';
    const res = locateInPage({ selector: '#save', purpose: 'click' });
    expect(res).toEqual({ ok: true, x: 60, y: 35, description: '<button> "Save"', matches: 1 });
  });

  it('reports an invalid selector', () => {
    const res = locateInPage({ selector: 'button[', purpose: 'click' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('Invalid CSS selector');
  });

  it('prefers an exact text match and the innermost element', () => {
    document.body.innerHTML = '<div role="button" id="wrap"><button id="inner">Save</button></div><button id="more">Save all</button>';
    const res = locateInPage({ text: 'save', purpose: 'click' });
    expect(res.ok && res.description).toBe('<button> "Save"');
    expect(res.ok && res.matches).toBe(1);
  });

  it('falls back to a partial text match', () => {
    document.body.innerHTML = '<a href="/x">Open settings page</a>';
    const res = locateInPage({ text: 'settings', purpose: 'click' });
    expect(res.ok && res.description).toBe('<a> "Open settings page"');
  });

  it('finds a field by its label, placeholder or aria-label', () => {
    document.body.innerHTML = `
      <label for="e">Email address</label><input id="e" type="email">
      <input placeholder="Search" id="s">
      <textarea aria-label="Notes" id="n"></textarea>`;
    expect(locateInPage({ label: 'email address', purpose: 'type' }).ok).toBe(true);
    expect(document.activeElement?.id).toBe('e');
    expect(locateInPage({ label: 'Search', purpose: 'type' }).ok).toBe(true);
    expect(document.activeElement?.id).toBe('s');
    expect(locateInPage({ label: 'notes', purpose: 'type' }).ok).toBe(true);
    expect(document.activeElement?.id).toBe('n');
  });

  it('selects the current value so typing replaces it, or goes to its end when clear is false', () => {
    document.body.innerHTML = '<input id="q" value="old text">';
    const input = document.getElementById('q') as HTMLInputElement;
    locateInPage({ selector: '#q', purpose: 'type' });
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 8]);
    input.setSelectionRange(0, 0);
    locateInPage({ selector: '#q', purpose: 'type', clear: false });
    expect([input.selectionStart, input.selectionEnd]).toEqual([8, 8]);
  });

  it('skips hidden matches and says when none is visible', () => {
    document.body.innerHTML = '<button style="display:none">Go</button><button data-zero>Go</button>';
    const res = locateInPage({ text: 'go', purpose: 'click' });
    expect(res).toEqual({ ok: false, error: '2 element(s) match text "go", but none is visible.' });
  });

  it('reports when nothing matches', () => {
    const res = locateInPage({ selector: '.missing', purpose: 'click' });
    expect(res).toEqual({ ok: false, error: 'No element matches selector ".missing".' });
  });

  it('refuses to click an element covered by another one', () => {
    document.body.innerHTML = '<button id="b">Buy</button><div id="modal">Cookie banner</div>';
    topElement = () => document.getElementById('modal');
    const res = locateInPage({ selector: '#b', purpose: 'click' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('covered by <div> "Cookie banner"');
  });

  it('allows a click that lands on a child of the element', () => {
    document.body.innerHTML = '<button id="b"><span id="icon">★</span> Star</button>';
    topElement = () => document.getElementById('icon');
    expect(locateInPage({ selector: '#b', purpose: 'click' }).ok).toBe(true);
  });

  it('refuses to type into something that is not a field', () => {
    document.body.innerHTML = '<div id="d">text</div><input id="x" disabled>';
    const notField = locateInPage({ selector: '#d', purpose: 'type' });
    expect(notField.ok || notField.error).toBe('<div> "text" is not a text field.');
    const disabled = locateInPage({ selector: '#x', purpose: 'type' });
    expect(disabled.ok || disabled.error).toContain('is disabled');
  });

  it.each([
    ['<input id="x" readonly>', '<input> is read-only.'],
    ['<fieldset disabled><input id="x"></fieldset>', '<input> is disabled.'],
    ['<input id="x" type="checkbox">', 'takes no text. Click it instead'],
    ['<input id="x" type="file">', "can't choose files"],
    ['<input id="x" type="submit" value="Go">', 'is a button. Click it instead.'],
    ['<input id="x" type="date">', 'doesn\'t take "hello". Give a date like 2024-05-31.'],
    ['<input id="x" type="range">', 'Give a number.'],
    ['<input id="x" type="color">', 'Give a colour like #ff8800.'],
    ['<select id="x"><option disabled>hello</option></select>', 'The option "hello" in <select> is disabled.'],
  ])('says why it can\'t type into %s, before it changes anything', (html, why) => {
    document.body.innerHTML = html;
    for (const purpose of ['look', 'type'] as const) {
      const res = locateInPage({ selector: '#x', purpose, option: 'hello' });
      expect(res.ok || res.error).toContain(why);
    }
    expect(document.activeElement).toBe(document.body);
  });

  it.each([
    ['date', '2024-05-06'], ['time', '10:30'], ['datetime-local', '2024-05-06T10:30'], ['month', '2024-05'], ['week', '2024-W22'], ['color', '#ff8800'], ['range', '80'],
  ])('sets a %s field, as the browser would for a user', (type, value) => {
    document.body.innerHTML = `<input id="x" type="${type}">`;
    const input = document.getElementById('x') as HTMLInputElement;
    // React hides the field's value behind its own property, to notice changes.
    const own = vi.fn();
    Object.defineProperty(input, 'value', { configurable: true, get: () => 'react', set: own });
    const heard: string[] = [];
    for (const name of ['input', 'change']) document.body.addEventListener(name, () => heard.push(name), { once: true });
    expect(locateInPage({ selector: '#x', purpose: 'look', option: value })).toMatchObject({ ok: true, sets: true });
    expect(heard).toEqual([]);
    expect(locateInPage({ selector: '#x', purpose: 'type', option: value })).toMatchObject({ ok: true, sets: true });
    expect(heard).toEqual(['input', 'change']);
    expect(own).not.toHaveBeenCalled();
    delete (input as { value?: string }).value;
    expect(input.value).toBe(value);
  });

  it('only looks the first time: no focus, no choice, and a password\'s length only', () => {
    document.body.innerHTML = '<input id="p" type="password" value="hunter2"><select id="s"><option>a</option><option>b</option></select>';
    const password = locateInPage({ selector: '#p', purpose: 'look', option: 'x' });
    expect(password).toMatchObject({ ok: true, holds: { length: 7 } });
    expect(JSON.stringify(password)).not.toContain('hunter2');
    expect(locateInPage({ selector: '#s', purpose: 'look', option: 'b' })).toMatchObject({ ok: true, sets: true, selected: 'b' });
    expect((document.getElementById('s') as HTMLSelectElement).value).toBe('a');
    expect(document.activeElement).toBe(document.body);
  });

  it('refuses to click what is disabled, but hovers over it', () => {
    document.body.innerHTML = '<button id="a" disabled><span id="s">Save</span></button><fieldset disabled><button id="b">Go</button></fieldset>';
    for (const selector of ['#a', '#b', '#s']) {
      const res = locateInPage({ selector, purpose: 'click' });
      expect(res.ok || res.error).toContain('is disabled, so a click does nothing.');
      expect(locateInPage({ selector, purpose: 'hover' }).ok).toBe(true);
    }
  });

  it('refuses a click that nothing around the element would take, but hovers over it', () => {
    document.body.innerHTML = '<button id="b">Publish</button><button id="off" disabled><i id="icon"></i></button>';
    topElement = () => document.body;
    const res = locateInPage({ selector: '#b', purpose: 'click' });
    expect(res.ok || res.error).toContain("doesn't get the mouse");
    expect(locateInPage({ selector: '#b', purpose: 'hover' }).ok).toBe(true);
  });

  it.each([
    ['an icon in a button', '<button id="around"><svg id="x"></svg></button>', '<button>', true],
    ['a line of an icon', '<button><svg id="around"><path id="x"></path></svg></button>', '<button>', true],
    ['a label in something with a tab stop', '<div id="around" tabindex="0"><label id="x">Save</label></div>', '<div> "Save"', true],
    ['a box in something drawn as clickable', '<div id="around" style="cursor: pointer"><input id="x" type="checkbox"></div>', '<div>', true],
    ['a button in a plain box', '<div id="around" tabindex="-1"><button id="x">Pay</button></div>', '<div> "Pay"', false],
  ])('lets what is around %s take the click, and says what that is', (_name, html, description, control) => {
    document.body.innerHTML = html;
    topElement = () => document.getElementById('around');
    for (const purpose of ['click', 'hover'] as const) {
      expect(locateInPage({ selector: '#x', purpose })).toMatchObject({ ok: true, x: 60, y: 35, gotBy: { description, control } });
    }
  });

  it('takes its label for the element itself, and refuses what lies on top of part of it', () => {
    document.body.innerHTML = '<label id="l"><input id="c" type="checkbox"> On</label><div id="over">Cookies</div>';
    topElement = () => document.getElementById('l');
    const own = locateInPage({ selector: '#c', purpose: 'click' });
    expect(own.ok).toBe(true);
    expect(own).not.toHaveProperty('gotBy');
    topElement = () => document.getElementById('over');
    for (const purpose of ['click', 'hover'] as const) {
      expect(locateInPage({ selector: '#c', purpose })).toMatchObject({ ok: false, error: '<input type="checkbox"> "On" is covered by <div> "Cookies" at that point.' });
    }
  });

  it('clicks a table row on a cell when its middle is the gap between two', () => {
    document.body.innerHTML = '<table id="t"><tbody><tr id="r"><td id="a">a</td><td>b</td></tr></tbody></table>';
    const cell = document.getElementById('a')!;
    cell.getBoundingClientRect = () => ({ left: 10, top: 20, width: 40, height: 30 }) as DOMRect;
    document.elementFromPoint = (x) => document.getElementById(x === 30 ? 'a' : 't');
    const res = locateInPage({ selector: '#r', purpose: 'click' });
    expect(res).toMatchObject({ ok: true, x: 30, y: 35 });
    expect(res).not.toHaveProperty('gotBy');
  });

  it('looks afterwards at the field that was typed in, whatever the target matches by then', () => {
    document.body.innerHTML = '<input class="empty" id="a"><input class="empty" value="other field"><select id="s"><option>A</option><option>B</option></select>';
    expect(locateInPage({ selector: '.empty', purpose: 'typed' }).ok).toBe(false);
    locateInPage({ selector: '.empty', purpose: 'type', option: 'hello' });
    const field = document.getElementById('a') as HTMLInputElement;
    field.value = 'hello';
    field.className = '';
    expect(locateInPage({ selector: '.empty', purpose: 'typed' })).toMatchObject({ ok: true, holds: { value: 'hello', length: 5 } });
    // Nothing of it is left in the page.
    expect(locateInPage({ selector: '.empty', purpose: 'typed' }).ok).toBe(false);

    const select = document.getElementById('s') as HTMLSelectElement;
    select.addEventListener('change', () => { select.value = 'A'; }, { once: true });
    expect(locateInPage({ selector: '#s', purpose: 'type', option: 'B' })).toMatchObject({ ok: true, selected: 'B' });
    expect(locateInPage({ selector: '#s', purpose: 'typed' })).toMatchObject({ ok: true, holds: { value: 'A' } });
  });

  it('clicks a link over two lines on one of them, not on the text in the middle', () => {
    document.body.innerHTML = '<p id="p">Some text <a id="a" href="#">a long link</a> and more</p>';
    const link = document.getElementById('a')!;
    link.getClientRects = () => [
      { left: 200, top: 20, width: 40, height: 20 }, { left: 10, top: 40, width: 60, height: 20 },
    ] as unknown as DOMRectList;
    document.elementFromPoint = (x, y) => (x === 220 && y === 30 ? link : document.getElementById('p'));
    expect(locateInPage({ selector: '#a', purpose: 'click' })).toMatchObject({ ok: true, x: 220, y: 30 });
  });

  it('chooses a <select> option by text or value and fires change', () => {
    document.body.innerHTML = '<label for="c">Country</label><select id="c"><option value="">Pick</option><option value="gb">United Kingdom</option><option value="us">United States</option></select>';
    const select = document.getElementById('c') as HTMLSelectElement;
    const changed = vi.fn();
    select.addEventListener('change', changed);
    const byText = locateInPage({ label: 'country', purpose: 'type', option: 'united kingdom' });
    expect(byText).toMatchObject({ ok: true, selected: 'United Kingdom' });
    expect(select.value).toBe('gb');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(locateInPage({ selector: '#c', purpose: 'type', option: 'us' })).toMatchObject({ ok: true, selected: 'United States' });
    const missing = locateInPage({ selector: '#c', purpose: 'type', option: 'France' });
    expect(missing.ok || missing.error).toBe('<select> "Country" has no option "France". Options: "Pick", "United Kingdom", "United States"');
  });

  it('scrolls instantly, so smooth-scrolling pages report the final position', () => {
    document.body.innerHTML = '<button id="b">Save</button>';
    locateInPage({ selector: '#b', purpose: 'click' });
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'center', behavior: 'instant' });
  });

  it('refuses a point outside the visible area instead of clicking blind', () => {
    document.body.innerHTML = '<button id="far">Far</button>';
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(() =>
      ({ left: 10, top: 5000, width: 100, height: 30, right: 110, bottom: 5030, x: 10, y: 5000, toJSON() {} }));
    const res = locateInPage({ selector: '#far', purpose: 'click' });
    expect(res.ok || res.error).toContain('outside the visible area');
  });

  it('asks for a target when none is given', () => {
    expect(locateInPage({ purpose: 'click' })).toEqual({ ok: false, error: 'Give a selector, text or label.' });
  });
});

describe('readInPage', () => {
  it('returns page text and a list of controls, masking passwords', () => {
    document.title = 'Login';
    document.body.innerHTML = `
      <h1>Welcome</h1>
      <label for="u">User</label><input id="u" value="ada">
      <label for="p">Password</label><input id="p" type="password" value="hunter2">
      <input type="checkbox" aria-label="Remember me" checked>
      <button disabled>Sign in</button>
      <a href="/help">Help</a>`;
    const res = readInPage({ maxChars: 1000 });
    expect(res.ok).toBe(true);
    expect(res.title).toBe('Login');
    expect(res.text).toContain('Welcome');
    expect(res.controls).toEqual([
      '[text] "User" = "ada"',
      '[password] "Password" = "••••"',
      '[checkbox] "Remember me" = "checked"',
      '[button] "Sign in" (disabled)',
      '[link] "Help" → /help',
    ]);
  });

  it('counts the controls it leaves out', () => {
    document.body.innerHTML = '<a href="/x">x</a>'.repeat(70);
    const res = readInPage({ maxChars: 100 });
    expect(res.controls).toHaveLength(60);
    expect(res.moreControls).toBe(10);
  });

  it('reads web components and frames of the page\'s own site, and counts the others', () => {
    document.body.innerHTML = '<h1>Shop</h1><my-app></my-app><iframe title="Story"></iframe><iframe title="Ad"></iframe>';
    const app = document.querySelector('my-app')!.attachShadow({ mode: 'open' });
    app.innerHTML = '<style>p { color: red }</style><p>Cart is empty</p><p data-zero>Not drawn</p><button>Checkout</button><my-inner></my-inner>';
    app.querySelector('my-inner')!.attachShadow({ mode: 'open' }).innerHTML = '<i>Deep</i>';
    const [story, ad] = document.querySelectorAll('iframe');
    story.contentDocument!.body.innerHTML = '<p>Story broke</p><button>Retry</button>';
    Object.defineProperty(ad, 'contentDocument', { value: null });
    // The frame has a window, and so an Element, of its own.
    (story.contentWindow as unknown as typeof globalThis).Element.prototype.getBoundingClientRect = Element.prototype.getBoundingClientRect;
    const res = readInPage({ maxChars: 1000 });
    for (const part of ['Shop', 'Cart is empty', 'Deep', '[Frame "Story"]\nStory broke']) expect(res.text).toContain(part);
    expect(res.text).not.toMatch(/color|Not drawn/);
    expect(res.controls).toEqual(['[button] "Checkout" (in a web component)', '[button] "Retry" (in a frame)']);
    expect(res).toMatchObject({ inner: true, otherFrames: 1 });
    expect(readInPage({ selector: 'h1', maxChars: 100 })).toMatchObject({ text: 'Shop', inner: false, otherFrames: 0 });
  });

  it('reads text that is straight in a web component, when the component is shown', () => {
    document.body.innerHTML = '<x-count></x-count><x-off data-off></x-off><x-hidden style="visibility: hidden"></x-hidden>';
    for (const el of document.body.children) el.attachShadow({ mode: 'open' }).innerHTML = `<style>b { color: red }</style>${el.tagName}: 5 <button>+</button> items`;
    const { text } = readInPage({ maxChars: 1000 });
    expect(text).toContain('X-COUNT: 5\n\n+\n\nitems');
    expect(text).not.toMatch(/X-OFF|X-HIDDEN|color/);
  });

  it('truncates long text', () => {
    document.body.innerHTML = `<p>${'a'.repeat(50)}</p>`;
    const res = readInPage({ maxChars: 10 });
    expect(res.text).toBe('a'.repeat(10));
    expect(res.truncated).toBe(true);
  });

  it('reads a single element by selector and reports misses', () => {
    document.body.innerHTML = '<main><p id="msg">Saved!</p></main><footer>foot</footer>';
    expect(readInPage({ selector: '#msg', maxChars: 100 }).text).toBe('Saved!');
    expect(readInPage({ selector: '#nope', maxChars: 100 })).toMatchObject({ ok: false, error: 'No element matches "#nope".' });
  });
});

describe('script builders', () => {
  it('embed agent input as JSON so it cannot break out of the script', () => {
    const nasty = '"); alert(1); ("';
    const script = locateScript({ selector: nasty }, 'click');
    expect(script).toContain(JSON.stringify(nasty));
    // The script is a single call expression that evaluates cleanly.
    document.body.innerHTML = '';
    const result = (0, eval)(script);
    expect(result.ok).toBe(false);
  });

  it('produce scripts that run on their own', () => {
    document.body.innerHTML = '<button>Go</button>';
    expect((0, eval)(locateScript({ text: 'Go' }, 'click')).ok).toBe(true);
    expect((0, eval)(readScript({ maxChars: 100 })).text).toContain('Go');
  });
});

describe('plainValueInPage', () => {
  const plain = (value: unknown) => plainValueInPage.call(value);

  it('keeps plain data as it is', () => {
    expect(plain({ a: 1, b: 'x', c: [true, null], d: { e: 2 } })).toEqual({ a: 1, b: 'x', c: [true, null], d: { e: 2 } });
  });

  it('describes what JSON cannot carry', () => {
    const fn = function save() {};
    expect(plain({
      n: NaN,
      inf: -Infinity,
      big: 10n,
      sym: Symbol('s'),
      fn,
      anon: [() => {}][0],
      none: undefined,
      date: new Date(Date.UTC(2026, 0, 2)),
      bad: new Date('x'),
      re: /a+/g,
      err: new TypeError('bad thing'),
      promise: Promise.resolve(1),
      bytes: new Uint8Array(4),
    })).toEqual({
      n: 'NaN',
      inf: '-Infinity',
      big: '10n',
      sym: 'Symbol(s)',
      fn: '[function save]',
      anon: '[function (anonymous)]',
      none: '[undefined]',
      date: '2026-01-02T00:00:00.000Z',
      bad: 'Invalid Date',
      re: '/a+/g',
      err: 'TypeError: bad thing',
      promise: '[Promise]',
      bytes: '[Uint8Array, 4 bytes]',
    });
  });

  it('lists Maps and Sets', () => {
    expect(plain(new Map<unknown, unknown>([['a', 1], [{ k: 1 }, new Set([1, 2])]]))).toEqual({ '[Map]': [['a', 1], [{ k: 1 }, { '[Set]': [1, 2] }]] });
  });

  it('describes DOM nodes, lists and the window', () => {
    document.body.innerHTML = '<button id="save" class="btn primary">  Save\n now </button><p>a</p><p>b</p>';
    expect(plain(document.getElementById('save'))).toBe('<button#save.btn.primary> "Save now"');
    expect(plain(document.querySelectorAll('p'))).toEqual(['<p> "a"', '<p> "b"']);
    expect(plain(document.body.getElementsByTagName('p'))).toEqual(['<p> "a"', '<p> "b"']);
    expect(plain({ text: document.querySelector('p')!.firstChild })).toEqual({ text: '#text "a"' });
    expect(plain(document)).toMatch(/^#document \(/);
    expect(plain({ w: window })).toEqual({ w: `[window ${location.href}]` });
  });

  it('marks cycles, but not a value used twice', () => {
    const shared = { x: 1 };
    const loop: Record<string, unknown> = { shared, again: shared };
    loop.self = loop;
    expect(plain(loop)).toEqual({ shared: { x: 1 }, again: { x: 1 }, self: '[circular]' });
  });

  it('cuts deep and long values short', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    expect(plain(deep)).toEqual({ a: { b: { c: { d: { e: { f: '[object]' } } } } } });
    const long = plain(Array.from({ length: 150 }, (_, i) => i)) as unknown[];
    expect(long).toHaveLength(101);
    expect(long[100]).toBe('… 50 more');
    const wide = plain(Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`k${i}`, i]))) as Record<string, unknown>;
    expect(Object.keys(wide)).toHaveLength(101);
    expect(wide['…']).toBe('20 more keys');
  });

  it('notes a property that throws when read', () => {
    const obj = Object.defineProperty({}, 'boom', { enumerable: true, get() { throw new Error('no'); } });
    expect(plain(obj)).toEqual({ boom: '[could not read: no]' });
  });

  it('uses toJSON where an object has one, as JSON.stringify does', () => {
    expect(plain({ rect: { toJSON: () => ({ x: 1, width: 20 }) }, url: new URL('http://localhost:5173/a?b=1') }))
      .toEqual({ rect: { x: 1, width: 20 }, url: 'http://localhost:5173/a?b=1' });
    expect(plain({ broken: { toJSON() { throw new Error('no'); }, a: 1 } })).toMatchObject({ broken: { a: 1 } });
  });

  it('reads the browser\'s own getters, but never the page\'s', () => {
    // ArrayBuffer keeps byteLength in a native getter on its prototype, as DOMRect and Response do in a browser.
    expect(plain(new ArrayBuffer(8))).toMatchObject({ byteLength: 8 });
    let calls = 0;
    class Account {
      id = 7;
      get balance() { calls++; return 100; }
    }
    expect(plain(new Account())).toEqual({ id: 7 });
    expect(calls).toBe(0);
  });

  it('lists URLSearchParams and styles by entry', () => {
    expect(plain(new URLSearchParams('a=1&b=2'))).toEqual({ '[URLSearchParams]': [['a', '1'], ['b', '2']] });
    const el = document.createElement('div');
    el.style.color = 'red';
    el.style.marginTop = '4px';
    expect(plain(el.style)).toEqual({ 'color': 'red', 'margin-top': '4px' });
  });

  it('keeps a key named __proto__ as a key', () => {
    const value = plain(JSON.parse('{"__proto__": 1, "a": 2}')) as Record<string, unknown>;
    expect(Object.keys(value)).toEqual(['__proto__', 'a']);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  });

  it('stops once the result is too big, however many objects it could reach', () => {
    type User = { id: number; name: string; friends: User[] };
    const users: User[] = Array.from({ length: 100 }, (_, id) => ({ id, name: `user ${id}`, friends: [] }));
    // Each user's own list of everyone else: about 100^6 paths without a limit.
    for (const u of users) u.friends = users.filter((other) => other !== u);
    const started = performance.now();
    const text = JSON.stringify(plain({ users }));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(text.length).toBeLessThan(60_000);
    expect(text).toContain('the rest is cut: the result is too big');

    const long = plain('a'.repeat(100_000)) as string;
    expect(long.length).toBeLessThan(40_100);
    expect(long).toMatch(/… \(60000 more characters\)$/);
  });

  it('works from its source, as the page runs it', () => {
    const fn = (0, eval)(`(${plainValueFunction()})`) as typeof plainValueInPage;
    expect(fn.call({ a: [1, new Set(['x'])] })).toEqual({ a: [1, { '[Set]': ['x'] }] });
  });
});

describe('focusedInPage', () => {
  it('names the focused element, or the page', () => {
    document.body.innerHTML = '<label for="e">Email</label><input id="e" type="email"><button>Go</button>';
    expect(focusedInPage()).toBe('the page');
    (document.getElementById('e') as HTMLInputElement).focus();
    expect(focusedInPage()).toBe('<input type="email"> "Email"');
    document.querySelector('button')!.focus();
    expect(focusedInPage()).toBe('<button> "Go"');
  });
});

describe('openInTab', () => {
  it('follows a link to the address in the whole tab', () => {
    const followed: { href: string; target: string; rel: string }[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      followed.push({ href: this.href, target: this.target, rel: this.rel });
    });
    openInTab({ url: 'https://example.com/a', referrer: true });
    openInTab({ url: 'https://example.com/b', referrer: false });
    click.mockRestore();
    expect(followed).toEqual([
      { href: 'https://example.com/a', target: '_top', rel: '' },
      { href: 'https://example.com/b', target: '_top', rel: 'noreferrer' },
    ]);
  });

  it('sends a form\'s fields on, whatever they are called, and leaves no form behind', () => {
    const sent: unknown[] = [];
    const types: string[] = [];
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (this: HTMLFormElement) {
      sent.push({ action: this.getAttribute('action'), method: this.method, target: this.target, charset: this.acceptCharset, fields: [...new FormData(this)] });
      types.push(...[...this.querySelectorAll('input')].map((input) => input.type));
    });
    openInTab({ url: 'https://example.com/a', referrer: true, fields: [['submit', 'x'], ['id', '1'], ['id', '2'], ['_charset_', 'Shift_JIS']] });
    submit.mockRestore();
    expect(sent).toEqual([{ action: 'https://example.com/a', method: 'post', target: '_top', charset: 'x-user-defined', fields: [['submit', 'x'], ['id', '1'], ['id', '2'], ['_charset_', 'Shift_JIS']] }]);
    // The browser would put the form's own character set in a hidden one.
    expect(types).toEqual(['hidden', 'hidden', 'hidden', 'text']);
    expect(document.querySelector('form')).toBeNull();
  });

  it('never throws, whatever the page did to links', () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => { throw new Error('Script not run'); });
    expect(() => openInTab({ url: 'https://example.com/a', referrer: true })).not.toThrow();
    click.mockRestore();
  });

  it('takes the address as data, not code', () => {
    expect(openInTabScript('https://example.com/"+alert(1)+"', true)).toContain('"https://example.com/\\"+alert(1)+\\""');
  });
});

describe('quietWhileHidden', () => {
  /** As the browser's own shows itself. */
  const browserBox = <T extends object>(name: string, box: T): T => Object.assign(box, { toString: () => `function ${name}() { [native code] }` });

  it("leaves a page's own boxes alone", () => {
    const { alert, confirm } = window;
    const own = { alert: () => {}, confirm: () => Promise.resolve(true) };
    Object.assign(window, own);
    try {
      quietWhileHidden();
      expect(window.alert).toBe(own.alert);
      expect(window.confirm).toBe(own.confirm);
    } finally {
      Object.assign(window, { alert, confirm });
    }
  });

  it("opens the page's boxes only while it is on screen, and says so in the console", async () => {
    const { alert, confirm } = window;
    const real = { alert: browserBox('alert', vi.fn()), confirm: browserBox('confirm', vi.fn(() => true)) };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    Object.assign(window, real);
    try {
      const executeInMainWorld = vi.fn(({ func }: { func: () => void }) => func());
      vi.doMock('electron', () => ({ contextBridge: { executeInMainWorld } }));
      await import('./preview-preload.js');
      expect(executeInMainWorld).toHaveBeenCalledOnce();
      const { confirm: quiet } = window;
      // Again once the page is there: nothing left to do.
      quietWhileHidden();
      expect(window.confirm).toBe(quiet);
      window.alert('hi');
      expect(window.confirm('sure?')).toBe(true);
      hidden.mockReturnValue(true);
      window.alert('hi');
      expect(window.confirm('sure?')).toBe(false);
      expect(real.alert).toHaveBeenCalledExactlyOnceWith('hi');
      expect(real.confirm).toHaveBeenCalledExactlyOnceWith('sure?');
      expect(warn.mock.calls.map(([text]) => text)).toEqual([expect.stringContaining('alert box'), expect.stringContaining('confirm box')]);
    } finally {
      Object.assign(window, { alert, confirm });
      hidden.mockRestore();
      warn.mockRestore();
    }
  });
});

describe('keepShut', () => {
  it("doesn't print or copy, and says so in the console; other commands still run", () => {
    const run = vi.fn((..._args: unknown[]) => true);
    const had = Object.getOwnPropertyDescriptor(Document.prototype, 'execCommand');
    const print = window.print;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    Document.prototype.execCommand = run;
    try {
      keepShut(KEPT_SHUT);
      const said = warn.mock.calls;
      window.print();
      expect(said).toEqual([[KEPT_SHUT.print]]);
      for (const name of ['copy', 'Cut']) expect(document.execCommand(name)).toBe(false);
      expect(said.slice(1)).toEqual([[KEPT_SHUT.copy], [KEPT_SHUT.copy]]);
      // A name that reads differently each time can't slip through.
      const names = ['bold', 'copy'];
      document.execCommand({ toString: () => names.shift() ?? 'copy' } as unknown as string);
      document.execCommand('insertText', false, 'x');
      expect(run.mock.calls).toEqual([['bold'], ['insertText', false, 'x']]);
    } finally {
      window.print = print;
      warn.mockRestore();
      if (had) Object.defineProperty(Document.prototype, 'execCommand', had);
      else delete (Document.prototype as Partial<Document>).execCommand;
    }
  });
});
