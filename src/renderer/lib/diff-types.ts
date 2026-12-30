/**
 * Diff view types shared between DiffView.svelte and plain .ts modules
 * (e.g. diff-highlight). Defined here rather than in DiffView.svelte's module
 * script because `tsc --noEmit` and ESLint resolve `*.svelte` to an ambient
 * module with only a default export: a named import from a .svelte file fails
 * in tsc, and reads as any in ESLint.
 */

export interface HunkRange {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

/** A run of hidden lines between (or around) hunks that the user can reveal.
 *  Positions are new-side line numbers (inclusive); `oldOffset` maps a new
 *  line number to the old side (old = new + oldOffset) inside the gap.
 *  `toNew` is Infinity below the last hunk until the file has been read. */
export interface ContextGap {
  id: string;
  fromNew: number;
  toNew: number;
  oldOffset: number;
}

export interface DiffLine {
  type: 'add' | 'del' | 'context' | 'hunk' | 'header' | 'expander';
  text: string;
  /** Legacy single line number: new-side for add/context, old-side for del. */
  lineNum?: number;
  oldLineNum?: number;
  newLineNum?: number;
  /** Parsed `@@ -a,b +c,d @@` range on hunk rows. */
  hunk?: HunkRange;
  /** Hidden-line gap on expander rows. */
  gap?: ContextGap;
  /** The file's last line, with no newline after it. */
  noNewline?: true;
  /** From a replacement shown as its old text, then its new: where a line
   *  sits says nothing about which line it became, so it's never paired
   *  with one for word marks. */
  unpaired?: true;
}

export interface SideBySideRow {
  type: 'context' | 'change' | 'hunk' | 'expander';
  left?: { lineNum?: number; text: string };
  right?: { lineNum?: number; text: string };
  hunkText?: string;
  gap?: ContextGap;
  /** Intraline ranges (char offsets into text) that changed, per side. */
  leftRanges?: [number, number][];
  rightRanges?: [number, number][];
}

/** A range of lines on one side of a file's diff. */
export interface CommentAnchor { side: 'old' | 'new'; startLine: number; endLine: number }

/** The lines a comment is on, and what they said (lib/comment-lines.ts), to
 *  find them again when the diff changes. */
export interface CommentLines extends CommentAnchor {
  /** Captured when the comment was started, so the prompt still makes sense
   *  if the file changes underneath. */
  snippet: string;
  /** The same text was elsewhere in the diff too, so finding it on another
   *  line later says nothing about where these lines went. */
  repeated?: boolean;
  /** What was around them. Absent on a comment saved before this was kept. */
  around?: CommentSurroundings;
}

/** What tells a comment's lines from others that say the same. */
export interface CommentSurroundings {
  /** The nearest line above, and below, that says where it is. */
  above?: Landmark;
  below?: Landmark;
  /** The old number of the first of its own lines that is unchanged. */
  old?: number;
  /** Added at the very end of the file. */
  atEnd?: boolean;
}

/** A line known again by its text, unless that is only a bracket or blank, or
 *  by its old number, if it is unchanged. */
export interface Landmark { text?: string; old?: number }

/** A review comment on lines of a file in the diff. `side` says which line
 *  numbering `startLine`/`endLine` use. */
export interface ReviewComment extends CommentLines {
  id: string;
  filePath: string;
  body: string;
  createdAt: number;
  /** Which comparison the comment was written against (e.g. "checkpoint #3,
   *  this turn"). Absent for the uncommitted working tree. */
  context?: string;
  /** Written on the file's staged part, or not. Absent on a comment saved
   *  before this was kept. */
  staged?: boolean;
}

/** An open comment box: a new comment, or a change to one (`commentId`). */
export interface ReviewDraft extends Omit<ReviewComment, 'createdAt'> {
  commentId?: string;
}

/** Where a comment's lines are in the diff now: on these lines, changed so
 *  they can't be found, or not among the lines the diff shows. */
export type CommentPlace = { at: 'here'; startLine: number; endLine: number } | { at: 'changed' } | { at: 'hidden' };

/** A comment or an open box, with where its lines are now. */
export interface Placed<T> { item: T; place: CommentPlace }

/** What can be done with a comment and the box it's written in. */
export interface CommentActions {
  type: (draft: ReviewDraft, body: string) => void;
  save: (draft: ReviewDraft) => void;
  cancel: (draft: ReviewDraft) => void;
  edit: (comment: ReviewComment) => void;
  remove: (comment: ReviewComment) => void;
}
