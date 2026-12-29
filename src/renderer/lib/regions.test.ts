import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cycleRegion, focusInto, focusMarked, letGoOfHidden, regions } from './regions.js';

const at = () => document.activeElement?.id;
const focus = (id: string) => document.getElementById(id)!.focus();

beforeEach(() => {
  document.body.innerHTML = `
    <aside data-region><button id="row1"></button><button id="row2"></button></aside>
    <main data-region>
      <button id="stray"></button>
      <div data-region id="thread"><button id="step"></button></div>
      <div data-region><button id="attach"></button><textarea id="box" data-region-focus></textarea></div>
    </main>
    <div data-region id="empty"></div>`;
});
afterEach(() => { document.body.innerHTML = ''; });

describe('cycleRegion', () => {
  it('goes round the regions, skipping one with nothing to focus', () => {
    for (const id of ['row1', 'step', 'box', 'row1']) {
      expect(cycleRegion(1)).toBe(true);
      expect(at()).toBe(id);
    }
  });

  it('goes back with -1', () => {
    focus('row1');
    cycleRegion(-1);
    expect(at()).toBe('box');
  });

  it('comes back to where it was in a region', () => {
    focus('row2');
    cycleRegion(1);
    cycleRegion(-1);
    expect(at()).toBe('row2');
  });

  it('forgets a control that has gone', () => {
    focus('row2');
    cycleRegion(1);
    document.getElementById('row2')!.remove();
    cycleRegion(-1);
    expect(at()).toBe('row1');
  });

  it('says so when there is nowhere to go', () => {
    document.body.innerHTML = '<div data-region><button id="only"></button></div>';
    focus('only');
    expect(cycleRegion(1)).toBe(false);
    expect(at()).toBe('only');
  });
});

describe('letGoOfHidden', () => {
  it('takes the keyboard from a control that was hidden, and only then', () => {
    focus('step');
    expect(letGoOfHidden()).toBe(false);
    expect(at()).toBe('step');
    document.getElementById('step')!.checkVisibility = () => false;
    expect(letGoOfHidden()).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('regions', () => {
  it('counts one lying over another, and the one under it too', () => {
    document.body.innerHTML = '<main data-region><button id="pick"></button><div data-region="over"><button id="undo"></button></div></main><div data-region><button id="other"></button></div>';
    for (const id of ['pick', 'undo', 'other', 'pick']) {
      cycleRegion(1);
      expect(at()).toBe(id);
    }
    cycleRegion(-1);
    cycleRegion(-1);
    expect(at()).toBe('undo');
  });

  it('leaves out one around others, and counts it once they are gone', () => {
    expect(regions().map((r) => r.tagName)).not.toContain('MAIN');
    document.querySelectorAll('main [data-region]').forEach((r) => r.remove());
    expect(regions().map((r) => r.tagName)).toContain('MAIN');
  });
});

describe('focusInto', () => {
  it('prefers what the region marks, else its first control', () => {
    focusInto(document.querySelector('main'));
    expect(at()).toBe('box');
    focusInto(document.querySelector('aside'));
    expect(at()).toBe('row1');
    expect(focusMarked(document.querySelector('aside'))).toBe(false);
    expect(focusInto(null)).toBe(false);
  });

  it('passes over what is taken out of the Tab order', () => {
    document.body.innerHTML = '<div id="r"><button id="a" tabindex="-1"></button><button id="b" disabled></button><button id="c"></button></div>';
    focusInto(document.getElementById('r'));
    expect(at()).toBe('c');
  });
});
