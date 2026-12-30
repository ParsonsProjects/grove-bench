import { describe, it, expect } from 'vitest';
import { openingScope, otherTabHint, scopeWith } from './changes-tabs.js';
import type { ChangedFile, GitStatusResult } from '../../shared/types.js';

const status = (over: Partial<GitStatusResult>): GitStatusResult => ({ entries: [], ...over });

describe('openingScope', () => {
  it('is the tab with something in it', () => {
    expect(openingScope(status({ committed: 2, uncommitted: 0 }), false)).toBe('branch');
    expect(openingScope(status({ committed: 0, uncommitted: 1 }), true)).toBe('working');
  });

  it('is Committed with an open pull request when both have, else Uncommitted', () => {
    expect(openingScope(status({ committed: 2, uncommitted: 1 }), true)).toBe('branch');
    expect(openingScope(status({ committed: 2, uncommitted: 1 }), false)).toBe('working');
  });

  it('is Uncommitted when neither has, with no base to compare with, and during a merge or rebase', () => {
    expect(openingScope(status({ committed: 0, uncommitted: 0 }), true)).toBe('working');
    expect(openingScope(status({ uncommitted: 0 }), true)).toBe('working');
    expect(openingScope(status({ committed: 2, uncommitted: 0, operation: { kind: 'merge' } }), true)).toBe('working');
  });
});

describe('scopeWith', () => {
  const changed: ChangedFile[] = [
    { filePath: 'src/done.ts', committed: true },
    { filePath: 'src/edited.ts', uncommitted: true },
    { filePath: 'src/both.ts', committed: true, uncommitted: true },
    { filePath: 'src/new-name.ts', origPath: 'src/old-name.ts', committed: true, uncommitted: true },
  ];
  const tab = (path: string, first: 'branch' | 'working' = 'working') => scopeWith(status({ changed }), path, first);

  it('is the tab that lists the file, as Windows compares paths', () => {
    expect(tab('src/done.ts')).toBe('branch');
    expect(tab('SRC\\Edited.ts', 'branch')).toBe('working');
    expect(tab('src/other.ts')).toBeNull();
    expect(scopeWith(status({}), 'src/done.ts', 'branch')).toBeNull();
  });

  it('is the one asked for first when both do', () => {
    expect(tab('src/both.ts')).toBe('working');
    expect(tab('src/both.ts', 'branch')).toBe('branch');
  });

  it('is Committed for the name a file had before an uncommitted rename', () => {
    expect(tab('src/old-name.ts')).toBe('branch');
    expect(tab('src/new-name.ts')).toBe('working');
  });
});

it('otherTabHint names the other tab when it has files', () => {
  expect(otherTabHint(status({ committed: 1, uncommitted: 0 }), 'working')).toBe('1 file is in Committed');
  expect(otherTabHint(status({ committed: 0, uncommitted: 3 }), 'branch')).toBe('3 files are in Uncommitted');
  expect(otherTabHint(status({ uncommitted: 0 }), 'working')).toBeUndefined();
});
