import { describe, it, expect, afterEach, vi } from 'vitest';
import { viewportShiftX, keepInViewport, marginAboveBar, aboveBar, opensAbove, placeInPane } from './keep-in-viewport.js';

describe('viewportShiftX', () => {
  it('leaves an element that fits where it is', () => {
    expect(viewportShiftX({ left: 100, right: 484 }, 1440)).toBe(0);
  });

  it('moves one that runs past the right edge back inside the margin', () => {
    // 384px popover starting at 900 in a 1100px window: 184px over, plus 8.
    expect(viewportShiftX({ left: 900, right: 1284 }, 1100)).toBe(-192);
  });

  it('moves one that starts left of the window to the margin', () => {
    expect(viewportShiftX({ left: -20, right: 300 }, 1100)).toBe(28);
  });

  it('keeps the start of one wider than the window visible', () => {
    expect(viewportShiftX({ left: 300, right: 1300 }, 800)).toBe(-292);
  });
});

describe('keepInViewport', () => {
  afterEach(() => vi.restoreAllMocks());

  function popover(left: number, width: number) {
    const node = document.createElement('div');
    vi.spyOn(node, 'getBoundingClientRect').mockImplementation(() => {
      const shift = parseFloat(node.style.marginLeft || '0');
      return { left: left + shift, right: left + width + shift } as DOMRect;
    });
    return node;
  }

  it('nudges the node when it opens and again on resize', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1100);
    const node = popover(900, 384);
    const action = keepInViewport(node);
    expect(node.style.marginLeft).toBe('-192px');

    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1440);
    window.dispatchEvent(new Event('resize'));
    expect(node.style.marginLeft).toBe('');

    action.destroy();
  });

  it('moves a popover pinned by its right edge with margin-right', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1100);
    // Right-aligned under a button near the left edge: it runs 85px past it,
    // and margin-left does nothing to it.
    const node = document.createElement('div');
    vi.spyOn(node, 'getBoundingClientRect').mockImplementation(() => {
      const shift = -parseFloat(node.style.marginRight || '0');
      return { left: -85 + shift, right: 203 + shift } as DOMRect;
    });
    const action = keepInViewport(node);
    expect(node.style.marginLeft).toBe('');
    expect(node.style.marginRight).toBe('-93px');
    expect(node.getBoundingClientRect().left).toBe(8);
    action.destroy();
  });
});

describe('marginAboveBar', () => {
  it('makes up the distance from the bar to the anchor, plus the gap', () => {
    // A two-line stack starting 8px into a bar at 748.
    expect(marginAboveBar(756, 748)).toBe(16);
    // A one-line chip starting 18px in.
    expect(marginAboveBar(766, 748, 8)).toBe(26);
  });

  it('never pulls a popover down into the bar', () => {
    expect(marginAboveBar(700, 748)).toBe(8);
  });
});

describe('aboveBar', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  /** A popover in an anchor in a bar. jsdom has no layout, so the tops and
   *  the popover's offsetParent (its anchor) are stubbed. */
  function popoverIn(barTop: number, anchorTop: number, { marked = true } = {}) {
    const bar = document.createElement('div');
    if (marked) bar.setAttribute('data-status-bar', '');
    const anchor = document.createElement('div');
    const node = document.createElement('div');
    anchor.append(node);
    bar.append(anchor);
    document.body.append(bar);
    vi.spyOn(bar, 'getBoundingClientRect').mockImplementation(() => ({ top: barTop }) as DOMRect);
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => ({ top: anchorTop }) as DOMRect);
    Object.defineProperty(node, 'offsetParent', { get: () => anchor });
    return { bar, node };
  }

  it("lifts the popover clear of the bar's top edge", () => {
    const { node } = popoverIn(748, 766);
    const action = aboveBar(node);
    expect(node.style.marginBottom).toBe('26px');
    action.destroy();
  });

  it('measures again when the window is resized', () => {
    const { bar, node } = popoverIn(748, 766);
    const action = aboveBar(node);
    vi.spyOn(bar, 'getBoundingClientRect').mockImplementation(() => ({ top: 760 }) as DOMRect);
    window.dispatchEvent(new Event('resize'));
    expect(node.style.marginBottom).toBe('14px');
    action.destroy();
  });

  it('leaves a popover outside the status bar alone', () => {
    const { node } = popoverIn(748, 766, { marked: false });
    aboveBar(node).destroy();
    expect(node.style.marginBottom).toBe('');
  });
});

describe('opensAbove', () => {
  const area = { top: 64, bottom: 800 };

  it('opens below when it fits there', () => {
    expect(opensAbove(200, { top: 520, bottom: 560 }, area)).toBe(false);
  });

  it("opens above when it doesn't fit below but does above", () => {
    // 232px below the anchor, less the gap; 448px above it.
    expect(opensAbove(260, { top: 520, bottom: 560 }, area)).toBe(true);
  });

  it('stays below when it fits neither way, where the pane can scroll to it', () => {
    expect(opensAbove(500, { top: 520, bottom: 560 }, area)).toBe(false);
  });
});

describe('placeInPane', () => {
  let action: { destroy(): void } | null = null;
  afterEach(() => {
    action?.destroy();
    action = null;
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  /** A popover in an anchor in a scrolling pane (64 to 800 down, 300 to
   *  1200 across). jsdom has no layout, so the rects, the popover's height
   *  and its offsetParent (its anchor) are stubbed. Its left edge moves with
   *  its margin-left, as it would. */
  function popoverIn(anchor: { top: number; bottom: number }, size: { height: number; left?: number; width?: number }) {
    const pane = document.createElement('div');
    pane.style.overflowY = 'auto';
    const anchorEl = document.createElement('div');
    const node = document.createElement('div');
    anchorEl.append(node);
    pane.append(anchorEl);
    document.body.append(pane);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1200);
    vi.spyOn(pane, 'getBoundingClientRect').mockImplementation(() => ({ top: 64, bottom: 800, left: 300, right: 1200 }) as DOMRect);
    vi.spyOn(anchorEl, 'getBoundingClientRect').mockImplementation(() => anchor as DOMRect);
    vi.spyOn(node, 'getBoundingClientRect').mockImplementation(() => {
      const left = (size.left ?? 400) + parseFloat(node.style.marginLeft || '0');
      return { left, right: left + (size.width ?? 300) } as DOMRect;
    });
    Object.defineProperty(node, 'offsetParent', { get: () => anchorEl });
    Object.defineProperty(node, 'offsetHeight', { get: () => size.height });
    return { pane, node, size };
  }

  it('leaves a popover that fits below where it is', () => {
    const { node } = popoverIn({ top: 520, bottom: 560 }, { height: 200 });
    action = placeInPane(node);
    expect(node.style.bottom).toBe('');
    expect(node.style.marginLeft).toBe('');
  });

  it('opens one that only fits above its anchor there', () => {
    const { node } = popoverIn({ top: 520, bottom: 560 }, { height: 260 });
    action = placeInPane(node);
    expect(node.style.bottom).toBe('100%');
    expect(node.style.top).toBe('auto');
    expect(node.style.marginBottom).toBe('8px');
  });

  it('moves one that grows too tall for above back below, and not up again', () => {
    const { node, size } = popoverIn({ top: 520, bottom: 560 }, { height: 260 });
    action = placeInPane(node);
    size.height = 480;
    window.dispatchEvent(new Event('resize'));
    expect(node.style.bottom).toBe('');
    size.height = 260;
    window.dispatchEvent(new Event('resize'));
    expect(node.style.bottom).toBe('');
  });

  it('keeps one inside the pane sideways, no wider than it', () => {
    // 600px wide from 800: 200px past the pane's right edge, plus the gap.
    const { node } = popoverIn({ top: 520, bottom: 560 }, { height: 200, left: 800, width: 600 });
    action = placeInPane(node);
    expect(node.style.marginLeft).toBe('-208px');
    expect(node.style.maxWidth).toBe('884px');
  });
});
