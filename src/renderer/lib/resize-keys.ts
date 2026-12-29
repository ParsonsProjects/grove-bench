/** How far one press of an arrow key moves a resize handle. */
const STEP_PX = 24;

/**
 * The width a key press on a resize handle (role="separator") asks for, or
 * null for a key it doesn't use. Left and Right move the handle the way they
 * point; Home and End go to the narrowest and the widest.
 *
 * `edge` is the side of the panel the handle is on.
 */
export function resizeByKey(key: string, width: number, { min, max, edge }: { min: number; max: number; edge: 'left' | 'right' }): number | null {
  const wider = edge === 'left' ? 'ArrowLeft' : 'ArrowRight';
  const narrower = edge === 'left' ? 'ArrowRight' : 'ArrowLeft';
  const to = key === wider ? width + STEP_PX
    : key === narrower ? width - STEP_PX
      : key === 'Home' ? min
        : key === 'End' ? max
          : null;
  return to === null ? null : Math.round(Math.min(max, Math.max(min, to)));
}
