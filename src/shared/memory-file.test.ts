import { describe, expect, it } from 'vitest';
import { memoryPathProblem, stampUpdatedAt } from './memory-file.js';

describe('memoryPathProblem', () => {
  it.each([
    'repo/overview.md',
    'architecture/deep/nested file.md',
    'conventions\\naming.md',
    './repo/a.md',
    'repo/日本語.md',
    'repo/console.md',
    'repo/v1.2-notes.md',
  ])('allows %s', (path) => {
    expect(memoryPathProblem(path)).toBeNull();
  });

  it.each([
    'sessions/fix: login.md',
    'repo/what?.md',
    'repo/a\u0007.md',
    'repo/con.md',
    'repo/LPT1.notes.md',
    'repo /a.md',
    'repo./a.md',
    'architecture/a.md/merged.md',
    `sessions/${'x'.repeat(240)}.md`,
  ])('refuses %s', (path) => {
    expect(memoryPathProblem(path)).toBeTruthy();
  });
});

describe('stampUpdatedAt', () => {
  const now = new Date('2026-12-29T10:00:00.000Z');

  it('replaces the date and nothing else', () => {
    expect(stampUpdatedAt('---\ntitle: "A"\nupdatedAt: "2020-01-01"\n---\n\nupdatedAt: body\n', now))
      .toBe('---\ntitle: "A"\nupdatedAt: "2026-12-29T10:00:00.000Z"\n---\n\nupdatedAt: body\n');
  });

  it('adds a missing date, keeping CRLF', () => {
    expect(stampUpdatedAt('---\r\ntitle: A\r\n---\r\nbody', now))
      .toBe('---\r\ntitle: A\r\nupdatedAt: "2026-12-29T10:00:00.000Z"\r\n---\r\nbody');
  });

  it('leaves a file without frontmatter alone', () => {
    expect(stampUpdatedAt('# Notes\n', now)).toBe('# Notes\n');
  });
});
