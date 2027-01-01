import { describe, it, expect } from 'vitest';
import { reviewRequestGroups, type ReviewThread } from './review-requests.js';
import type { ReviewRequest } from '../../shared/types.js';

const pr = (number: number, headRefName: string, extra: Partial<ReviewRequest> = {}): ReviewRequest => ({
  number, title: `PR ${number}`, headRefName, author: 'sam', isDraft: false, isCrossRepository: false, url: '', ...extra,
});
const thread = (id: string, repoPath: string, branch: string, open: boolean): ReviewThread => ({ id, repoPath, branch, open });
const numbers = (groups: ReturnType<typeof reviewRequestGroups>) => groups.map((g) => g.rows.map((r) => r.pr.number));

describe('reviewRequestGroups()', () => {
  it("lists each project's requests in the sidebar's project order, ready to review", () => {
    const groups = reviewRequestGroups({ '/b': [pr(2, 'b2')], '/a': [pr(1, 'a1')] }, ['/a', '/b'], []);
    expect(groups.map((g) => g.repoPath)).toEqual(['/a', '/b']);
    expect(groups[0].rows).toEqual([{ pr: pr(1, 'a1'), hold: null }]);
  });

  it('leaves out a PR with an open thread on its branch in that project, but not in another', () => {
    const groups = reviewRequestGroups(
      { '/a': [pr(1, 'feat'), pr(3, 'other')], '/b': [pr(2, 'feat')] },
      ['/a', '/b'],
      [thread('s1', '/a', 'feat', true)],
    );
    expect(numbers(groups)).toEqual([[3], [2]]);
  });

  it('keeps a PR whose branch a closed thread holds, pointing at that thread', () => {
    const groups = reviewRequestGroups(
      { '/a': [pr(1, 'feat', { checkedOutAt: '/wt/s1' })] },
      ['/a'],
      [thread('s1', '/a', 'feat', false)],
    );
    expect(groups[0].rows[0].hold).toEqual({ kind: 'thread', sessionId: 's1' });
  });

  it("offers to review a branch a closed thread in the project folder was once on", () => {
    const groups = reviewRequestGroups({ '/a': [pr(1, 'feat')] }, ['/a'], [{ ...thread('s1', '/a', 'feat', false), direct: true }]);
    expect(groups[0].rows[0].hold).toBeNull();
  });

  it('says where a branch is checked out when no thread of the project holds it', () => {
    const groups = reviewRequestGroups(
      { 'C:/dev/a': [pr(1, 'feat', { checkedOutAt: 'C:\\dev\\a\\' }), pr(2, 'x', { checkedOutAt: 'D:/elsewhere' })] },
      ['C:/dev/a'],
      [],
    );
    expect(groups[0].rows.map((r) => r.hold)).toEqual([
      { kind: 'checkedOut', at: 'C:\\dev\\a\\', projectFolder: true },
      { kind: 'checkedOut', at: 'D:/elsewhere', projectFolder: false },
    ]);
  });

  it('counts fork PRs instead of listing them, and keeps a project with only forks', () => {
    const groups = reviewRequestGroups({ '/a': [pr(1, 'patch-1', { isCrossRepository: true })] }, ['/a'], []);
    expect(groups).toEqual([{ repoPath: '/a', rows: [], forks: 1 }]);
  });

  it('drops projects with nothing to show and projects no longer added', () => {
    const groups = reviewRequestGroups(
      { '/a': [pr(1, 'feat')], '/gone': [pr(2, 'x')], '/empty': [] },
      ['/a', '/empty'],
      [thread('s1', '/a', 'feat', true)],
    );
    expect(groups).toEqual([]);
  });
});
