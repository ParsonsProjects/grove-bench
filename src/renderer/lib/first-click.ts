/** `action` for a button that ends or removes its row, but not on the second
 *  of two quick clicks: by then the next row has moved up under the pointer,
 *  and it would end that one too. Keys count as a first click. */
export function firstClick(action: () => void): (e: MouseEvent) => void {
  return (e) => { if (e.detail <= 1) action(); };
}
