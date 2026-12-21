import { describe, it, expect } from 'vitest';
import { reviewRequestGroups } from './review-requests.js';
import type { OpenPrSummary } from '../../shared/types.js';

const pr = (number: number, headRefName: string, extra: Partial<OpenPrSummary> = {}): OpenPrSummary => ({
  number, title: `PR ${number}`, headRefName, author: 'sam', isDraft: false, isCrossRepository: false, url: '', ...extra,
});

describe('reviewRequestGroups()', () => {
  it("lists each project's requests in the sidebar's project order", () => {
    const groups = reviewRequestGroups(
      { '/b': [pr(2, 'b2')], '/a': [pr(1, 'a1')] },
      ['/a', '/b'],
      [],
    );
    expect(groups.map((g) => [g.repoPath, g.prs.map((p) => p.number)])).toEqual([['/a', [1]], ['/b', [2]]]);
  });

  it('leaves out a PR with a thread on its branch in that project, but not in another', () => {
    const groups = reviewRequestGroups(
      { '/a': [pr(1, 'feat'), pr(3, 'other')], '/b': [pr(2, 'feat')] },
      ['/a', '/b'],
      [{ repoPath: '/a', branch: 'feat' }],
    );
    expect(groups.map((g) => g.prs.map((p) => p.number))).toEqual([[3], [2]]);
  });

  it('counts fork PRs instead of listing them, and keeps a project with only forks', () => {
    const groups = reviewRequestGroups(
      { '/a': [pr(1, 'patch-1', { isCrossRepository: true })] },
      ['/a'],
      [],
    );
    expect(groups).toEqual([{ repoPath: '/a', prs: [], forks: 1 }]);
  });

  it('drops projects with nothing to show and projects no longer added', () => {
    const groups = reviewRequestGroups(
      { '/a': [pr(1, 'feat')], '/gone': [pr(2, 'x')], '/empty': [] },
      ['/a', '/empty'],
      [{ repoPath: '/a', branch: 'feat' }],
    );
    expect(groups).toEqual([]);
  });
});
