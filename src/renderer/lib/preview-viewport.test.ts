import { describe, it, expect, afterEach } from 'vitest';
import { aboveNotices, isCovered, overlaps, popupCovers, sameBounds, samplePoints, toBounds, tooltipCovers } from './preview-viewport.js';

describe('toBounds', () => {
  it('rounds to whole pixels', () => {
    expect(toBounds({ left: 10.4, top: 20.6, width: 300.5, height: 199.4 })).toEqual({ x: 10, y: 21, width: 301, height: 199 });
  });

  it('returns null for an empty box (hidden tab or pane)', () => {
    expect(toBounds({ left: 0, top: 0, width: 0, height: 0 })).toBeNull();
    expect(toBounds({ left: 5, top: 5, width: 100, height: 0 })).toBeNull();
  });
});

describe('sameBounds', () => {
  it('compares by value and handles null', () => {
    expect(sameBounds({ x: 1, y: 2, width: 3, height: 4 }, { x: 1, y: 2, width: 3, height: 4 })).toBe(true);
    expect(sameBounds({ x: 1, y: 2, width: 3, height: 4 }, { x: 1, y: 2, width: 3, height: 5 })).toBe(false);
    expect(sameBounds(null, null)).toBe(true);
    expect(sameBounds(null, { x: 0, y: 0, width: 1, height: 1 })).toBe(false);
  });
});

describe('samplePoints', () => {
  it('spreads a grid inside the box, inset from the edges', () => {
    const pts = samplePoints({ x: 100, y: 50, width: 206, height: 106 }, 3, 2, 3);
    expect(pts).toEqual([[103, 53], [203, 53], [303, 53], [103, 153], [203, 153], [303, 153]]);
  });
});

describe('isCovered', () => {
  const bounds = { x: 0, y: 0, width: 800, height: 600 };

  it("ignores the side panel's resize handle, which lies over the first pixels", () => {
    const host = document.createElement('div');
    const handle = document.createElement('div');
    expect(isCovered(bounds, host, (x) => (x < 5 ? handle : host))).toBe(false);
  });

  it('is false when every point hits the host or its children', () => {
    const host = document.createElement('div');
    const child = document.createElement('img');
    host.appendChild(child);
    expect(isCovered(bounds, host, (x) => (x < 400 ? host : child))).toBe(false);
  });

  it('is true when anything else is on top at any point', () => {
    const host = document.createElement('div');
    const menu = document.createElement('div');
    // A small dropdown near the bottom-left corner.
    expect(isCovered(bounds, host, (x, y) => (x < 120 && y > 480 ? menu : host))).toBe(true);
  });

  it('ignores points that hit nothing', () => {
    const host = document.createElement('div');
    expect(isCovered(bounds, host, () => null)).toBe(false);
  });
});

describe('overlaps', () => {
  const box = { x: 100, y: 100, width: 200, height: 100 };
  it('is true for shared area and false for touching or apart', () => {
    expect(overlaps(box, { left: 290, top: 190, right: 320, bottom: 220 })).toBe(true);
    expect(overlaps(box, { left: 300, top: 100, right: 350, bottom: 200 })).toBe(false);
    expect(overlaps(box, { left: 0, top: 0, right: 50, bottom: 50 })).toBe(false);
  });
});

describe('popupCovers and aboveNotices', () => {
  const page = { x: 700, y: 100, width: 400, height: 700 };
  const realFromPoint = document.elementFromPoint;
  afterEach(() => {
    document.body.innerHTML = '';
    document.elementFromPoint = realFromPoint;
  });

  function place(html: string, [x, y, width, height]: [number, number, number, number]) {
    document.body.innerHTML = html;
    const el = document.body.firstElementChild!;
    el.getBoundingClientRect = () => new DOMRect(x, y, width, height);
    document.elementFromPoint = () => el.firstElementChild ?? el;
    return el;
  }

  it('sees a small menu over the page, wherever it is', () => {
    place('<div class="bg-popover"><button>Copy</button></div>', [620, 240, 120, 40]);
    expect(popupCovers(page, document)).toBe(true);
  });

  it('ignores one beside the page, with no size, or under something else', () => {
    place('<div class="bg-popover"></div>', [500, 240, 190, 40]);
    expect(popupCovers(page, document)).toBe(false);
    place('<div class="bg-popover"></div>', [800, 240, 0, 0]);
    expect(popupCovers(page, document)).toBe(false);
    place('<div class="bg-popover"></div>', [800, 240, 100, 40]);
    document.elementFromPoint = () => document.body;
    expect(popupCovers(page, document)).toBe(false);
  });

  it('ends the page above a notice, unless that leaves too little of it', () => {
    place('<div data-notice class="bg-popover">Closed</div>', [736, 666, 348, 38]);
    expect(popupCovers(page, document)).toBe(false);
    expect(aboveNotices(page, document)).toEqual({ ...page, height: 558 });
    for (const top of [90, 207]) {
      place('<div data-notice>Closed</div>', [736, top, 348, 38]);
      expect(aboveNotices(page, document)).toBeNull();
    }
    place('<div data-notice>Closed</div>', [736, 208, 348, 38]);
    expect(aboveNotices(page, document)).toEqual({ ...page, height: 100 });
  });

  it('leaves the page alone for a notice beside it, or an empty stack', () => {
    place('<div data-notice></div>', [300, 666, 348, 38]);
    expect(aboveNotices(page, document)).toEqual(page);
    place('<div data-notice></div>', [736, 790, 348, 0]);
    expect(aboveNotices(page, document)).toEqual(page);
    // A page that is small by itself isn't squeezed.
    expect(aboveNotices({ ...page, height: 50 }, document)).toEqual({ ...page, height: 50 });
  });
});

describe('tooltipCovers', () => {
  const bounds = { x: 0, y: 100, width: 800, height: 500 };

  function tooltip(rect: { top: number; height: number }, hidden = false) {
    const tip = document.createElement('div');
    tip.setAttribute('role', 'tooltip');
    tip.hidden = hidden;
    tip.getBoundingClientRect = () => ({ left: 10, right: 110, top: rect.top, bottom: rect.top + rect.height, width: 100, height: rect.height, x: 10, y: rect.top, toJSON() {} });
    document.body.appendChild(tip);
    return tip;
  }

  it('sees a visible tooltip over the page, which the hit test misses', () => {
    const tip = tooltip({ top: 90, height: 24 });
    expect(tooltipCovers(bounds, document)).toBe(true);
    tip.remove();
  });

  it('ignores hidden tooltips and ones outside the page', () => {
    const hidden = tooltip({ top: 150, height: 24 }, true);
    const above = tooltip({ top: 40, height: 24 });
    expect(tooltipCovers(bounds, document)).toBe(false);
    hidden.remove();
    above.remove();
  });
});
