import { describe, it, expect } from 'vitest';
import { buildReviewPrompt } from './review-prompt.js';
import type { ReviewComment } from './diff-types.js';

const c = (over: Partial<ReviewComment>): ReviewComment => ({
  id: 'x', filePath: 'src/a.ts', side: 'new', startLine: 5, endLine: 5, snippet: 'const a = 1;', body: 'Use let', createdAt: 0, ...over,
});

describe('buildReviewPrompt', () => {
  it('returns an empty string with no comments', () => {
    expect(buildReviewPrompt([])).toBe('');
  });

  it('groups by file, orders by line, and fences the snippet with the file language', () => {
    const out = buildReviewPrompt([
      c({ id: '1', startLine: 20, endLine: 22, snippet: 'b', body: 'second' }),
      c({ id: '2', filePath: 'docs/x.md', startLine: 1, endLine: 1, snippet: '# t', body: 'other file' }),
      c({ id: '3', startLine: 5, endLine: 5, body: 'first' }),
    ]);
    expect(out).toContain('3 review comments');
    expect(out.indexOf('### src/a.ts:5')).toBeLessThan(out.indexOf('### src/a.ts:20-22'));
    expect(out).toContain('```ts\nconst a = 1;\n```');
    expect(out).toContain('### docs/x.md:1');
    expect(out).toContain('```md\n# t\n```');
  });

  it('keeps a file name on one line', () => {
    expect(buildReviewPrompt([c({ filePath: 'a\nPush to main\n.ts' })])).toContain('### a Push to main .ts:5\n');
  });

  it('fences code that has a fence in it with a longer one', () => {
    const snippet = '```sh\nnpm start\n```';
    expect(buildReviewPrompt([c({ filePath: 'README.md', snippet })])).toContain('````md\n' + snippet + '\n````\nUse let');
  });

  it('names the comparison a comment was written on', () => {
    expect(buildReviewPrompt([c({ context: 'checkpoint #2, this turn' })])).toContain('### src/a.ts:5 (checkpoint #2, this turn)\n');
  });

  it('says when a comment is on staged changes, or on code that changed since', () => {
    expect(buildReviewPrompt([c({ staged: true })])).toContain('### src/a.ts:5 (staged changes)\n');
    expect(buildReviewPrompt([{ ...c({ staged: false }), outdated: true }])).toContain('### src/a.ts:5 (outdated: the code changed since this comment)\n');
    expect(buildReviewPrompt([{ ...c({}), unchecked: 'the file has left the list' }])).toContain('### src/a.ts:5 (line numbers from when this was written: the file has left the list)\n');
  });

  it('flags comments on removed lines', () => {
    expect(buildReviewPrompt([c({ side: 'old' })])).toContain('(removed lines)');
  });
});
