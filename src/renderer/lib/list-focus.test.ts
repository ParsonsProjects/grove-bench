import { describe, it, expect, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { heldFocus, nearestLeft, pickerHasEscape, takeFocusOnShow } from './list-focus.js';

afterEach(() => { document.body.replaceChildren(); });

function list(): { root: HTMLElement; items: HTMLElement[] } {
  document.body.innerHTML = '<div id="list"><button id="top">+</button><p><button>a</button></p><p><button>b</button></p><p><button>c</button></p></div><button id="out">out</button>';
  const root = document.getElementById('list')!;
  return { root, items: [...root.querySelectorAll('p')] };
}

describe('heldFocus', () => {
  it('says where the keyboard was, and the nearest other item once that one goes', () => {
    const { root, items } = list();
    items[1].querySelector('button')!.focus();
    const held = heldFocus(root, 'p')!;
    expect(held.item).toBe(items[1]);
    items[1].remove();
    expect(nearestLeft(held)).toBe(items[2]);
    items[2].remove();
    expect(nearestLeft(held)).toBe(items[0]);
  });

  it('is null when the keyboard is elsewhere, and has no item beside them', () => {
    const { root } = list();
    document.getElementById('out')!.focus();
    expect(heldFocus(root, 'p')).toBeNull();
    document.getElementById('top')!.focus();
    expect(heldFocus(root, 'p')).toMatchObject({ item: null, others: [] });
  });
});

describe('takeFocusOnShow', () => {
  it('takes the keyboard when nothing has it, on what the view marks', async () => {
    const { root, items } = list();
    items[1].querySelector('button')!.setAttribute('data-region-focus', '');
    await takeFocusOnShow(() => root);
    expect(items[1].querySelector('button')).toHaveFocus();
  });

  it('leaves it where it is otherwise', async () => {
    const { root } = list();
    const out = document.getElementById('out')!;
    out.focus();
    await takeFocusOnShow(() => root);
    expect(out).toHaveFocus();
  });
});

describe('pickerHasEscape', () => {
  it('is the open picker the key was pressed in', () => {
    document.body.innerHTML = '<button role="combobox" aria-expanded="true">High</button><button aria-expanded="true">Fold</button>';
    const [picker, fold] = [...document.querySelectorAll('button')];
    let had: boolean | undefined;
    document.body.addEventListener('keydown', (e) => { had = pickerHasEscape(e); }, { capture: true });
    const press = (el: Element) => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return had; };
    expect(press(picker)).toBe(true);
    expect(press(fold)).toBe(false);
    picker.setAttribute('aria-expanded', 'false');
    expect(press(picker)).toBe(false);
  });
});
