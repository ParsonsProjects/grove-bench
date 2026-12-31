import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import '../__mocks__/setup.js';
import { store } from '../stores/sessions.svelte.js';
import { atToken, prChoices, prToken, threadChoices, threadMention, withReference } from './prompt-references.js';
import { attachmentPayload, reattach, type AttachedFile } from './file-attachments.js';
import { buildOutgoingMessage } from './prompt-file-refs.js';
import { attachedFilesFromSent } from '../../shared/prompt-text.js';

const session = (id: string, displayName: string, repoPath = '/shop', lastActiveAt = 1) =>
  ({ id, branch: `grove/${id}`, repoPath, status: 'stopped' as const, displayName, lastActiveAt });
const pr = (number: number, title: string, author = 'sam') =>
  ({ number, title, headRefName: `feat/${number}`, author, isDraft: false, isCrossRepository: false, url: '' });

beforeEach(() => {
  store.sessions = [
    session('a', 'Login fix', '/shop', 1), session('b', 'Login page', '/shop', 5),
    session('c', 'Login emails', '/mail', 9), session('d', 'Tidy up', '/shop', 3),
  ];
});
afterEach(() => { store.sessions = []; });

describe('threadChoices', () => {
  const ids = (query: string, exclude?: string) => threadChoices(query, { repoPath: '/shop', exclude, limit: 10 }).map((t) => t.id);

  it('offers this project\'s threads, latest first, until something is typed', () => {
    expect(ids('')).toEqual(['b', 'd', 'a']);
    expect(ids('', 'b')).toEqual(['d', 'a']);
  });

  it('finds others by name, this project first, with - for a space', () => {
    expect(ids('LOGIN')).toEqual(['b', 'a', 'c']);
    expect(ids('login-fix')).toEqual(['a']);
    expect(threadChoices('emails', { repoPath: '/shop', limit: 10 })[0].project).toBe('mail');
    expect(ids('--')).toEqual([]);
  });
});

describe('prChoices', () => {
  const prs = [pr(120, 'Bump node'), pr(12, 'Branch picker', 'jo'), pr(9, 'Fix login')];
  const keys = (query: string) => prChoices(prs, query, 10).map((c) => (c.kind === 'pr' ? c.pr.number : `look up ${c.number}`));

  it('offers every open one, then by number, title, branch or author', () => {
    expect(keys('')).toEqual([120, 12, 9]);
    expect(keys('12')).toEqual([12, 120]);
    expect(keys('fix-login')).toEqual([9]);
    expect(keys('jo')).toEqual([12]);
    expect(keys('nothing')).toEqual([]);
  });

  it('puts a number that isn\'t open first, before longer ones that start with it', () => {
    expect(keys('1')).toEqual(['look up 1', 12, 120]);
    expect(keys('12345678')).toEqual([]);
  });
});

it('prToken reads a # that starts a word', () => {
  expect(prToken('see #12')).toEqual({ start: 4, query: '12' });
  expect(prToken('(#')).toEqual({ start: 1, query: '' });
  expect(prToken('## ')).toBeNull();
  expect(prToken('##')).toBeNull();
  expect(prToken('https://x.dev/a#b')).toBeNull();
  expect(prToken('#12 done')).toBeNull();
});

it('atToken reads an @ that starts a word', () => {
  expect(atToken('see @src/a')).toEqual({ start: 4, query: 'src/a' });
  expect(atToken('@')).toEqual({ start: 0, query: '' });
  expect(atToken('("@a')).toEqual({ start: 2, query: 'a' });
  expect(atToken('@node_modules/@types')).toEqual({ start: 0, query: 'node_modules/@types' });
  expect(atToken('mail me@example.com')).toBeNull();
  expect(atToken('zoë@example.com')).toBeNull();
  expect(atToken('node_modules/@types')).toBeNull();
  expect(atToken('@a done')).toBeNull();
  expect(atToken('see @"My Docs/a')).toEqual({ start: 4, query: 'My Docs/a' });
  expect(atToken('see @"My Docs/a.txt"')).toBeNull();
  expect(atToken('see @"My Docs/a.txt" and')).toBeNull();
});

it('threadMention leaves out what would name a file or end the quotes', () => {
  store.sessions = [session('a', 'Use @types/node\nfor "x"')];
  expect(threadMention('a')).toBe('"Use types/node for \'x\'"');
  expect(threadMention('gone')).toBe('');
});

it('withReference replaces the same one and tells two of a name apart', () => {
  const ref = (r: string, content: string): AttachedFile => ({ type: 'text', name: 'Thread: Login', content, ref: r });
  const file: AttachedFile = { type: 'text', name: 'a.txt', content: 'a' };
  const one = withReference([file], ref('thread:a', 'old'));
  expect(withReference(one, ref('thread:a', 'new'))).toEqual([file, ref('thread:a', 'new')]);
  expect(withReference(one, ref('thread:b', 'x')).map((f) => f.name)).toEqual(['a.txt', 'Thread: Login', 'Thread: Login-2']);
});

it('withReference counts after the whole title, which may end in a version', () => {
  const ref = (n: number): AttachedFile => ({ type: 'text', name: 'Thread: Bump lodash to 4.17.21', content: '', ref: `thread:${n}` });
  expect(withReference([ref(1)], ref(2)).map((f) => f.name)).toEqual(['Thread: Bump lodash to 4.17.21', 'Thread: Bump lodash to 4.17.21-2']);
});

it('withReference replaces one that came back with a rewound message', async () => {
  const ref = (content: string): AttachedFile => ({ type: 'text', name: 'PR #7: Login', content, ref: 'pr:C:\\shop#7' });
  const { tags } = attachmentPayload([ref('old')]);
  const { files } = attachedFilesFromSent(buildOutgoingMessage(tags, 'Look at this'));
  const back = await reattach({ files }, async () => null);
  expect(back).toEqual([ref('old')]);
  expect(withReference(back, ref('new'))).toEqual([ref('new')]);
});
