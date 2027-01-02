import { fenceFor } from '../../shared/code-fence.js';
import { drawnLine } from '../../shared/drawn-text.js';
import type { ReviewComment } from './diff-types.js';

function fenceLang(filePath: string): string {
  const m = filePath.match(/\.([A-Za-z0-9]+)$/);
  return m ? m[1].toLowerCase() : '';
}

/** A comment as it is sent. `outdated`: its code changed since. `unchecked`:
 *  why its line numbers are those of when it was written. */
export type SentComment = ReviewComment & { outdated?: boolean; unchecked?: string };

/** Turn a batch of line comments into one prompt for the agent, grouped by
 *  file and ordered by line, GitHub-review style. */
export function buildReviewPrompt(comments: SentComment[]): string {
  if (comments.length === 0) return '';
  const byFile = new Map<string, typeof comments>();
  for (const c of comments) {
    const list = byFile.get(c.filePath) ?? [];
    list.push(c);
    byFile.set(c.filePath, list);
  }
  const parts: string[] = [
    `Please address the following ${comments.length === 1 ? 'review comment' : `${comments.length} review comments`} on the current changes.`,
  ];
  for (const [filePath, list] of byFile) {
    list.sort((a, b) => a.startLine - b.startLine);
    for (const c of list) {
      const where = c.startLine === c.endLine ? `${c.startLine}` : `${c.startLine}-${c.endLine}`;
      const sideNote = c.side === 'old' ? ' (removed lines)' : '';
      const ctxNote = c.context ? ` (${c.context})` : '';
      const stagedNote = c.staged ? ' (staged changes)' : '';
      const oldNote = c.outdated ? ' (outdated: the code changed since this comment)'
        : c.unchecked ? ` (line numbers from when this was written: ${c.unchecked})` : '';
      parts.push(`\n### ${drawnLine(`${filePath}:${where}${sideNote}${ctxNote}${stagedNote}${oldNote}`)}`);
      const fence = fenceFor(c.snippet);
      if (c.snippet.trim()) parts.push(`${fence}${fenceLang(filePath)}\n${c.snippet}\n${fence}`);
      parts.push(c.body.trim());
    }
  }
  return parts.join('\n');
}
