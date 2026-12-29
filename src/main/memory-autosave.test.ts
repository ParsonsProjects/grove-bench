import { describe, it, expect, beforeEach } from 'vitest';

describe('generateSessionFilename', () => {
  // Import the function under test
  let generateSessionFilename: (sessionId: string, branchName?: string) => string;

  beforeEach(async () => {
    const mod = await import('./memory-autosave.js');
    generateSessionFilename = mod.generateSessionFilename;
  });

  it('uses the thread id and a branch name slug', () => {
    const result = generateSessionFilename('abc12345', 'feature/fix-scrollbar');
    expect(result).toBe('sessions/abc12345-fix-scrollbar.md');
  });

  it('strips common branch prefixes (feature/, bug/, fix/, hotfix/)', () => {
    expect(generateSessionFilename('aaa', 'feature/add-login')).toBe('sessions/aaa-add-login.md');
    expect(generateSessionFilename('bbb', 'bug/crash-on-start')).toBe('sessions/bbb-crash-on-start.md');
    expect(generateSessionFilename('ccc', 'fix/typo-readme')).toBe('sessions/ccc-typo-readme.md');
    expect(generateSessionFilename('ddd', 'hotfix/urgent-patch')).toBe('sessions/ddd-urgent-patch.md');
  });

  it('keeps branch names without a prefix as-is', () => {
    expect(generateSessionFilename('eee', 'my-cool-branch')).toBe('sessions/eee-my-cool-branch.md');
  });

  it('falls back to session ID when no branch is provided', () => {
    expect(generateSessionFilename('abc12345')).toBe('sessions/abc12345.md');
    expect(generateSessionFilename('abc12345', '')).toBe('sessions/abc12345.md');
  });

  it('sanitizes special characters in branch names', () => {
    expect(generateSessionFilename('fff', 'feature/add @login!')).toBe('sessions/fff-add-login.md');
    expect(generateSessionFilename('ggg', 'feature/UPPER_Case')).toBe('sessions/ggg-upper-case.md');
  });

  it('truncates long branch names', () => {
    const longBranch = 'feature/' + 'a'.repeat(100);
    expect(generateSessionFilename('hhh', longBranch)).toBe(`sessions/hhh-${'a'.repeat(60)}.md`);
  });

  it('handles nested prefixes (e.g. feature/JIRA-123/description)', () => {
    expect(generateSessionFilename('iii', 'feature/JIRA-123/add-button'))
      .toBe('sessions/iii-jira-123-add-button.md');
  });

  it('collapses multiple dashes', () => {
    expect(generateSessionFilename('jjj', 'feature/foo--bar---baz'))
      .toBe('sessions/jjj-foo-bar-baz.md');
  });

  it('strips leading/trailing dashes after sanitization', () => {
    expect(generateSessionFilename('kkk', 'feature/-leading-'))
      .toBe('sessions/kkk-leading.md');
  });

  it('falls back to session ID when branch sanitizes to empty', () => {
    expect(generateSessionFilename('abc12345', 'feature/---'))
      .toBe('sessions/abc12345.md');
  });

  it('gives threads on one branch, or on branches that look alike, a note each', () => {
    const names = [['aaaaaaaa', 'main'], ['bbbbbbbb', 'main'], ['cccccccc', 'feature/login'], ['dddddddd', 'fix/login']]
      .map(([id, branch]) => generateSessionFilename(id, branch));
    expect(new Set(names).size).toBe(4);
  });

  it("never gives the agent's own plan file", () => {
    expect(generateSessionFilename('ab12cd34', 'plan')).not.toBe('sessions/plan-ab12cd34.md');
  });
});
