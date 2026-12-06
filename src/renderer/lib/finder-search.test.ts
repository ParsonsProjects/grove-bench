import { describe, it, expect } from 'vitest';
import { createFinderIndex, detailLine, finderSearch, focusOnMatch, queryWords, type FinderEntry } from './finder-search.js';

function entry(id: string, fields: Partial<FinderEntry> = {}): FinderEntry {
  return { id, name: id, branch: '', repoName: 'web', repoPath: '/web', firstPrompt: '', goal: '', pr: '', ...fields };
}

const ids = (entries: FinderEntry[]) => entries.map((e) => e.id);

describe('queryWords', () => {
  it('splits on whitespace, lowercased, each word once', () => {
    expect(queryWords('  Login  bug login\tFORM ')).toEqual(['login', 'bug', 'form']);
    expect(queryWords('   ')).toEqual([]);
  });
});

describe('finderSearch', () => {
  const entries = [
    entry('branch-only', { name: 'fix/login-form' }),
    entry('prompt', { name: 'Auth cleanup', branch: 'grove/7f3a', firstPrompt: 'Fix the bug where the login form crashes when the password is empty' }),
    entry('api', { name: 'grove/91bc', repoName: 'api', firstPrompt: 'Add rate limiting and write tests for the parser' }),
    entry('parser', { name: 'Parser rewrite', branch: 'feat/parser', repoName: 'api', firstPrompt: 'Rewrite the config parser' }),
  ];
  const fuse = createFinderIndex(entries);

  it('finds words in any order', () => {
    expect(ids(finderSearch(fuse, 'login bug'))).toEqual(['prompt']);
    expect(ids(finderSearch(fuse, 'bug login'))).toEqual(['prompt']);
    expect(ids(finderSearch(fuse, 'password empty'))).toEqual(['prompt']);
  });

  it('matches each word in any field, so a project name narrows a search', () => {
    expect(ids(finderSearch(fuse, 'api parser'))).toEqual(['parser', 'api']);
    expect(ids(finderSearch(fuse, 'web parser'))).toEqual([]);
  });

  it('needs every word to match somewhere', () => {
    expect(finderSearch(fuse, 'login zzqq')).toEqual([]);
  });

  it("searches a named thread's branch", () => {
    expect(ids(finderSearch(fuse, '7f3a'))).toEqual(['prompt']);
  });

  it('does not count a branch twice, so matches in the first prompt and goal outrank it', () => {
    const tie = createFinderIndex([
      entry('branch', { name: 'fix/websocket' }),
      entry('both', { name: 'Reconnect', firstPrompt: 'the websocket drops', goal: 'Make the websocket reconnect' }),
    ]);
    expect(ids(finderSearch(tie, 'websocket'))).toEqual(['both', 'branch']);
  });

  it('searches goals and pull requests', () => {
    const more = createFinderIndex([
      entry('goal', { goal: 'Speed up the board' }),
      entry('pr', { pr: '#482 Retry failed uploads' }),
    ]);
    expect(ids(finderSearch(more, 'board speed'))).toEqual(['goal']);
    expect(ids(finderSearch(more, '#482'))).toEqual(['pr']);
    expect(ids(finderSearch(more, 'uploads retry'))).toEqual(['pr']);
  });

  it('returns nothing for a blank query', () => {
    expect(finderSearch(fuse, '  ')).toEqual([]);
  });
});

describe('detailLine', () => {
  const e = entry('x', { firstPrompt: 'Fix the flaky tests', goal: 'Make CI green again', pr: '#12 Stabilise CI' });

  it('shows the first prompt by default', () => {
    expect(detailLine(e, '')).toEqual({ label: null, text: 'Fix the flaky tests' });
    expect(detailLine(e, 'nothing')).toEqual({ label: null, text: 'Fix the flaky tests' });
  });

  it('shows the field holding the most query words', () => {
    expect(detailLine(e, 'green ci')).toEqual({ label: 'Goal', text: 'Make CI green again' });
    expect(detailLine(e, 'stabilise')).toEqual({ label: 'PR', text: '#12 Stabilise CI' });
  });

  it('prefers the first prompt on a tie', () => {
    expect(detailLine(e, 'the')).toEqual({ label: null, text: 'Fix the flaky tests' });
  });

  it('is null with nothing to show', () => {
    expect(detailLine(entry('y'), '')).toBeNull();
    expect(detailLine(entry('y', { goal: 'A goal' }), 'other')).toBeNull();
  });
});

describe('focusOnMatch', () => {
  const text = 'Please look at the sidebar component and then refactor the websocket reconnect logic';

  it('leaves text whose first match shows anyway', () => {
    expect(focusOnMatch(text, 'sidebar')).toBe(text);
    expect(focusOnMatch(text, '')).toBe(text);
    expect(focusOnMatch(text, 'nothing')).toBe(text);
  });

  it('cuts the start at a word so a late match shows', () => {
    expect(focusOnMatch(text, 'websocket')).toBe('…refactor the websocket reconnect logic');
  });

  it('keeps the earliest of several words in view', () => {
    expect(focusOnMatch(text, 'reconnect sidebar')).toBe(text);
  });
});
