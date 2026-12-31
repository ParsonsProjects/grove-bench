/** How far to move an element sideways so it sits inside the window with
 *  `margin` px to spare on each side. Negative moves it left. One too wide
 *  to fit lines up with the left margin, so its start stays readable. */
export function viewportShiftX(rect: { left: number; right: number }, viewportWidth: number, margin = 8): number {
  if (rect.right > viewportWidth - margin) {
    return Math.max(viewportWidth - margin - rect.right, margin - rect.left);
  }
  if (rect.left < margin) return margin - rect.left;
  return 0;
}

/** Svelte action for a popover anchored to something in a bar: nudges it
 *  sideways (via margin-left) when it would run past the window edge, and
 *  again when the window is resized while it is open. A popover pinned by
 *  its right edge (right-0, a right-aligned one) doesn't move for
 *  margin-left, so it gets margin-right instead. */
export function keepInViewport(node: HTMLElement, margin = 8) {
  const place = () => {
    // Measure from where the layout puts it, not from the last nudge.
    node.style.marginLeft = '';
    node.style.marginRight = '';
    const before = node.getBoundingClientRect();
    const shift = viewportShiftX(before, window.innerWidth, margin);
    if (shift === 0) return;
    node.style.marginLeft = `${shift}px`;
    if (node.getBoundingClientRect().left === before.left) {
      node.style.marginLeft = '';
      node.style.marginRight = `${-shift}px`;
    }
  };
  place();
  window.addEventListener('resize', place);
  return {
    destroy() {
      window.removeEventListener('resize', place);
    },
  };
}

/** The bottom margin that puts a popover `gap` px above the bar it opens
 *  from. It opens above its anchor (bottom: 100%), which sits some way down
 *  inside the bar, so the margin makes up the difference. */
export function marginAboveBar(anchorTop: number, barTop: number, gap = 8): number {
  return Math.max(0, anchorTop - barTop) + gap;
}

/** Svelte action for a popover that opens above the status bar (marked
 *  data-status-bar): lifts it `gap` px clear of the bar's top edge, however
 *  tall the chip it opens from. Measured from its anchor, so a transition on
 *  the popover itself doesn't skew it. Left alone outside such a bar. */
export function aboveBar(node: HTMLElement, gap = 8) {
  const place = () => {
    const bar = node.closest<HTMLElement>('[data-status-bar]');
    const anchor = node.offsetParent;
    if (!bar || !anchor || !bar.contains(anchor)) return;
    const margin = marginAboveBar(anchor.getBoundingClientRect().top, bar.getBoundingClientRect().top, gap);
    node.style.marginBottom = `${margin}px`;
  };
  place();
  window.addEventListener('resize', place);
  return {
    destroy() {
      window.removeEventListener('resize', place);
    },
  };
}

/** Svelte action for a popover above or below its anchor: no taller than the
 *  room it has on that side, however small the window or high its zoom. A
 *  lower height limit of its own stays. Something in it, or it, has to
 *  scroll. Goes after aboveBar, which moves it. */
export function fitHeight(node: HTMLElement, { side, margin = 8 }: { side: 'above' | 'below'; margin?: number }) {
  const place = () => {
    node.style.maxHeight = '';
    const own = parseFloat(getComputedStyle(node).maxHeight);
    const rect = node.getBoundingClientRect();
    const room = side === 'below' ? window.innerHeight - margin - rect.top : rect.bottom - margin;
    node.style.maxHeight = `${Number.isNaN(own) ? room : Math.min(own, room)}px`;
  };
  place();
  window.addEventListener('resize', place);
  return {
    destroy() {
      window.removeEventListener('resize', place);
    },
  };
}
