import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { runThreadAction, listenForThreadActions } from './thread-actions.js';
import { draftStore } from '../stores/draft.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { CONTROL_IDS } from '../../shared/types.js';
import type { ThreadAction } from '../../shared/managed-threads.js';

vi.mock('./interrupt-turn.js', () => ({ interruptTurn: vi.fn() }));
vi.mock('./thread-lifecycle.js', () => ({ closeThread: vi.fn(async () => {}), deleteThread: vi.fn(async () => {}) }));

const { interruptTurn } = await import('./interrupt-turn.js');
const { closeThread, deleteThread } = await import('./thread-lifecycle.js');

const api = () => window.groveBench as unknown as Record<string, ReturnType<typeof vi.fn>>;

describe('runThreadAction', () => {
  beforeEach(() => {
    store.sessions = [
      { id: 'kid1', branch: 'docs', repoPath: '/repo', status: 'running' },
      { id: 'gone', branch: 'old', repoPath: '/repo', status: 'stopped' },
    ];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(interruptTurn).mockClear();
    vi.mocked(closeThread).mockClear();
    vi.mocked(deleteThread).mockClear();
    store.sessions = [];
  });

  it('starts a thread in the background, saying which thread started it', async () => {
    const startThreadFor = vi.spyOn(draftStore, 'startThreadFor').mockResolvedValue({ id: 'new1' });
    const action: ThreadAction = {
      kind: 'start', managerId: 'boss', repoPath: '/repo', text: 'Go', agentId: 'gemini', mode: 'plan', start: { kind: 'new', branchName: 'docs' },
    };
    expect(await runThreadAction(action)).toEqual({ ok: true, id: 'new1' });
    expect(startThreadFor).toHaveBeenCalledWith({
      repoPath: '/repo', text: 'Go', agentId: 'gemini',
      start: { kind: 'new', branchName: 'docs', baseBranch: '' },
      controls: { [CONTROL_IDS.permissionMode]: 'plan' },
      focus: false, strictAgent: true, quiet: true, startedBy: 'boss',
    });
  });

  it('says why a start failed', async () => {
    vi.spyOn(draftStore, 'startThreadFor').mockResolvedValue({ error: 'the project is gone' });
    const res = await runThreadAction({ kind: 'start', managerId: 'boss', repoPath: '/repo', text: 'Go', start: { kind: 'folder' } });
    expect(res).toEqual({ ok: false, error: "It didn't start: the project is gone." });
  });

  it('sends a message only when it would go now', async () => {
    const submit = vi.spyOn(messageStore, 'submitMessage').mockReturnValue('sent');
    vi.spyOn(messageStore, 'canSendNow').mockReturnValue(false);
    expect(await runThreadAction({ kind: 'message', id: 'kid1', text: 'More' })).toMatchObject({ ok: false });
    expect(submit).not.toHaveBeenCalled();

    vi.spyOn(messageStore, 'canSendNow').mockReturnValue(true);
    expect(await runThreadAction({ kind: 'message', id: 'kid1', text: 'More' })).toEqual({ ok: true });
    expect(submit).toHaveBeenCalledWith('kid1', { displayText: 'More', outgoing: 'More' });
  });

  it("refuses threads that aren't open", async () => {
    for (const kind of ['message', 'stop', 'close', 'sleep'] as const) {
      const action = kind === 'message' ? { kind, id: 'gone', text: 'x' } : { kind, id: 'gone' };
      expect(await runThreadAction(action), kind).toEqual({ ok: false, error: "Thread gone isn't open." });
    }
    expect(interruptTurn).not.toHaveBeenCalled();
    expect(closeThread).not.toHaveBeenCalled();
  });

  it('stops, closes and puts to sleep through the same code as the UI', async () => {
    expect(await runThreadAction({ kind: 'stop', id: 'kid1' })).toEqual({ ok: true });
    expect(interruptTurn).toHaveBeenCalledWith('kid1');
    expect(await runThreadAction({ kind: 'close', id: 'kid1' })).toEqual({ ok: true });
    expect(closeThread).toHaveBeenCalledWith('kid1');
    expect(await runThreadAction({ kind: 'sleep', id: 'kid1' })).toEqual({ ok: true });
    api().sleepSession.mockResolvedValueOnce(false);
    expect(await runThreadAction({ kind: 'sleep', id: 'kid1' })).toMatchObject({ ok: false, error: expect.stringContaining("can't sleep now") });
  });

  it('deletes a thread with nothing uncommitted, keeping its branch', async () => {
    api().getGitStatus.mockResolvedValueOnce({ entries: [] });
    expect(await runThreadAction({ kind: 'delete', id: 'kid1' })).toEqual({ ok: true });
    expect(deleteThread).toHaveBeenCalledWith('kid1', false);
  });

  it("doesn't delete a thread with uncommitted changes, or one it can't check", async () => {
    api().getGitStatus.mockResolvedValueOnce({ entries: [{ filePath: 'a.ts', status: 'modified', staged: false }, { filePath: 'b.ts', status: 'untracked', staged: false }] });
    expect(await runThreadAction({ kind: 'delete', id: 'kid1' })).toMatchObject({ ok: false, error: expect.stringContaining('2 uncommitted files') });
    api().getGitStatus.mockResolvedValueOnce({ entries: [], error: 'git timed out' });
    expect(await runThreadAction({ kind: 'delete', id: 'kid1' })).toMatchObject({ ok: false, error: expect.stringContaining('git timed out') });
    expect(deleteThread).not.toHaveBeenCalled();
  });

  it("checks a thread's linked projects before deleting it", async () => {
    store.sessions = [{ id: 'kid1', branch: 'docs', repoPath: '/repo', status: 'running', linkedRepos: [{ repoPath: '/other' }] as never }];
    api().getGitStatus.mockResolvedValueOnce({ entries: [] });
    api().getLinkedStatus.mockResolvedValueOnce([{ repoPath: '/other', uncommitted: 3 }]);
    expect(await runThreadAction({ kind: 'delete', id: 'kid1' })).toMatchObject({ ok: false, error: expect.stringContaining('linked project') });
    expect(deleteThread).not.toHaveBeenCalled();
  });

  it('turns a throw into a refusal', async () => {
    vi.mocked(deleteThread).mockRejectedValueOnce(new Error("Error invoking remote method 'session:destroy': Error: It is busy"));
    api().getGitStatus.mockResolvedValueOnce({ entries: [] });
    expect(await runThreadAction({ kind: 'delete', id: 'kid1' })).toEqual({ ok: false, error: 'It is busy' });
  });
});

describe('listenForThreadActions', () => {
  it('answers each request with its result, and listens once', async () => {
    store.sessions = [{ id: 'kid1', branch: 'docs', repoPath: '/repo', status: 'running' }];
    listenForThreadActions();
    listenForThreadActions();
    expect(api().onThreadAction).toHaveBeenCalledTimes(1);
    const handler = api().onThreadAction.mock.calls[0][0] as (requestId: string, action: ThreadAction) => void;
    handler('req1', { kind: 'stop', id: 'kid1' });
    await vi.waitFor(() => expect(api().threadActionDone).toHaveBeenCalledWith('req1', { ok: true }));
    store.sessions = [];
  });
});
