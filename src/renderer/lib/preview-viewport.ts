/**
 * Placing your Preview page. The page is a native view drawn above Grove's
 * HTML, so the panel tells the main process where its content area is and
 * hides the page whenever a Grove menu, dialog or popup overlaps that area.
 */
import type { PreviewBounds } from '../../shared/types.js';

/** Whole CSS pixels, or null for an empty or collapsed box. */
export function toBounds(rect: { left: number; top: number; width: number; height: number }): PreviewBounds | null {
  const width = Math.round(rect.width);
  const height = Math.round(rect.height);
  if (width <= 0 || height <= 0) return null;
  return { x: Math.round(rect.left), y: Math.round(rect.top), width, height };
}

export function sameBounds(a: PreviewBounds | null, b: PreviewBounds | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** A grid of points across the box, inset from the edges so borders and
 *  neighbouring elements don't count. The side panel's resize handle
 *  (SideDock) reaches 4px over the page's left edge, hence 5. */
export function samplePoints(bounds: PreviewBounds, cols = 8, rows = 6, inset = 5): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  const w = Math.max(0, bounds.width - inset * 2);
  const h = Math.max(0, bounds.height - inset * 2);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = bounds.x + inset + (cols === 1 ? w / 2 : (w * c) / (cols - 1));
      const y = bounds.y + inset + (rows === 1 ? h / 2 : (h * r) / (rows - 1));
      points.push([Math.round(x), Math.round(y)]);
    }
  }
  return points;
}

/**
 * True when something other than `host` (or its children) is on top anywhere
 * on the sampled grid: a dropdown, dialog, popover or toast drawn over the
 * content area. Elements with pointer-events: none aren't hit and don't count.
 */
export function isCovered(
  bounds: PreviewBounds,
  host: Element,
  hitTest: (x: number, y: number) => Element | null,
): boolean {
  for (const [x, y] of samplePoints(bounds)) {
    const el = hitTest(x, y);
    if (el && el !== host && !host.contains(el)) return true;
  }
  return false;
}

/** What the app's menus, popovers and lists are drawn on (the kit's menuPanel
 *  and Select). Notices have it too, but the page makes room for those. */
const FLOATING = '.bg-popover';

/**
 * True when a menu or popover lies over the box. Small ones fall between
 * isCovered's points, so this asks at points of their own.
 */
export function popupCovers(bounds: PreviewBounds, doc: Document): boolean {
  for (const el of Array.from(doc.querySelectorAll(FLOATING))) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || !overlaps(bounds, r) || el.closest('[data-notice]')) continue;
    const x = Math.max(bounds.x, r.left);
    const y = Math.max(bounds.y, r.top);
    const shared = {
      x, y, width: Math.min(bounds.x + bounds.width, r.right) - x, height: Math.min(bounds.y + bounds.height, r.bottom) - y,
    };
    // Cut off by what it is in, or in a hidden thread, it isn't on top anywhere.
    if (samplePoints(shared, 3, 3, 2).some(([px, py]) => el.contains(doc.elementFromPoint(px, py)))) return true;
  }
  return false;
}

const NOTICE_GAP = 8;
/** The least of the page worth showing beside a notice, in pixels. */
const LEAST_HEIGHT = 100;

/**
 * The box with its bottom above any notice (`data-notice`) in it. A notice
 * comes by itself, so the page makes room for it and stays usable: hiding it
 * would take the keyboard from someone typing in it. Null when that leaves too
 * little of the page to use (a small window, a stack of notices).
 */
export function aboveNotices(box: PreviewBounds, doc: Document): PreviewBounds | null {
  let bottom = box.y + box.height;
  for (const el of Array.from(doc.querySelectorAll('[data-notice]'))) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && overlaps(box, r)) bottom = Math.min(bottom, Math.floor(r.top) - NOTICE_GAP);
  }
  const height = bottom - box.y;
  return height < Math.min(box.height, LEAST_HEIGHT) ? null : { ...box, height };
}

/** True when two boxes share any area. */
export function overlaps(a: PreviewBounds, b: { left: number; top: number; right: number; bottom: number }): boolean {
  return b.left < a.x + a.width && b.right > a.x && b.top < a.y + a.height && b.bottom > a.y;
}

/**
 * True when a visible tooltip overlaps the box. Tooltips use
 * pointer-events: none, so the hit test in isCovered can't see them, but they
 * would still be drawn behind the page.
 */
export function tooltipCovers(bounds: PreviewBounds, doc: Document): boolean {
  for (const el of Array.from(doc.querySelectorAll('[role="tooltip"]'))) {
    if ((el as HTMLElement).hidden) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && overlaps(bounds, r)) return true;
  }
  return false;
}
