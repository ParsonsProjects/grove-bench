import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentEvent } from '../shared/types.js';
import type { DeletedThread } from './app-state.js';

let userData: string;
vi.mock('electron', () => ({ app: { getPath: () => userData } }));
vi.mock('./logger.js', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
const saved = vi.hoisted((): { left: Record<string, unknown> } => ({ left: {} }));
vi.mock('./app-state.js', () => ({
  loadConversationsToDelete: () => ({ ...saved.left }),
  setConversationToDelete: (id: string, thread: DeletedThread | null) => {
    if (thread) saved.left[id] = thread;
    else delete saved.left[id];
  },
}));

import { getAttachmentsDir, saveFiles } from './attachments.js';
import { addBookmark, getBookmarks, resetBookmarksCache } from './bookmarks.js';
import { DeletedConversations } from './deleted-conversations.js';
import { SessionEventStore, eventLogPath } from './session-event-store.js';
import { UsageLedger, recordOf, usageLedgerPath } from './usage-ledger.js';

type Result = Extract<AgentEvent, { type: 'result' }>;
const turn = (at: number | undefined, usd: number): Result => ({ type: 'result', subtype: 'success', isError: false, totalCostUsd: usd, sessionCostUsd: usd, durationMs: 5, ...(at ? { at } : {}) });

describe('DeletedConversations', () => {
  let ledger: UsageLedger;
  let threads: Map<string, unknown>;
  const deleted = () => new DeletedConversations(ledger, new SessionEventStore(), async () => threads);
  const writeLog = (id: string, ...events: AgentEvent[]) => fs.writeFileSync(eventLogPath(id), events.map((e) => JSON.stringify(e) + '\n').join(''));
  const costs = async () => (await ledger.read()).records.map((r) => [r.thread, r.title, r.usd]);

  beforeEach(() => {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), 'deleted-conversations-'));
    new SessionEventStore().ensureDir();
    fs.writeFileSync(usageLedgerPath(), JSON.stringify({ backfilledAt: 1 }) + '\n');
    ledger = new UsageLedger(usageLedgerPath, async () => []);
    threads = new Map();
    saved.left = {};
  });
  afterEach(() => { fs.rmSync(userData, { recursive: true, force: true }); });

  it('deletes the log, adding only the turns the ledger lacks, and no other log', async () => {
    writeLog('t1', turn(10, 1), turn(20, 2));
    writeLog('old', turn(30, 4));
    await ledger.record(recordOf(turn(10, 1), { id: 't1', agent: 'claude-code', title: 'Mine' })!);

    await deleted().delete('t1', { title: 'Mine' });

    expect(fs.existsSync(eventLogPath('t1'))).toBe(false);
    expect(fs.existsSync(eventLogPath('old'))).toBe(true);
    expect(await costs()).toEqual([['t1', 'Mine', 1], ['t1', 'Mine', 2]]);
    expect(saved.left).toEqual({});
  });

  it('keeps the log while the ledger can\'t be written, and deletes it on a later try', async () => {
    writeLog('t1', turn(10, 1));
    const append = vi.spyOn(fs.promises, 'appendFile').mockRejectedValue(Object.assign(new Error('full'), { code: 'ENOSPC' }));
    const conversations = deleted();
    await conversations.delete('t1', { title: 'Mine' });
    expect(fs.existsSync(eventLogPath('t1'))).toBe(true);
    expect(saved.left).toEqual({ t1: { title: 'Mine' } });
    append.mockRestore();

    await conversations.finish();
    expect(fs.existsSync(eventLogPath('t1'))).toBe(false);
    expect(await costs()).toEqual([['t1', 'Mine', 1]]);
    expect(saved.left).toEqual({});
  });

  it('tries again when the log is held open', async () => {
    writeLog('t1');
    const rm = vi.spyOn(fs.promises, 'rm').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    const conversations = deleted();
    await conversations.delete('t1');
    expect(saved.left).toEqual({ t1: {} });
    await conversations.finish();
    rm.mockRestore();
    expect(fs.existsSync(eventLogPath('t1'))).toBe(false);
    expect(saved.left).toEqual({});
  });

  it('deletes its attachments and bookmarks too, trying again while a file is held open', async () => {
    resetBookmarksCache();
    const bookmark = { repoPath: '/repo', sessionLabel: 'x', messageUuid: null, eventIndex: 0, selectedText: 'x' };
    addBookmark({ ...bookmark, sessionId: 't1' });
    addBookmark({ ...bookmark, sessionId: 't2' });
    await saveFiles('t1', [{ data: 'AAAA', mediaType: '', name: 'open.pdf' }]);
    await saveFiles('t2', [{ data: 'AAAA', mediaType: '', name: 'other.pdf' }]);
    writeLog('t1', turn(10, 1));
    const busy = Object.assign(new Error('open'), { code: 'EBUSY' });
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw busy; });
    const rm = vi.spyOn(fs.promises, 'rm').mockRejectedValueOnce(busy);
    const conversations = deleted();
    await conversations.delete('t1');
    expect(getBookmarks().map((b) => b.sessionId)).toEqual(['t2']);
    expect(fs.existsSync(eventLogPath('t1'))).toBe(false);
    expect(fs.readdirSync(getAttachmentsDir()).sort()).toEqual(['t1', 't2']);
    expect(saved.left).toEqual({ t1: {} });
    rename.mockRestore();
    rm.mockRestore();

    await conversations.finish();
    expect(fs.readdirSync(getAttachmentsDir())).toEqual(['t2']);
    expect(saved.left).toEqual({});
  });

  it('deletes the conversation of a thread Grove was killed while deleting, once it is gone', async () => {
    writeLog('t1', turn(10, 1));
    threads.set('t1', {});
    const before = deleted();
    before.begin('t1', { title: 'Mine' });
    // Another's clean-up meanwhile leaves it noted.
    await before.finish();
    expect(saved.left).toEqual({ t1: { title: 'Mine' } });

    threads.delete('t1');
    await deleted().finish();
    expect(fs.existsSync(eventLogPath('t1'))).toBe(false);
    expect(await costs()).toEqual([['t1', 'Mine', 1]]);
  });

  it('keeps the conversation of a thread that could not be deleted', async () => {
    writeLog('t1', turn(10, 1));
    threads.set('t1', {});
    const conversations = deleted();
    conversations.begin('t1');
    await conversations.failed('t1');
    expect(saved.left).toEqual({});
    expect(fs.existsSync(eventLogPath('t1'))).toBe(true);
  });

  it('leaves the conversation of a thread that is still there', async () => {
    writeLog('t1', turn(10, 1));
    threads.set('t1', {});
    await deleted().delete('t1');
    expect(fs.existsSync(eventLogPath('t1'))).toBe(true);
    expect(saved.left).toEqual({});
  });
});
