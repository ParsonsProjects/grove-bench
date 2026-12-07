import { describe, it, expect } from 'vitest';
import { findChangedFile } from './changed-file.js';
import type { GitStatusEntry } from '../../shared/types.js';

const entry = (filePath: string, staged = false): GitStatusEntry => ({ filePath, status: 'modified', staged });

describe('findChangedFile', () => {
  const entries = [entry('app.ts'), entry('src/app.ts'), entry('src/lib/util.ts')];

  it('finds the file at that path in the project, not one that ends it', () => {
    expect(findChangedFile(entries, 'src/app.ts')?.filePath).toBe('src/app.ts');
    expect(findChangedFile(entries, 'app.ts')?.filePath).toBe('app.ts');
    expect(findChangedFile(entries, 'lib/util.ts')).toBeNull();
  });

  it('ignores case and slashes, as Windows does', () => {
    expect(findChangedFile(entries, 'SRC\\Lib\\Util.ts')?.filePath).toBe('src/lib/util.ts');
  });

  it('prefers the unstaged copy of a file that is in both', () => {
    const both = [entry('src/app.ts', true), entry('src/app.ts', false)];
    expect(findChangedFile(both, 'src/app.ts')?.staged).toBe(false);
    expect(findChangedFile([...both].reverse(), 'src/app.ts')?.staged).toBe(false);
  });

  it('gives null when the file has no changes', () => {
    expect(findChangedFile(entries, 'README.md')).toBeNull();
    expect(findChangedFile([], 'src/app.ts')).toBeNull();
  });
});
