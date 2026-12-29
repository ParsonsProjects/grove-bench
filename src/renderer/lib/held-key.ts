/**
 * A key press often moves the keyboard: to the next row's button once one is
 * deleted, to a menu's first item, to a thread's message box. A key held a
 * little too long repeats, and each repeat would press what it moved to:
 * delete the next row too, or send a draft. So a repeated Enter or Space only
 * reaches what the press began on, and a button or link takes one press of
 * Enter, however long it is held.
 *
 * Call once, before anything else listens for keys. Returns what undoes it.
 */
export function guardHeldKeys(): () => void {
  let began: EventTarget | null = null;

  const onKeydown = (e: KeyboardEvent) => {
    if (!e.repeat) {
      began = e.target;
      return;
    }
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const pressesAgain = e.key === 'Enter' && e.target instanceof Element && !!e.target.closest('button, a[href]');
    if (e.target === began && !pressesAgain) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  window.addEventListener('keydown', onKeydown, true);
  return () => window.removeEventListener('keydown', onKeydown, true);
}
