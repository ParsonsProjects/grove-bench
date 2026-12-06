import { describe, it, expect, vi } from 'vitest';
import { formatMemorySearch, memoryServer } from './grove-tools.js';
import type { MemoryOperations } from './types.js';
import type { MemorySearchHit } from '../memory-search.js';

function hit(over: Partial<MemorySearchHit>): MemorySearchHit {
  return { relativePath: 'repo/a.md', title: 'A', description: '', updatedAt: '', archived: null, snippet: '', score: 1, ...over };
}

describe('formatMemorySearch', () => {
  it('lists hits best first with their title, description and snippet', () => {
    const text = formatMemorySearch('ipc preload', {
      words: ['ipc', 'preload'],
      hits: [
        hit({ relativePath: 'architecture/ipc.md', title: 'IPC bridge', description: 'How the renderer talks to main', snippet: 'preload.ts exposes window.api' }),
        hit({ relativePath: 'conventions/naming.md', title: 'Naming:', description: 'IPC channel names' }),
      ],
      total: 2,
    }, 'include');
    expect(text).toBe([
      '2 files match "ipc preload":',
      '- architecture/ipc.md: IPC bridge. How the renderer talks to main',
      '  preload.ts exposes window.api',
      '- conventions/naming.md: Naming: IPC channel names',
      'Read a file with memory_read.',
    ].join('\n'));
  });

  it('labels an archived note with where it was and that it may be out of date', () => {
    const text = formatMemorySearch('timeout', {
      words: ['timeout'],
      hits: [hit({
        relativePath: '_pruned-sessions/1775001600000-sessions__fix.md',
        title: 'Fix timeout',
        updatedAt: '2026-03-02T10:00:00.000Z',
        archived: { originalPath: 'sessions/fix.md', archivedAt: '2026-04-01T00:00:00.000Z' },
      })],
      total: 1,
    }, 'include');
    expect(text).toContain('- _pruned-sessions/1775001600000-sessions__fix.md (archived thread note, was sessions/fix.md, last updated 2026-03-02, may be out of date): Fix timeout');
  });

  it('gives an archived note without updatedAt the day it was archived, not as its last update', () => {
    const text = formatMemorySearch('timeout', {
      words: ['timeout'],
      hits: [hit({
        relativePath: '_pruned-sessions/1775001600000-sessions__fix.md',
        archived: { originalPath: 'sessions/fix.md', archivedAt: '2026-04-01T00:00:00.000Z' },
      })],
      total: 1,
    }, 'include');
    expect(text).toContain('(archived thread note, was sessions/fix.md, archived 2026-04-01, may be out of date)');
    expect(text).not.toContain('last updated');
  });

  it('says how many matched when there are more than it shows', () => {
    const text = formatMemorySearch('ipc', { words: ['ipc'], hits: [hit({}), hit({ relativePath: 'repo/b.md' })], total: 14 }, 'include');
    expect(text.split('\n')[0]).toBe('14 files match "ipc", showing the best 2:');
  });

  it('says when nothing matches, and that the archive was left out when it was', () => {
    expect(formatMemorySearch('x', { words: ['x'], hits: [], total: 0 }, 'include')).toBe('No memory file matches "x". memory_list shows every file.');
    expect(formatMemorySearch('x', { words: ['x'], hits: [], total: 0 }, 'exclude')).toBe('No memory file matches "x". Archived thread notes were left out. memory_list shows every file.');
    expect(formatMemorySearch('x', { words: ['x'], hits: [], total: 0 }, 'only')).toBe('No archived thread note matches "x". memory_list shows every file.');
  });
});

describe('memory_search', () => {
  const ops = (search: MemoryOperations['search']): MemoryOperations => ({
    list: () => [],
    read: () => null,
    write: () => {},
    delete: () => false,
    search,
  });
  const tool = (o: MemoryOperations) => memoryServer(o).tools.find((t) => t.name === 'memory_search')!;

  it('is read-only', () => {
    expect(tool(ops(vi.fn())).annotations).toEqual({ readOnlyHint: true });
  });

  it('passes the query and options on', async () => {
    const search = vi.fn<MemoryOperations['search']>().mockResolvedValue({ words: ['ipc'], hits: [], total: 0 });
    await tool(ops(search)).run({ query: 'ipc', archived: 'only', limit: 3 });
    expect(search).toHaveBeenCalledWith('ipc', { archived: 'only', limit: 3 });
  });

  it('is an error for a query with no words to search for', async () => {
    const result = await tool(ops(vi.fn<MemoryOperations['search']>().mockResolvedValue({ words: [], hits: [], total: 0 }))).run({ query: 'the a' });
    expect(result.isError).toBe(true);
    expect(result.content[0]).toEqual({ type: 'text', text: 'Give words to search for: "the a" has none once one-letter and common words are left out.' });
  });

  it('is an error when the search fails', async () => {
    const result = await tool(ops(vi.fn<MemoryOperations['search']>().mockRejectedValue(new Error('disk gone')))).run({ query: 'ipc' });
    expect(result).toEqual({ content: [{ type: 'text', text: 'disk gone' }], isError: true });
  });
});
