/**
 * Scripts the agent's browser tools run inside its Preview page.
 *
 * Each builder returns a self-contained expression for
 * webContents.executeJavaScript. Agent input is embedded as JSON, never
 * spliced in as code, so a selector or label can't break out of the script.
 * Clicks and typing are then sent as real input events over the DevTools
 * protocol; these scripts only find, scroll to and focus the element.
 */

export interface ElementTarget {
  /** CSS selector. */
  selector?: string;
  /** Visible text of a button, link or other clickable element. */
  text?: string;
  /** Label, placeholder, aria-label or name of a form field. */
  label?: string;
}

export type LocateResult =
  /** `selected` is set when the target was a <select> and the script chose
   *  the option itself. `sets`: the script puts the value in, for a <select>
   *  and fields that take no typing. `holds` is what the field holds now: a
   *  password's length only, `loose` for an editor, whose spacing is its own,
   *  the shown option of a <select>. `gotBy` is the element around it that
   *  gets the mouse in its place: `control` when that is something to click. */
  | { ok: true; x: number; y: number; description: string; matches: number; selected?: string; sets?: boolean; holds?: { value?: string; length: number; loose?: boolean }; gotBy?: { description: string; control: boolean } }
  | { ok: false; error: string };

export interface PageReadResult {
  ok: boolean;
  error?: string;
  url: string;
  title: string;
  text: string;
  truncated: boolean;
  controls: string[];
  /** Controls past the longest list. */
  moreControls: number;
  /** Whether any of it is in a frame or a web component. */
  inner: boolean;
  /** Frames whose page scripts here can't see. */
  otherFrames: number;
}

/** What finding an element is for. `look` is the first half of `type`: the
 *  same checks, with nothing changed in the page. `typed` is the field the
 *  last `type` was for, as the target may match another one by then, and
 *  another page has none. */
type LocatePurpose = 'click' | 'hover' | 'look' | 'type' | 'typed';

/** Runs in the page. Kept as a real function so it is type-checked and can be
 *  unit-tested; toString() ships it. Must not reference anything outside. */
function locateInPage(spec: ElementTarget & { purpose: LocatePurpose; clear?: boolean; option?: string }) {
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const norm = (s: string | null | undefined) => clean(s).toLowerCase();
  const describe = (el: Element) => {
    const tag = el.tagName.toLowerCase();
    const type = el.getAttribute('type');
    // Fields are named by their label; their text is option lists or nothing.
    const isField = el.matches('input, select, textarea');
    const labelText = isField ? clean(Array.from((el as HTMLInputElement).labels ?? []).map((l) => l.textContent).join(' ')) : '';
    const text = (isField ? labelText : clean((el as HTMLElement).innerText ?? el.textContent).slice(0, 60))
      || clean(el.getAttribute('aria-label')) || clean(el.getAttribute('placeholder')) || clean(el.getAttribute('name'));
    return `<${tag}${type ? ` type="${type}"` : ''}>${text ? ` "${text}"` : ''}`;
  };
  const isVisible = (el: Element) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const holdsNow = (el: HTMLElement) => {
    if (el instanceof HTMLInputElement && el.type === 'password') return { length: el.value.length };
    if (el instanceof HTMLSelectElement) {
      const shown = el.selectedOptions[0]?.text.trim() ?? '';
      return { value: shown, length: shown.length };
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return { value: el.value, length: el.value.length };
    const value = el.innerText ?? el.textContent ?? '';
    return { value, length: value.length, loose: true };
  };
  const page = window as { __grovePreviewField?: HTMLElement };
  if (spec.purpose === 'typed') {
    const field = page.__grovePreviewField;
    delete page.__grovePreviewField;
    if (!field?.isConnected) return { ok: false as const, error: 'The field is gone.' };
    return { ok: true as const, x: 0, y: 0, description: describe(field), matches: 1, holds: holdsNow(field) };
  }
  const FIELDS = 'input:not([type=hidden]), textarea, select, [contenteditable=""], [contenteditable="true"], [role=textbox], [role=combobox], [role=searchbox]';
  const CONTROLS = 'a, button, summary, label, option, input[type=button], input[type=submit], input[type=reset], input[type=checkbox], input[type=radio], [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=checkbox], [role=switch], [onclick]';
  const CLICKABLE = `${CONTROLS}, [tabindex]`;

  let candidates: Element[] = [];
  if (spec.selector) {
    try {
      candidates = Array.from(document.querySelectorAll(spec.selector));
    } catch (e) {
      return { ok: false as const, error: `Invalid CSS selector ${JSON.stringify(spec.selector)}: ${(e as Error).message}` };
    }
  } else if (spec.text) {
    const want = norm(spec.text);
    const all = Array.from(document.querySelectorAll(CLICKABLE));
    const label = (el: Element) => norm((el as HTMLElement).innerText ?? el.textContent)
      || norm((el as HTMLInputElement).value) || norm(el.getAttribute('aria-label')) || norm(el.getAttribute('title'));
    const exact = all.filter((el) => label(el) === want);
    candidates = exact.length > 0 ? exact : all.filter((el) => label(el).includes(want));
    // The innermost match is the real control, not a wrapper that contains it.
    candidates = candidates.filter((el) => !candidates.some((other) => other !== el && el.contains(other)));
  } else if (spec.label) {
    const want = norm(spec.label);
    const fields = Array.from(document.querySelectorAll(FIELDS));
    const names = (el: Element) => {
      const labels = Array.from((el as HTMLInputElement).labels ?? []).map((l) => norm(l.textContent));
      const labelledBy = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
        .map((id) => norm(document.getElementById(id)?.textContent));
      return [...labels, ...labelledBy, norm(el.getAttribute('aria-label')), norm(el.getAttribute('placeholder')),
        norm(el.getAttribute('name')), norm(el.id)].filter(Boolean);
    };
    const exact = fields.filter((el) => names(el).includes(want));
    candidates = exact.length > 0 ? exact : fields.filter((el) => names(el).some((n) => n.includes(want)));
  } else {
    return { ok: false as const, error: 'Give a selector, text or label.' };
  }

  const what = spec.selector ? `selector ${JSON.stringify(spec.selector)}` : spec.text ? `text ${JSON.stringify(spec.text)}` : `label ${JSON.stringify(spec.label)}`;
  if (candidates.length === 0) return { ok: false as const, error: `No element matches ${what}.` };
  const visible = candidates.filter(isVisible);
  if (visible.length === 0) return { ok: false as const, error: `${candidates.length} element(s) match ${what}, but none is visible.` };
  const el = visible[0] as HTMLElement;

  const disabled = el.matches(':disabled');
  const typing = spec.purpose === 'type' || spec.purpose === 'look';
  const inputType = el instanceof HTMLInputElement ? el.type : '';
  /** Fields with a picker or slider of their own, which take no typed text,
   *  and how their values are written. */
  const SET_FIELDS: Record<string, string> = {
    date: 'a date like 2024-05-31', time: 'a time like 14:30', 'datetime-local': 'a date and time like 2024-05-31T14:30',
    month: 'a month like 2024-05', week: 'a week like 2024-W22', color: 'a colour like #ff8800', range: 'a number',
  };
  const sets = el instanceof HTMLSelectElement || inputType in SET_FIELDS;
  if (typing) {
    const editable = el.matches('input, textarea, select') || el.isContentEditable;
    if (!editable) return { ok: false as const, error: `${describe(el)} is not a text field.` };
    if (disabled) return { ok: false as const, error: `${describe(el)} is disabled.` };
    if (inputType === 'checkbox' || inputType === 'radio') return { ok: false as const, error: `${describe(el)} takes no text. Click it instead; preview_read says whether it's checked.` };
    if (inputType === 'file') return { ok: false as const, error: `${describe(el)} takes a file, and this browser can't choose files.` };
    if (/^(?:button|submit|reset|image)$/.test(inputType)) return { ok: false as const, error: `${describe(el)} is a button. Click it instead.` };
    if (el.matches('input, textarea') && (el as HTMLInputElement).readOnly) return { ok: false as const, error: `${describe(el)} is read-only.` };
    const text = spec.option ?? '';
    if (inputType in SET_FIELDS) {
      // A copy outside the page tells whether the field takes the value.
      const copy = document.createElement('input');
      copy.type = inputType;
      copy.value = text;
      const takes = inputType === 'range' ? text.trim() !== '' && Number.isFinite(Number(text))
        : inputType === 'color' ? /^#[0-9a-f]{6}$/i.test(text) : text === '' || copy.value !== '';
      if (!takes) return { ok: false as const, error: `${describe(el)} doesn't take ${JSON.stringify(text)}. Give ${SET_FIELDS[inputType]}.` };
    }
  } else if (spec.purpose === 'click' && (disabled || el.closest('button:disabled'))) {
    return { ok: false as const, error: `${describe(el)} is disabled, so a click does nothing.` };
  }

  // 'instant', not the default: pages with `scroll-behavior: smooth` would
  // still be scrolling when the position is read.
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  // A link over two lines has a box for each, and the middle of the whole
  // can be on the text around it.
  const middles = (boxes: DOMRect[]) => boxes.filter((b) => b.width > 0 && b.height > 0)
    .map((b) => ({ x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }));
  const isInView = (at: { x: number; y: number }) => at.x >= 0 && at.y >= 0 && at.x < window.innerWidth && at.y < window.innerHeight;
  const spots = middles([el.getBoundingClientRect(), ...Array.from(el.getClientRects())]);
  const inView = spots.filter(isInView);
  if (inView.length === 0) {
    return { ok: false as const, error: `${describe(el)} is outside the visible area even after scrolling (at ${spots[0].x},${spots[0].y}).` };
  }
  /** What is on top at a point, if the mouse wouldn't reach `el` there. */
  const inTheWay = (at: { x: number; y: number }) => {
    const top = document.elementFromPoint(at.x, at.y);
    if (!top || top === el || el.contains(top)) return null;
    // Its own label passes the click on, and a web component stands for
    // what is drawn inside it.
    if ((top.closest('label')?.control ?? null) === el || (top.shadowRoot && top.contains(el))) return null;
    return top;
  };
  let spot = typing ? inView[0] : inView.find((at) => !inTheWay(at));
  let gotBy: { description: string; control: boolean } | undefined;
  if (!spot) {
    const tops = inView.map((at) => inTheWay(at)!);
    const over = tops.find((top) => !top.contains(el));
    if (over) return { ok: false as const, error: `${describe(el)} is covered by ${describe(over)} at that point.` };
    // The gaps in an element can belong to what is around it, as between a
    // table row's cells.
    spot = middles(Array.from(el.children).map((c) => c.getBoundingClientRect())).filter(isInView).find((at) => !inTheWay(at));
    if (!spot) {
      // Something around it gets the mouse: often the control this is the
      // icon or the box of, which the click then reaches as it should.
      const top = tops[0];
      let control: Element | null = top;
      while (control && !(control.matches(CONTROLS) || (control as HTMLElement).tabIndex >= 0 || (control as HTMLElement).onclick || getComputedStyle(control).cursor === 'pointer')) control = control.parentElement;
      if (spec.purpose === 'click' && (top.closest(':disabled') || (!control && top.matches('html, body')))) {
        return { ok: false as const, error: `${describe(el)} doesn't get the mouse (pointer-events: none?): at that point it goes to ${describe(top)} around it.` };
      }
      spot = inView[0];
      gotBy = { description: describe(control ?? top), control: !!control };
    }
  }
  const { x, y } = spot;
  const found = { ok: true as const, x, y, description: describe(el), matches: visible.length, ...(gotBy ? { gotBy } : {}) };
  if (spec.purpose === 'type') Object.defineProperty(page, '__grovePreviewField', { value: el, configurable: true });

  if (typing && el instanceof HTMLSelectElement) {
    // Typing can't pick an option, so choose it here by its text or value.
    const want = norm(spec.option);
    const options = Array.from(el.options);
    const same = options.filter((o) => norm(o.text) === want || norm(o.value) === want);
    const like = same.length > 0 ? same : options.filter((o) => norm(o.text).includes(want));
    const option = like.find((o) => !o.matches(':disabled')) ?? like[0];
    if (!option) {
      const list = options.map((o) => JSON.stringify(o.text.trim())).slice(0, 20).join(', ');
      return { ok: false as const, error: `${describe(el)} has no option ${JSON.stringify(spec.option ?? '')}. Options: ${list}` };
    }
    if (option.matches(':disabled')) return { ok: false as const, error: `The option ${JSON.stringify(option.text.trim())} in ${describe(el)} is disabled.` };
    const selected = option.text.trim();
    if (spec.purpose === 'look') return { ...found, sets, selected };
    el.focus();
    el.value = option.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ...found, sets, selected };
  }

  if (spec.purpose === 'look') return { ...found, sets, holds: holdsNow(el) };

  if (spec.purpose === 'type' && sets) {
    el.focus();
    // The browser's own setter: React puts one on the field that hides the
    // change from it.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, spec.option ?? '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ...found, sets, holds: holdsNow(el) };
  }

  if (spec.purpose === 'type') {
    el.focus();
    // Select the current value so the inserted text replaces it, or go to its
    // end to add to it.
    const all = spec.clear !== false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (all) {
        try { el.select(); } catch { /* some input types can't be selected */ }
      } else {
        // An email or number field refuses setSelectionRange.
        try { el.setSelectionRange(el.value.length, el.value.length); } catch { window.getSelection()?.modify('move', 'forward', 'lineboundary'); }
      }
    } else if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      if (!all) range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  }

  return found;
}

/** Runs in the page: visible text plus a list of the controls on it, those
 *  in web components (open shadow roots) and frames of its own site too. */
function readInPage(spec: { selector?: string; maxChars: number }) {
  const base = { url: location.href, title: document.title, text: '', truncated: false, controls: [] as string[], moreControls: 0, inner: false, otherFrames: 0 };
  let root: Element | null = document.body;
  if (spec.selector) {
    try {
      root = document.querySelector(spec.selector);
    } catch (e) {
      return { ...base, ok: false, error: `Invalid CSS selector: ${(e as Error).message}` };
    }
    if (!root) return { ...base, ok: false, error: `No element matches ${JSON.stringify(spec.selector)}.` };
  }
  if (!root) return { ...base, ok: true };

  const textOf = (el: Element) => ((el as HTMLElement).innerText ?? el.textContent ?? '').trim();
  const shown = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 || r.height > 0; };
  const texts = [textOf(root)];
  const parts: Array<{ scope: Element | ShadowRoot; where: string }> = [{ scope: root, where: '' }];
  let otherFrames = 0;
  // innerText leaves out what web components draw and what frames show.
  const lookInside = (scope: Element | ShadowRoot, where: string) => {
    const all = Array.from(scope.querySelectorAll('*'));
    if (scope === root) all.unshift(root);
    for (const el of all) {
      if (el.shadowRoot) {
        const inside = el.shadowRoot;
        for (const c of Array.from(inside.childNodes)) {
          // By type, not instanceof: one in a frame is of that frame's classes.
          if (c.nodeType === Node.TEXT_NODE) {
            // Text straight in it is drawn as its host is.
            const range = el.ownerDocument.createRange();
            range.selectNodeContents(c);
            if (range.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible') texts.push((c.textContent ?? '').replace(/\s+/g, ' ').trim());
          } else if (c.nodeType === Node.ELEMENT_NODE) {
            const child = c as Element;
            // Of an element that isn't drawn, innerText is all its text.
            if (!child.matches('style, script, template') && (shown(child) || getComputedStyle(child).display === 'contents')) texts.push(textOf(child));
          }
        }
        parts.push({ scope: inside, where: where || ' (in a web component)' });
        lookInside(inside, where || ' (in a web component)');
      } else if (el.matches('iframe, frame') && shown(el)) {
        let body: HTMLElement | null = null;
        try { body = (el as HTMLIFrameElement).contentDocument?.body ?? null; } catch { /* another site's */ }
        if (!body) {
          otherFrames++;
          continue;
        }
        const name = (el.getAttribute('title') || el.getAttribute('name') || el.getAttribute('src') || '').slice(0, 80);
        texts.push(`[Frame${name ? ` ${JSON.stringify(name)}` : ''}]\n${textOf(body)}`);
        parts.push({ scope: body, where: ' (in a frame)' });
        lookInside(body, ' (in a frame)');
      }
    }
  };
  lookInside(root, '');
  const raw = texts.filter(Boolean).join('\n\n').replace(/\n{3,}/g, '\n\n');
  const truncated = raw.length > spec.maxChars;
  const text = truncated ? raw.slice(0, spec.maxChars) : raw;

  const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const controls: string[] = [];
  let moreControls = 0;
  const els = parts.flatMap(({ scope, where }) =>
    Array.from(scope.querySelectorAll('a[href], button, input:not([type=hidden]), textarea, select, [role=button], [role=link], [role=tab], [role=checkbox]')).map((el) => ({ el, where })));
  for (const { el, where } of els) {
    if (!shown(el)) continue;
    if (controls.length >= 60) {
      moreControls++;
      continue;
    }
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const input = el as HTMLInputElement;
      const label = norm(Array.from(input.labels ?? []).map((l) => l.textContent).join(' '))
        || norm(el.getAttribute('aria-label')) || norm(el.getAttribute('placeholder')) || norm(el.getAttribute('name'));
      const type = tag === 'input' ? (input.type || 'text') : tag;
      const value = type === 'password' ? (input.value ? '••••' : '') : type === 'checkbox' || type === 'radio' ? (input.checked ? 'checked' : 'unchecked') : norm(input.value).slice(0, 80);
      controls.push(`[${type}] ${label ? JSON.stringify(label) : '(no label)'}${value ? ` = ${JSON.stringify(value)}` : ''}${input.disabled ? ' (disabled)' : ''}${where}`);
    } else {
      const label = norm((el as HTMLElement).innerText ?? el.textContent).slice(0, 80) || norm(el.getAttribute('aria-label')) || norm(el.getAttribute('title'));
      const kind = role ?? (tag === 'a' ? 'link' : tag);
      const href = tag === 'a' ? ` → ${el.getAttribute('href')}` : '';
      controls.push(`[${kind}] ${label ? JSON.stringify(label) : '(no text)'}${href}${(el as HTMLButtonElement).disabled ? ' (disabled)' : ''}${where}`);
    }
  }
  return { ...base, ok: true, text, truncated, controls, moreControls, inner: parts.length > 1, otherFrames };
}

/**
 * Runs in the page, on the value a preview_eval script returned (`this`):
 * the value as plain JSON data, the way the console would describe it.
 * DOM nodes become a short tag, Maps, Sets and Headers their entries,
 * functions their name, cycles "[circular]". An object with a toJSON method
 * (DOMRect, URL, a performance entry) is what that returns, as with
 * JSON.stringify. Browser objects keep their data in getters on their
 * prototype (a Response's status, navigator.userAgent), so those are read
 * too, but only the browser's own: a page's getters could do anything.
 * Deep, long or large values are cut short, and once the result reaches
 * about BUDGET characters the rest is left out, so a big graph of objects
 * is neither walked nor sent whole.
 */
function plainValueInPage(this: unknown) {
  'use strict';
  const MAX_DEPTH = 6;
  const MAX_ITEMS = 100;
  // The result is cut at 20,000 characters later (preview-devtools.ts).
  const BUDGET = 40_000;
  const CUT = '[… the rest is cut: the result is too big]';
  let used = 0;
  const ancestors = new Set<object>();
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const node = (n: Node): string => {
    if (n.nodeType === Node.ELEMENT_NODE) {
      const el = n as Element;
      const id = el.id ? `#${el.id}` : '';
      const classes = Array.from(el.classList).slice(0, 3).map((c) => `.${c}`).join('');
      const text = clean((el as HTMLElement).innerText ?? el.textContent).slice(0, 60);
      return `<${el.tagName.toLowerCase()}${id}${classes}>${text ? ` "${text}"` : ''}`;
    }
    if (n.nodeType === Node.TEXT_NODE) return `#text "${clean(n.textContent).slice(0, 60)}"`;
    if (n.nodeType === Node.DOCUMENT_NODE) return `#document (${(n as Document).URL})`;
    return n.nodeName;
  };
  const isNative = (fn: unknown): boolean => {
    try {
      return typeof fn === 'function' && /\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(fn));
    } catch {
      return false;
    }
  };
  const errorText = (e: unknown) => `[could not read: ${(e as Error | null)?.message ?? String(e)}]`;
  /** Up to MAX_ITEMS of a list (`total` long), stopping once the budget is spent. */
  const items = <T>(list: Iterable<T>, total: number, each: (item: T) => unknown): unknown[] => {
    const out: unknown[] = [];
    for (const item of list) {
      if (out.length >= MAX_ITEMS) break;
      if (used >= BUDGET) {
        out.push(CUT);
        return out;
      }
      used += 1;
      out.push(each(item));
    }
    if (total > out.length) {
      const more = `… ${total - out.length} more`;
      used += more.length + 2;
      out.push(more);
    }
    return out;
  };
  /** An object from [key, read] pairs: up to MAX_ITEMS, stopping once the budget is spent. */
  const record = (entries: Array<[string, () => unknown]>, depth: number, noun: string): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    // defineProperty, so a key named __proto__ is a key, not the prototype.
    const put = (key: string, value: unknown) => Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
    let shown = 0;
    for (const [key, read] of entries) {
      if (shown >= MAX_ITEMS) break;
      if (used >= BUDGET) {
        put('…', CUT);
        return out;
      }
      shown++;
      used += key.length + 4;
      let value: unknown;
      try {
        value = plain(read(), depth + 1);
      } catch (e) {
        value = errorText(e);
      }
      put(key, value);
    }
    if (entries.length > shown) put('…', `${entries.length - shown} more ${noun}`);
    return out;
  };
  const plain = (v: unknown, depth: number): unknown => {
    if (used >= BUDGET) return CUT;
    if (v === null) {
      used += 4;
      return null;
    }
    switch (typeof v) {
      case 'string': {
        const room = BUDGET - used;
        const text = v.length > room ? `${v.slice(0, room)}… (${v.length - room} more characters)` : v;
        used += text.length + 2;
        return text;
      }
      case 'boolean':
        used += 5;
        return v;
      case 'number':
        used += 8;
        return Number.isFinite(v) ? v : String(v);
      case 'undefined':
        used += 11;
        return '[undefined]';
      case 'bigint':
        used += 8;
        return `${v}n`;
      case 'symbol':
        used += 12;
        return v.toString();
      case 'function':
        used += 20;
        return `[function ${(v as { name?: string }).name || '(anonymous)'}]`;
    }
    const obj = v;
    const leaf = (text: string) => {
      used += text.length + 2;
      return text;
    };
    if (ancestors.has(obj)) return leaf('[circular]');
    if (obj === globalThis) return leaf(`[window ${location.href}]`);
    if (typeof Node !== 'undefined' && obj instanceof Node) return leaf(node(obj));
    if (obj instanceof Date) return leaf(Number.isNaN(obj.getTime()) ? 'Invalid Date' : obj.toISOString());
    if (obj instanceof RegExp) return leaf(String(obj));
    if (obj instanceof Error) return leaf(`${obj.name}: ${obj.message}`);
    if (obj instanceof Promise) return leaf('[Promise]');
    if (ArrayBuffer.isView(obj)) return leaf(`[${obj.constructor.name}, ${obj.byteLength} bytes]`);
    if (depth >= MAX_DEPTH) return leaf(Array.isArray(obj) ? `[array of ${obj.length}]` : '[object]');
    used += 2;
    ancestors.add(obj);
    try {
      if (obj instanceof Map) return { '[Map]': items(obj.entries(), obj.size, ([k, val]) => [plain(k, depth + 1), plain(val, depth + 1)]) };
      if (obj instanceof Set) return { '[Set]': items(obj.values(), obj.size, (val) => plain(val, depth + 1)) };
      const isList = Array.isArray(obj) || (typeof NodeList !== 'undefined' && obj instanceof NodeList)
        || (typeof HTMLCollection !== 'undefined' && obj instanceof HTMLCollection);
      if (isList) {
        const list = obj as ArrayLike<unknown>;
        return items(Array.prototype.values.call(list) as Iterable<unknown>, list.length, (val) => plain(val, depth + 1));
      }
      for (const kind of ['Headers', 'URLSearchParams', 'FormData'] as const) {
        const type = (globalThis as Record<string, unknown>)[kind];
        if (typeof type === 'function' && obj instanceof type) {
          const pairs = Array.from((obj as unknown as { entries(): Iterable<[string, unknown]> }).entries());
          return { [`[${kind}]`]: items(pairs, pairs.length, ([k, val]) => [k, plain(val, depth + 1)]) };
        }
      }
      // getComputedStyle(el) and el.style: each property set, with its value.
      if (typeof CSSStyleDeclaration !== 'undefined' && obj instanceof CSSStyleDeclaration) {
        const names = Array.from({ length: obj.length }, (_, i) => obj[i]);
        return record(names.map((name) => [name, () => obj.getPropertyValue(name)]), depth, 'properties');
      }
      const toJSON = (obj as { toJSON?: unknown }).toJSON;
      if (typeof toJSON === 'function') {
        let json: unknown = obj;
        try {
          json = (toJSON as () => unknown).call(obj);
        } catch {
          // Fall back to its properties.
        }
        if (json !== obj) return plain(json, depth + 1);
      }
      const own = Object.keys(obj);
      const entries: Array<[string, () => unknown]> = own.map((key) => [key, () => (obj as Record<string, unknown>)[key]]);
      const seen = new Set(own);
      for (let proto = Object.getPrototypeOf(obj) as object | null; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto) as object | null) {
        for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(proto))) {
          const getter = (desc as { get?: unknown }).get;
          if (!getter || seen.has(key) || !isNative(getter)) continue;
          seen.add(key);
          entries.push([key, () => (obj as Record<string, unknown>)[key]]);
        }
      }
      return record(entries, depth, 'keys');
    } finally {
      ancestors.delete(obj);
    }
  };
  return plain(this, 0);
}

/** For Runtime.callFunctionOn: turns the object it's called on into plain data. */
export function plainValueFunction(): string {
  return plainValueInPage.toString();
}

/** Runs in the page: what has keyboard focus, as preview_press_key reports it. */
function focusedInPage(): string {
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return 'the page';
  const tag = el.tagName.toLowerCase();
  const type = el.getAttribute('type');
  const isField = el.matches('input, select, textarea');
  const label = isField ? clean(Array.from((el as HTMLInputElement).labels ?? []).map((l) => l.textContent).join(' ')) : '';
  const text = (isField ? label : clean((el as HTMLElement).innerText ?? el.textContent).slice(0, 60))
    || clean(el.getAttribute('aria-label')) || clean(el.getAttribute('placeholder')) || clean(el.getAttribute('name'));
  return `<${tag}${type ? ` type="${type}"` : ''}>${text ? ` "${text}"` : ''}`;
}

export function focusedScript(): string {
  return `(${focusedInPage.toString()})()`;
}

/** Runs in a page or one of its frames: opens `url` in the whole tab, as a
 *  link there would. A link, not location.href, which can't leave out the
 *  referrer. Never throws, so a page can't pass for one without scripts
 *  (openPopup in preview.ts). */
function openInTab(spec: { url: string; referrer: boolean; fields?: [string, string][] }): void {
  try {
    if (spec.fields) {
      const form = document.createElement('form');
      form.action = spec.url;
      form.method = 'post';
      form.target = '_top';
      // Sends the bytes as they came, in whatever character set (formFields).
      form.acceptCharset = 'x-user-defined';
      form.hidden = true;
      if (!spec.referrer) form.rel = 'noreferrer';
      for (const [name, value] of spec.fields) {
        const input = document.createElement('input');
        // A hidden field of that name is sent with the form's character set.
        input.type = name.toLowerCase() === '_charset_' ? 'text' : 'hidden';
        input.name = name;
        input.value = value;
        form.append(input);
      }
      document.documentElement.append(form);
      // Not form.submit: a field of that name takes its place.
      HTMLFormElement.prototype.submit.call(form);
      form.remove();
      return;
    }
    const link = document.createElement('a');
    link.href = spec.url;
    link.target = '_top';
    if (!spec.referrer) link.rel = 'noreferrer';
    link.click();
  } catch { /* the page changed one of these */ }
}

export function openInTabScript(url: string, referrer: boolean, fields?: [string, string][]): string {
  return `(${openInTab.toString()})(${JSON.stringify({ url, referrer, fields })})`;
}

/** Runs in your page: its alert and confirm boxes open over the whole Grove
 *  window, so while the page is out of sight (another thread is open) they
 *  are answered Cancel and said in its console instead. Only the browser's
 *  own boxes: one the page draws itself opens nothing over Grove, and may
 *  answer with a promise. So running it twice changes nothing either. */
export function quietWhileHidden(): void {
  const isBrowsers = (name: 'alert' | 'confirm') => /^function (?:alert|confirm)\(\)\s*\{\s*\[native code/.test(String(Reflect.get(window, name)));
  const alert = window.alert.bind(window);
  const confirm = window.confirm.bind(window);
  const say = (kind: string, message: unknown) =>
    console.warn(`The page isn't on screen in Grove Bench, so this ${kind} box didn't open: ${String(message)}`);
  if (isBrowsers('alert')) window.alert = (...args: [unknown?]) => {
    if (document.hidden) say('alert', args[0] ?? '');
    else alert(...args);
  };
  if (isBrowsers('confirm')) window.confirm = (...args: [string?]) => {
    if (!document.hidden) return confirm(...args);
    say('confirm', args[0] ?? '');
    return false;
  };
}

export function quietWhileHiddenScript(): string {
  return `(${quietWhileHidden.toString()})()`;
}

/** What the agent's page's log says when the page tries to use something of
 *  yours that the agent's browser keeps shut. */
export const KEPT_SHUT = {
  print: "The page called print(). The agent's browser doesn't print.",
  copy: "The page tried to copy to the clipboard. The agent's browser doesn't let pages change the user's clipboard.",
  files: "The page opened a file picker. The agent's browser closes them, so no file was chosen.",
};

/** Runs in every document of the agent's page, frames included, before its
 *  own scripts: print() would open a print window on your screen, and
 *  execCommand('copy') isn't a permission that can be refused. */
function keepShut(notes: { print: string; copy: string }): void {
  const note = console.warn.bind(console);
  window.print = () => note(notes.print);
  const run = Reflect.get<Document, 'execCommand'>(Document.prototype, 'execCommand');
  Document.prototype.execCommand = function (this: Document, command: string, ...rest: [boolean?, string?]) {
    const name = String(command);
    if (!/^(?:copy|cut)$/i.test(name)) return run.call(this, name, ...rest);
    note(notes.copy);
    return false;
  };
}

export function keepShutScript(): string {
  return `(${keepShut.toString()})(${JSON.stringify({ print: KEPT_SHUT.print, copy: KEPT_SHUT.copy })})`;
}

/** `option` is the text being typed, used to pick an option when the target
 *  turns out to be a <select>, or to set a field that takes no typing. */
export function locateScript(target: ElementTarget, purpose: LocatePurpose, clear?: boolean, option?: string): string {
  const spec = { selector: target.selector, text: target.text, label: target.label, purpose, clear, option };
  return `(${locateInPage.toString()})(${JSON.stringify(spec)})`;
}

export function readScript(opts: { selector?: string; maxChars: number }): string {
  return `(${readInPage.toString()})(${JSON.stringify(opts)})`;
}

// Exported for tests, which run them against jsdom.
export const __test = { locateInPage, readInPage, plainValueInPage, focusedInPage, openInTab, quietWhileHidden, keepShut };
