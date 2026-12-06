import { describe, it, expect } from 'vitest';
import { findChangedFile } from './changed-file.js';
import type { GitStatusEntry } from '../../shared/types.js';

const entry = (filePath: string, staged = false): GitStatusEntry => ({ filePath, status: 'modified', staged });

describe('findChangedFile', () => {
  const entries = [entry('app.ts'), entry('src/app.ts'), entry('src/lib/util.ts')];

  it('finds a file from a full Windows path in the worktree', () => {
    expect(findChangedFile(entries, 'C:\\Users\\me\\.grove\\wt\\ab12\\src\\lib\\util.ts')?.filePath).toBe('src/lib/util.ts');
  });

  it('takes the longest path that fits, not a shorter one that ends it too', () => {
    expect(findChangedFile(entries, 'C:\\wt\\ab12\\src\\app.ts')?.filePath).toBe('src/app.ts');
    expect(findChangedFile(entries, 'C:\\wt\\ab12\\app.ts')?.filePath).toBe('app.ts');
  });

  it('matches a relative path, and ignores case as Windows does', () => {
    expect(findChangedFile(entries, 'SRC/App.ts')?.filePath).toBe('src/app.ts');
  });

  it('only matches whole folder names', () => {
    expect(findChangedFile([entry('app.ts')], 'C:\\wt\\myapp.ts')).toBeNull();
  });

  it('prefers the unstaged copy of a file that is in both', () => {
    const both = [entry('src/app.ts', true), entry('src/app.ts', false)];
    expect(findChangedFile(both, 'src/app.ts')?.staged).toBe(false);
    expect(findChangedFile([...both].reverse(), 'src/app.ts')?.staged).toBe(false);
  });

  it('gives null when the file has no changes', () => {
    expect(findChangedFile(entries, 'C:\\wt\\README.md')).toBeNull();
    expect(findChangedFile([], 'src/app.ts')).toBeNull();
  });
});
