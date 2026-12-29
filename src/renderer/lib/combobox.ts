/** The id of an option in a list driven from a text box, for the box's
 *  aria-activedescendant. */
export function optionId(listId: string, index: number): string {
  return `${listId}-${index}`;
}

/** What a text box over a list of choices tells a screen reader while the
 *  list is open. Without the list it is an ordinary text box. */
export function comboboxAria(open: boolean, listId: string, activeId: string | undefined) {
  if (!open) return {};
  return {
    role: 'combobox',
    'aria-expanded': true,
    'aria-autocomplete': 'list',
    'aria-controls': listId,
    'aria-activedescendant': activeId,
  } as const;
}
