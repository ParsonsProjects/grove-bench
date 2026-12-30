/** What the command palette (Ctrl+K) lists. */

/** The palette's headings, in the order it shows them. */
export const COMMAND_GROUPS = ['This thread', 'Agent', 'Git', 'Go to', 'App'] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];

export interface Command {
  /** Stays the same between runs of the app: recent commands are kept by it. */
  id: string;
  /** "Rename thread…": an ellipsis when it asks for more before it acts. */
  label: string;
  group: CommandGroup;
  /** Other words people might type for it. */
  keywords?: string;
  /** The project it is about, when there is more than one. */
  project?: string;
  /** Its own keys, as the help page writes them: "Ctrl+N". */
  shortcut?: string;
  /** Already so: the mode the thread is in, say. */
  current?: boolean;
  destructive?: boolean;
  /** It ends something, or changes what the agent may do without asking:
   *  with nothing typed, being at the top of Recent isn't enough for Enter
   *  to run it. */
  careful?: boolean;
  /** Called once the palette has closed and given the keyboard back to what
   *  had it, so a dialog this opens returns it there. */
  run: () => void;
}
