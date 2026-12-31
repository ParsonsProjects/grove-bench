import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';

vi.mock('./perf-log.js', () => ({ perfLine: vi.fn() }));

import * as memory from './memory.js';
import { perfLine } from './perf-log.js';
import {
  searchWords,
  parseArchiveName,
  searchMemory,
  listArchivedNotes,
  bestSnippet,
  _resetSearchIndexes,
  _searchIndexStats,
} from './memory-search.js';

let tmpDir: string;
let REPO: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-memory-search-'));
  REPO = path.join(tmpDir, 'test-repo');
  vi.mocked(app.getPath).mockReturnValue(tmpDir);
  vi.mocked(perfLine).mockClear();
  _resetSearchIndexes();
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function note(title: string, description: string, body: string, updatedAt = '2026-11-01T00:00:00.000Z'): string {
  return `---\ntitle: "${title}"\ndescription: "${description}"\nupdatedAt: "${updatedAt}"\n---\n\n${body}\n`;
}

function put(relativePath: string, content: string): string {
  const full = path.join(memory.getMemoryDir(REPO), relativePath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

const paths = (hits: Array<{ relativePath: string }>) => hits.map(h => h.relativePath);

/** The "(N read)" count of the last search's performance line. */
function lastReadCount(): number {
  const line = String(vi.mocked(perfLine).mock.calls.at(-1)?.[1] ?? '');
  return Number(/\((\d+) read\)/.exec(line)?.[1] ?? NaN);
}

describe('searchWords', () => {
  it('keeps a mixed-case word whole and adds its parts', () => {
    expect(searchWords('listMemoryFiles')).toEqual(['listmemoryfiles', 'list', 'memory', 'files']);
    expect(searchWords('HTMLParser parseJSON')).toEqual(['htmlparser', 'html', 'parser', 'parsejson', 'parse', 'json']);
    expect(searchWords('memory_list grove-memory src/main/ipc.ts')).toEqual(['memory', 'list', 'grove', 'memory', 'src', 'main', 'ipc', 'ts']);
  });

  it('lets a search for a brand name written in mixed case find it', () => {
    const text = searchWords('We run GitHub Actions and OAuth login on iOS.');
    for (const word of ['github', 'oauth', 'ios', 'git', 'hub', 'auth']) expect(text).toContain(word);
    expect(searchWords('github')).toEqual(['github']);
  });

  it('keeps short technical words and drops one letter and common words', () => {
    expect(searchWords('The IPC is a pty for the UI')).toEqual(['ipc', 'pty', 'ui']);
  });

  it('keeps words in other scripts', () => {
    expect(searchWords('Mémoire über 記憶')).toEqual(['memoire', 'uber', '記憶']);
  });

  it('keeps the marks that are part of a word, as in Hindi', () => {
    expect(searchWords('स्मृति खोज')).toEqual(['स्मृति', 'खोज']);
  });

  it('reads an accent stored as its own character the same as one stored with its letter', () => {
    expect(searchWords('Me\u0301moire')).toEqual(['memoire']);
    expect(searchWords('Me\u0301moire')).toEqual(searchWords('M\u00e9moire'));
  });

  it('splits Chinese and Japanese into pairs of characters as well', () => {
    expect(searchWords('メモリ検索の仕組み')).toEqual(['メモリ検索の仕組み', 'メモ', 'モリ', 'リ検', '検索', '索の', 'の仕', '仕組', '組み']);
    expect(searchWords('検索')).toEqual(['検索']);
    expect(searchWords('Grove検索')).toEqual(['grove検索', '検索']);
  });

  it('keeps the long vowel mark inside Japanese words', () => {
    expect(searchWords('サーバーを')).toEqual(['サーバーを', 'サー', 'ーバ', 'バー', 'ーを']);
  });

  it('reads an acronym\'s plural as the acronym too', () => {
    expect(searchWords('APIs')).toEqual(['apis', 'api']);
    expect(searchWords('listURLs')).toEqual(['listurls', 'list', 'urls', 'url']);
    expect(searchWords('isAString')).toEqual(['isastring', 'string']);
  });
});

describe('parseArchiveName', () => {
  it('reads when it was archived and where it was', () => {
    expect(parseArchiveName('1775001600000-sessions__fix-ipc-timeout.md')).toEqual({
      originalPath: 'sessions/fix-ipc-timeout.md',
      archivedAt: '2026-04-01T00:00:00.000Z',
    });
  });

  it('reads names made unique with a number', () => {
    expect(parseArchiveName('1775001600000-sessions__a__b.md-2').originalPath).toBe('sessions/a/b.md');
  });

  it('keeps a name it can\'t read', () => {
    expect(parseArchiveName('notes.md')).toEqual({ originalPath: 'notes.md', archivedAt: '' });
  });
});

describe('searchMemory', () => {
  it('finds a fact in a file\'s text that its title and description don\'t mention', async () => {
    put('architecture/ipc.md', note('IPC bridge', 'How the renderer talks to main', 'The preload exposes window.groveBench through contextBridge.'));
    put('repo/overview.md', note('Overview', 'What the project is', 'An Electron app for running agents.'));
    const { hits } = await searchMemory(REPO, 'contextBridge');
    expect(paths(hits)).toEqual(['architecture/ipc.md']);
    expect(hits[0].title).toBe('IPC bridge');
    expect(hits[0].description).toBe('How the renderer talks to main');
    expect(hits[0].snippet).toContain('contextBridge');
    expect(hits[0].archived).toBeNull();
  });

  it('finds a mixed-case name by the whole word or a part of it', async () => {
    put('repo/ci.md', note('CI', '', 'Builds run on GitHub Actions.'));
    expect(paths((await searchMemory(REPO, 'github')).hits)).toEqual(['repo/ci.md']);
    expect(paths((await searchMemory(REPO, 'hub')).hits)).toEqual(['repo/ci.md']);
  });

  it('finds a Japanese word inside a sentence', async () => {
    put('repo/ja.md', note('メモ', '', 'メモリ検索の仕組みについて'));
    put('repo/other.md', note('Other', '', 'メモリの保存'));
    expect(paths((await searchMemory(REPO, '検索')).hits)).toEqual(['repo/ja.md']);
  });

  it('finds Japanese words with a long vowel, and Korean words with a particle, inside a sentence', async () => {
    put('repo/ja.md', note('a', '', '開発サーバーを起動し、データベースを開く'));
    put('repo/ko.md', note('b', '', '메모리를 저장하고 서버에서 읽는다'));
    for (const word of ['サーバー', 'データ']) expect(paths((await searchMemory(REPO, word)).hits)).toEqual(['repo/ja.md']);
    for (const word of ['메모리', '서버']) expect(paths((await searchMemory(REPO, word)).hits)).toEqual(['repo/ko.md']);
  });

  it('finds a word with or without its accents', async () => {
    put('repo/a.md', note('a', '', 'Le café à İstanbul'));
    for (const word of ['cafe', 'café', 'istanbul', 'İstanbul']) expect(paths((await searchMemory(REPO, word)).hits)).toEqual(['repo/a.md']);
  });

  it('finds the singular for a plural, and an acronym for its plural, below the word itself', async () => {
    put('repo/one.md', note('a', '', 'Each has one worktree. Public APIs are versioned.'));
    put('repo/many.md', note('b', '', 'Where the worktrees live, and other things.'));
    const { hits } = await searchMemory(REPO, 'worktrees');
    expect(paths(hits)).toEqual(['repo/many.md', 'repo/one.md']);
    expect(hits[1].snippet).toContain('one worktree');
    expect(paths((await searchMemory(REPO, 'api')).hits)).toEqual(['repo/one.md']);
  });

  it.each([
    ['Łódź', 'lodz'], ['Łódź', 'Łódź'], ['Straße', 'strasse'], ['STRASSE', 'Straße'], ['Ångström blåbærgrød', 'blabaergrod'],
    ['ＮＥＴ', 'net'], ['ﬁlter', 'filter'], ['İstanbul', 'istanbul'], ['ılık', 'ilik'],
  ])('reads %s and %s as the same letters', async (text, query) => {
    put('repo/a.md', note('A', '', `Something about ${text} here`));
    put('repo/b.md', note('B', '', 'Nothing of the kind'));
    const { hits } = await searchMemory(REPO, query);
    expect(paths(hits)).toEqual(['repo/a.md']);
    expect(hits[0].snippet).not.toBe('');
  });

  it.each([
    ['query', 'queries'], ['queries', 'query'], ['Prüfung', 'Prüfungen'], ['настройка', 'настройки'], ['caching', 'cached'],
  ])('finds %s for %s, when no file has the word itself', async (text, query) => {
    put('repo/a.md', note('A', '', `Something about ${text} here`));
    put('repo/b.md', note('B', '', 'Nothing of the kind'));
    const { hits } = await searchMemory(REPO, query);
    expect(paths(hits)).toEqual(['repo/a.md']);
    expect(hits[0].snippet).toContain(text);
  });

  it('keeps to the word itself when a file has it', async () => {
    put('repo/a.md', note('A', '', 'The cached copy'));
    put('repo/b.md', note('B', '', 'All caching here'));
    expect(paths((await searchMemory(REPO, 'cached')).hits)).toEqual(['repo/a.md']);
  });

  it('finds a single Chinese or Japanese character', async () => {
    put('repo/a.md', note('A', '', 'メモリ検索の仕組み'));
    put('repo/b.md', note('B', '', '猫 が好き'));
    expect(paths((await searchMemory(REPO, '索')).hits)).toEqual(['repo/a.md']);
    expect(paths((await searchMemory(REPO, '猫')).hits)).toEqual(['repo/b.md']);
  });

  it('finds text anywhere in the frontmatter, but not its keys', async () => {
    put('repo/a.md', '---\ntitle: The "zebra" rules\ndescription: >-\n  folded giraffe\ntags: [hippo]\nupdatedAt: 2026-01-01\n---\n\nbody');
    for (const word of ['zebra', 'giraffe', 'hippo']) expect(paths((await searchMemory(REPO, word)).hits)).toEqual(['repo/a.md']);
    for (const word of ['tags', 'updatedAt', '2026']) expect((await searchMemory(REPO, word)).hits).toEqual([]);
  });

  it('doesn\'t match a file on its standard folder or extension, only on a folder of its own', async () => {
    put('sessions/tray.md', note('Tray', '', 'Closing hides it.'));
    put('preview/keys.md', note('Keys', '', 'Which ones pass through.'));
    put('architecture/resume.md', note('Resume', '', 'The provider keeps its own session.'));
    expect(paths((await searchMemory(REPO, 'session')).hits)).toEqual(['architecture/resume.md']);
    expect((await searchMemory(REPO, 'md')).hits).toEqual([]);
    expect(paths((await searchMemory(REPO, 'preview')).hits)).toEqual(['preview/keys.md']);
  });

  it('counts a query\'s words as typed, and names the ones past the limit', async () => {
    put('repo/a.md', note('a', '', 'zebra 本番環境'));
    const names = await searchMemory(REPO, 'getMemoryForSystemPrompt selectExtractionContext triggerAutoSaveImmediate zebra');
    expect(paths(names.hits)).toEqual(['repo/a.md']);
    expect(names).not.toHaveProperty('ignored');
    expect(paths((await searchMemory(REPO, '検索結果が古いままになる原因と本番環境')).hits)).toEqual(['repo/a.md']);

    const many = Array.from({ length: 24 }, (_, i) => `word${i}`).join(' ');
    const long = await searchMemory(REPO, `${many} the zebra`);
    expect(long.words).toHaveLength(24);
    expect(long.ignored).toEqual(['zebra']);
    // One endless run is cut, not searched whole
    const run = await searchMemory(REPO, Array.from({ length: 200 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join(''));
    expect(run.words).toHaveLength(48);
    expect(run.ignored).toHaveLength(1);
  });

  it('picks a word\'s longer matches from the files it searches', async () => {
    for (let i = 0; i < 60; i++) {
      const word = `inter${String.fromCharCode(97 + i % 26, 97 + Math.floor(i / 26))}`;
      for (const n of [1, 2]) put(`_pruned-sessions/1775001600000-sessions__${i}-${n}.md`, note('n', '', word));
    }
    put('repo/a.md', note('a', '', 'interop'));
    expect(paths((await searchMemory(REPO, 'inter', { archived: 'exclude' })).hits)).toEqual(['repo/a.md']);
  });

  it('indexes only the start of a huge file', async () => {
    put('repo/huge.md', note('Huge', '', `early ${'filler '.repeat(60_000)} zebra`));
    expect((await searchMemory(REPO, 'early')).total).toBe(1);
    expect((await searchMemory(REPO, 'zebra')).total).toBe(0);
  });

  it('ranks a match in the title above the same word in another file\'s text', async () => {
    put('architecture/terminal.md', note('Terminal', 'node-pty sessions', 'Each thread has one pty.'));
    put('architecture/worktrees.md', note('Worktrees', 'Where worktrees live', 'Worktrees are created before the terminal starts.'));
    expect(paths((await searchMemory(REPO, 'terminal')).hits)).toEqual(['architecture/terminal.md', 'architecture/worktrees.md']);
  });

  it('matches longer words that start with a query word of 4 letters or more', async () => {
    put('architecture/compaction.md', note('Compaction', 'Merging memory files', 'Runs in steps.'));
    expect(paths((await searchMemory(REPO, 'compact')).hits)).toEqual(['architecture/compaction.md']);
    // Short words match exactly only, or "ui" would match every "uint8array"
    put('repo/types.md', note('Types', 'Buffers', 'A Uint8Array per file.'));
    expect((await searchMemory(REPO, 'ui')).hits).toEqual([]);
  });

  it('ranks the word asked for above a rarer longer word', async () => {
    put('repo/a.md', note('Alpha', '', 'compact'));
    put('repo/b.md', note('Beta', '', 'compact'));
    put('repo/c.md', note('Gamma', '', 'compaction'));
    expect(paths((await searchMemory(REPO, 'compact')).hits).at(-1)).toBe('repo/c.md');
  });

  it('adds a word\'s longer matches to it without letting them run away', async () => {
    put('a.md', note('Compact', '', 'compact compaction compacting compacted'));
    put('b.md', note('Compact', '', 'compact'));
    const { hits } = await searchMemory(REPO, 'compact');
    expect(hits).toHaveLength(2);
    expect(hits[0].score / hits[1].score).toBeLessThan(1.5);
  });

  it('finds archived thread notes, labelled, and ranks them below a current file', async () => {
    put('sessions/auth.md', note('Auth bug', 'Token refresh failing', 'The refresh token expired early.'));
    put('_pruned-sessions/1775001600000-sessions__old-auth.md', note('Auth bug', 'Token refresh failing', 'The refresh token expired early.', '2026-03-02T00:00:00.000Z'));
    const { hits } = await searchMemory(REPO, 'refresh token');
    expect(paths(hits)).toEqual(['sessions/auth.md', '_pruned-sessions/1775001600000-sessions__old-auth.md']);
    expect(hits[1].archived).toEqual({ originalPath: 'sessions/old-auth.md', archivedAt: '2026-04-01T00:00:00.000Z' });
    expect(hits[1].score).toBeLessThan(hits[0].score);
  });

  it('can leave the archive out, or search only the archive', async () => {
    put('sessions/auth.md', note('Auth', '', 'token'));
    put('_pruned-sessions/1775001600000-sessions__old.md', note('Old auth', '', 'token'));
    expect(paths((await searchMemory(REPO, 'token', { archived: 'exclude' })).hits)).toEqual(['sessions/auth.md']);
    expect(paths((await searchMemory(REPO, 'token', { archived: 'only' })).hits)).toEqual(['_pruned-sessions/1775001600000-sessions__old.md']);
  });

  it('never searches Grove\'s other files', async () => {
    put('_compact-backup/2026-01-01/repo/a.md', note('Secret backup', '', 'zebra'));
    fs.writeFileSync(path.join(memory.getMemoryDir(REPO), '_index.json'), '{"zebra": true}');
    put('repo/_draft.md', note('Draft', '', 'zebra'));
    put('repo/notes.txt', 'zebra');
    expect((await searchMemory(REPO, 'zebra')).hits).toEqual([]);
  });

  it('keeps to the limit, 8 by default and 20 at most, and says how many matched', async () => {
    for (let i = 0; i < 25; i++) put(`repo/f${i}.md`, note(`File ${i}`, '', 'shared word'));
    const result = await searchMemory(REPO, 'shared');
    expect(result.hits).toHaveLength(8);
    expect(result.total).toBe(25);
    expect((await searchMemory(REPO, 'shared', { limit: 3 })).hits).toHaveLength(3);
    expect((await searchMemory(REPO, 'shared', { limit: 100 })).hits).toHaveLength(20);
  });

  it('breaks ties with the newer file', async () => {
    put('repo/old.md', note('Same', '', 'word', '2026-01-01T00:00:00.000Z'));
    put('repo/new.md', note('Same', '', 'word', '2026-06-01T00:00:00.000Z'));
    expect(paths((await searchMemory(REPO, 'word')).hits)).toEqual(['repo/new.md', 'repo/old.md']);
  });

  it('searches nothing for a query of only common or one-letter words', async () => {
    put('repo/a.md', note('The', '', 'the a is'));
    expect(await searchMemory(REPO, 'the a is')).toEqual({ words: [], hits: [], total: 0 });
  });

  it('finds nothing in a project with no memory yet', async () => {
    expect((await searchMemory(REPO, 'anything')).hits).toEqual([]);
  });

  it('reads only new and changed files on later searches, and drops deleted ones', async () => {
    put('repo/a.md', note('Alpha', '', 'apple'));
    const b = put('repo/b.md', note('Beta', '', 'banana'));
    await searchMemory(REPO, 'apple');
    expect(lastReadCount()).toBe(2);

    await searchMemory(REPO, 'apple');
    expect(lastReadCount()).toBe(0);

    put('repo/a.md', note('Alpha', '', 'apple cherry, longer now'));
    fs.rmSync(b);
    const { hits } = await searchMemory(REPO, 'cherry banana');
    expect(lastReadCount()).toBe(1);
    expect(paths(hits)).toEqual(['repo/a.md']);
  });

  it('gives two searches at once the same answer', async () => {
    for (let i = 0; i < 30; i++) put(`repo/f${i}.md`, note(`File ${i}`, '', i % 2 ? 'odd' : 'even'));
    const [a, b] = await Promise.all([searchMemory(REPO, 'odd'), searchMemory(REPO, 'odd')]);
    expect(paths(a.hits)).toEqual(paths(b.hits));
    expect(a.hits).toHaveLength(8);
  });

  it('writes a performance log line', async () => {
    put('repo/a.md', note('Alpha', '', 'apple'));
    await searchMemory(REPO, 'apple');
    expect(perfLine).toHaveBeenCalledWith('steps', expect.stringMatching(/^memory search test-repo: \d+ ms, 1 files \(1 read\), 1 words, 1 hits$/));
  });
});

describe('bestSnippet', () => {
  it('picks the line with the most query words, as plain text', () => {
    const content = note('T', '', '# Heading about ipc\n\n- The **preload** bridge carries ipc calls\n- Unrelated line');
    expect(bestSnippet(content, ['preload', 'ipc'])).toBe('The preload bridge carries ipc calls');
  });

  it('counts each query word once, however many words match it', () => {
    const content = note('T', '', 'Compaction compacts compacted groups.\nThe compact timeout is 5 minutes.');
    expect(bestSnippet(content, ['compact', 'timeout'])).toBe('The compact timeout is 5 minutes.');
  });

  it('only cleans up markdown near the match in a very long line', () => {
    // Unclosed emphasis is what stripMarkdown is slowest on: the whole line takes seconds
    const long = `${'**a ~~b '.repeat(15_000)} the needle is **here** ${'lorem ipsum '.repeat(300)}`;
    const started = performance.now();
    const snippet = bestSnippet(note('T', '', long), ['needle']);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(snippet).toContain('the needle is');
    expect(snippet.length).toBeLessThanOrEqual(202);
  });

  it('is empty when only the title matched', () => {
    expect(bestSnippet(note('Preload', '', 'nothing here'), ['preload'])).toBe('');
  });

  it('cuts a long line around its first match', () => {
    const long = `${'lorem ipsum '.repeat(40)}the needle is here ${'dolor sit '.repeat(40)}`;
    const snippet = bestSnippet(note('T', '', long), ['needle']);
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet).toContain('needle');
    expect(snippet.length).toBeLessThanOrEqual(202);
  });

  it('starts a long line at the word that matched, not at the same letters inside another word', () => {
    const long = `${'lorem ipsum '.repeat(10)}support ${'filler words '.repeat(20)}the port is 8080 ${'dolor sit '.repeat(30)}`;
    const snippet = bestSnippet(note('T', '', long), ['port']);
    expect(snippet).toContain('the port is 8080');
    expect(snippet).not.toContain('support');
  });

  it('keeps code lines as written', () => {
    expect(bestSnippet(note('T', '', '```ts\nconst x = memory_search(query);\n```'), ['memory', 'search'])).toBe('const x = memory_search(query);');
  });
});

describe('index memory', () => {
  const manyWords = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i.toString(36)}`).join(' ');

  it('rebuilds the word table once most of its words are in no file any more', async () => {
    put('repo/keep.md', note('Keep', '', 'alpha bravo charlie delta'));
    put('repo/churn.md', note('Churn', '', manyWords('old', 1500)));
    await searchMemory(REPO, 'alpha');
    expect(_searchIndexStats(REPO)!.words).toBeGreaterThan(1500);

    put('repo/churn.md', note('Churn', '', `${manyWords('new', 100)} longer now`));
    await searchMemory(REPO, 'alpha');
    const stats = _searchIndexStats(REPO)!;
    expect(stats.words).toBe(stats.liveWords);
    expect(stats.words).toBeLessThan(200);

    // Words keep their counts in both files after renumbering
    for (const word of ['alpha', 'bravo', 'charlie', 'delta']) {
      expect(paths((await searchMemory(REPO, word)).hits)).toEqual(['repo/keep.md']);
    }
    expect(paths((await searchMemory(REPO, 'new1a')).hits)).toEqual(['repo/churn.md']);
    expect((await searchMemory(REPO, 'old1a')).hits).toEqual([]);
  });

  it('keeps the indexes of the 8 projects searched most recently', async () => {
    const repos = Array.from({ length: 9 }, (_, i) => path.join(tmpDir, `project-${i}`));
    for (const repo of repos) await searchMemory(repo, 'anything');
    expect(_searchIndexStats(repos[0])).toBeNull();
    expect(_searchIndexStats(repos[8])!.projects).toBe(8);

    await searchMemory(repos[1], 'anything'); // now the most recent
    await searchMemory(repos[0], 'anything');
    expect(_searchIndexStats(repos[1])).not.toBeNull();
    expect(_searchIndexStats(repos[2])).toBeNull();
  });
});

describe('listArchivedNotes', () => {
  it('lists the archive, most recently archived first', async () => {
    put('_pruned-sessions/1775001600000-sessions__older.md', note('Older', 'first', 'x', '2026-02-01T00:00:00.000Z'));
    put('_pruned-sessions/1780000000000-sessions__newer.md', note('Newer', 'second', 'x'));
    put('sessions/live.md', note('Live', '', 'x'));
    const notes = await listArchivedNotes(REPO);
    expect(notes.map(n => n.title)).toEqual(['Newer', 'Older']);
    expect(notes[1]).toEqual({
      relativePath: '_pruned-sessions/1775001600000-sessions__older.md',
      originalPath: 'sessions/older.md',
      title: 'Older',
      description: 'first',
      updatedAt: '2026-02-01T00:00:00.000Z',
      archivedAt: '2026-04-01T00:00:00.000Z',
    });
  });

  it('titles a note without one by its old file name', async () => {
    put('_pruned-sessions/1775001600000-sessions__no-title.md', 'just text');
    expect((await listArchivedNotes(REPO))[0].title).toBe('no-title');
  });
});

// ─── A test set: questions an agent might ask, and the file that answers ───

/** A small project's memory, written the way auto-save writes it. */
const FIXTURE: Record<string, [title: string, description: string, body: string]> = {
  'repo/overview.md': ['Project overview', 'Electron app that runs coding agents in git worktrees', 'Main process in src/main, renderer in src/renderer (Svelte 5). Tests use Vitest.'],
  'repo/build.md': ['Build and release', 'npm scripts, packaging and the installer', 'npm run dist builds the NSIS installer with electron-builder. Releases are unsigned.'],
  'conventions/naming.md': ['Naming', 'User-facing words versus code names', 'Say thread in the UI; the code says session. Say project; the code says repoPath.'],
  'conventions/colours.md': ['Colours', 'Theme tokens only', 'Use status-* tokens for thread status. Never bg-primary for status.'],
  'conventions/tests.md': ['Tests', 'How tests are written', 'Main tests mock electron in __mocks__/setup.ts. Use a temp dir per test.'],
  'architecture/ipc.md': ['IPC bridge', 'How the renderer talks to main', 'preload.ts exposes window.groveBench through contextBridge. Handlers live in ipc.ts.'],
  'architecture/process-host.md': ['Process host', 'Where git and agents are launched', 'git runs in a utility process (runProcess) so a slow spawn never freezes the window.'],
  'architecture/worktrees.md': ['Worktrees', 'Where thread worktrees live', 'Each thread gets a worktree in a managed folder with a short id, to stay under PATH_MAX on Windows.'],
  'architecture/memory.md': ['Memory', 'Project notes for agents', 'conventions/ loads in full; other files are listed in an index. Auto-save extracts notes after turns.'],
  'architecture/preview.md': ['Preview tab', 'The page preview and the agent browser tools', 'A WebContentsView shows the page; the agent gets an offscreen copy for screenshots.'],
  'architecture/acp.md': ['ACP adapter', 'Agent Client Protocol agents', 'Gemini CLI, Copilot CLI and OpenCode speak ACP over stdio. Tools are served over MCP HTTP.'],
  'architecture/updates.md': ['Auto-update', 'electron-updater and the feed', 'Updates download in the background and install on quit.'],
  'architecture/logging.md': ['Logging', 'App log and performance log', 'performance.log records freezes over 100 ms, step timings and GC pauses.'],
  'sessions/fix-terminal-resize.md': ['Fix terminal resize', 'xterm fit addon after tab switch', 'The fit addon ran before the tab was visible, so cols came out as 0. Fixed by fitting on visibility change.'],
  'sessions/usage-dialog.md': ['Usage dialog', 'Cost and tokens per turn', 'usage-ledger.jsonl stores each turn. The dialog groups by model.'],
  'sessions/follow-ups.md': ['Follow-ups drawer', 'Work left for later threads', 'followup_add saves to follow-ups.json; the drawer starts a thread from one.'],
  'sessions/skill-schedules.md': ['Scheduled skills', 'Running a skill on a schedule', 'A schedule starts a new thread with the skill. Cron strings are parsed in main.'],
  'sessions/close-to-tray.md': ['Close to tray', 'Hide instead of quit', 'Closing the window hides it in the tray when the setting is on.'],
};

const ARCHIVED_FIXTURE: Record<string, [title: string, description: string, body: string]> = {
  '_pruned-sessions/1775001600000-sessions__flaky-git-status.md': ['Flaky git status', 'Status polling stalled', 'git status ran in main and blocked the window during large rebases. Moved to background work.'],
  '_pruned-sessions/1775088000000-sessions__dark-mode-contrast.md': ['Dark mode contrast', 'Light theme shades', 'Amber text was unreadable on Paper; light-theme.test.ts now checks every hue.'],
  '_pruned-sessions/1775174400000-sessions__windows-long-paths.md': ['Long paths', 'Deleting worktrees failed', 'rmdir failed on node_modules deeper than 260 characters; remove-tree runs in a worker with asar off.'],
};

/** A question, and the file that answers it. */
const QUESTIONS: Array<[query: string, answer: string]> = [
  ['contextBridge preload', 'architecture/ipc.md'],
  ['where are ipc handlers', 'architecture/ipc.md'],
  ['spawn freezes window', 'architecture/process-host.md'],
  ['PATH_MAX worktree folder', 'architecture/worktrees.md'],
  ['installer signing', 'repo/build.md'],
  ['electron-builder NSIS', 'repo/build.md'],
  ['status colour token', 'conventions/colours.md'],
  ['mock electron in tests', 'conventions/tests.md'],
  ['session or thread naming', 'conventions/naming.md'],
  ['xterm cols zero', 'sessions/fix-terminal-resize.md'],
  ['terminal resize after switching tabs', 'sessions/fix-terminal-resize.md'],
  ['usage ledger cost per model', 'sessions/usage-dialog.md'],
  ['followup_add json', 'sessions/follow-ups.md'],
  ['cron schedule skill', 'sessions/skill-schedules.md'],
  ['tray hide on close', 'sessions/close-to-tray.md'],
  ['offscreen screenshots agent browser', 'architecture/preview.md'],
  ['gemini copilot opencode stdio', 'architecture/acp.md'],
  ['GC pauses freeze log', 'architecture/logging.md'],
  ['git status blocking rebase', '_pruned-sessions/1775001600000-sessions__flaky-git-status.md'],
  ['amber unreadable light theme', '_pruned-sessions/1775088000000-sessions__dark-mode-contrast.md'],
  ['260 characters node_modules delete', '_pruned-sessions/1775174400000-sessions__windows-long-paths.md'],
];

describe('test set', () => {
  it('puts the right file in the top 3 for every question', async () => {
    for (const [p, [title, description, body]] of Object.entries({ ...FIXTURE, ...ARCHIVED_FIXTURE })) {
      put(p, note(title, description, body));
    }
    const misses: string[] = [];
    for (const [query, answer] of QUESTIONS) {
      const top = paths((await searchMemory(REPO, query, { limit: 3 })).hits);
      if (!top.includes(answer)) misses.push(`"${query}": wanted ${answer}, got ${top.join(', ') || 'nothing'}`);
    }
    expect(misses).toEqual([]);
  });
});

// ─── Speed ───

describe('speed', () => {
  // Generous: this guards against something slow by design (reading every
  // file on every search), not against a slow CI runner.
  vi.setConfig({ testTimeout: 60_000 });

  it('searches 3,000 archived notes quickly once they are indexed', async () => {
    const topics = ['ipc', 'worktree', 'terminal', 'preview', 'memory', 'compaction', 'git', 'updater', 'usage', 'skills'];
    const dir = path.join(memory.getMemoryDir(REPO), memory.ARCHIVE_DIR);
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 3000; i++) {
      const topic = topics[i % topics.length];
      const body = Array.from({ length: 30 }, (_, j) => `Line ${j} about ${topic} change ${i} in fileName${j % 7}Handler with detail${(i * j) % 97}.`).join('\n');
      fs.writeFileSync(path.join(dir, `${1775001600000 + i}-sessions__${topic}-${i}.md`), note(`${topic} work ${i}`, `What changed in ${topic}`, body));
    }

    const first = performance.now();
    const { hits } = await searchMemory(REPO, 'terminal handler detail42');
    const firstMs = performance.now() - first;
    expect(hits.length).toBeGreaterThan(0);

    const again = performance.now();
    await searchMemory(REPO, 'compaction filename');
    const againMs = performance.now() - again;
    expect(lastReadCount()).toBe(0);

    expect(firstMs).toBeLessThan(20_000);
    expect(againMs).toBeLessThan(2_000);
  });
});
