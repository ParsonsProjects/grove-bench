import { describe, it, expect, vi, afterEach } from 'vitest';
import { answerWithFiles, denyPendingPermissions, requestPermission, respondToPermission } from './session-permissions.js';
import { saveFiles, saveImages } from './attachments.js';
import type { ManagedSession } from './session-types.js';
import type { AgentEvent } from '../shared/types.js';

vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

vi.mock('./attachments.js', () => ({
  imagePath: (id: string, file: string) => ({ path: `/att/${id}/${file}`, mediaType: 'image/png' }),
  saveImages: vi.fn((_id: string, images: { name: string }[]) => Promise.resolve(images.map((i) => ({ file: `h-${i.name}`, name: i.name })))),
  saveFiles: vi.fn((id: string, files: { name: string; mediaType: string; data: string }[]) => Promise.resolve(files.map((f) => ({
    stored: { file: `h-${f.name}`, name: f.name, mediaType: f.mediaType, size: 3 }, path: `/att/${id}/h-${f.name}`, data: f.data,
  })))),
}));

/** A conversation's process as main starts it: the counter from 0. */
function freshSession(): ManagedSession {
  return {
    id: 's1',
    permissionMode: 'default',
    worktreePath: '/w',
    pendingPermissions: new Map(),
    permRequestCounter: 0,
  } as unknown as ManagedSession;
}

afterEach(() => vi.useRealTimers());

describe('requestPermission ids', () => {
  it('does not repeat an id when the conversation starts again', () => {
    vi.useFakeTimers();
    const ids: string[] = [];
    const emit = (e: { type: string; requestId?: string }) => { if (e.type === 'permission_request') ids.push(e.requestId!); };
    const request = { requestId: 'adapter_1', toolName: 'Bash', toolUseId: 't1', toolInput: { command: 'ls' } };

    void requestPermission(freshSession(), request, emit);
    void requestPermission(freshSession(), request, emit);

    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe('requestPermission when the agent stops waiting', () => {
  const request = { requestId: '', toolName: 'Write', toolUseId: 't1', toolInput: { file_path: 'a.txt' } };

  it('settles the prompt as denied, once', async () => {
    const session = freshSession();
    const emit = vi.fn();
    const agent = new AbortController();
    const answer = requestPermission(session, request, emit, agent.signal);
    const [requestId] = session.pendingPermissions.keys();

    agent.abort();

    await expect(answer).resolves.toMatchObject({ behavior: 'deny' });
    expect(session.pendingPermissions.size).toBe(0);
    expect(emit.mock.calls.slice(1)).toEqual([[{ type: 'permission_resolved', requestId, toolUseId: 't1', decision: 'deny' }]]);
    expect(respondToPermission(session, { requestId, behavior: 'allow' })).toBe(false);
  });

  it('settles one asked after it had stopped already', async () => {
    const session = freshSession();
    await expect(requestPermission(session, request, vi.fn(), AbortSignal.abort())).resolves.toMatchObject({ behavior: 'deny' });
    expect(session.pendingPermissions.size).toBe(0);
  });

  it('says nothing more about a prompt that was answered', async () => {
    const session = freshSession();
    const emit = vi.fn();
    const agent = new AbortController();
    const answer = requestPermission(session, request, emit, agent.signal);
    const [requestId] = session.pendingPermissions.keys();
    respondToPermission(session, { requestId, behavior: 'allow' });
    agent.abort();
    await expect(answer).resolves.toMatchObject({ behavior: 'allow' });
    expect(emit).toHaveBeenCalledOnce();
  });
});

describe('requestPermission in Read-safe', () => {
  it('runs a read-only call without asking, unless an ask rule names it', async () => {
    const session = { ...freshSession(), permissionMode: 'readSafe', linked: [] } as unknown as ManagedSession;
    const request = { requestId: 'adapter_1', toolName: 'Bash', toolUseId: 't1', toolInput: { command: 'git status' } };
    const emit = vi.fn();
    await expect(requestPermission(session, request, emit)).resolves.toMatchObject({ behavior: 'allow' });
    expect(emit).not.toHaveBeenCalled();

    vi.useFakeTimers();
    void requestPermission(session, { ...request, mustAsk: true }, emit);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'permission_request', toolName: 'Bash' }));
  });
});

describe('answerWithFiles', () => {
  const shot = { data: 'AAAA', mediaType: 'image/png' as const, name: 'shot.png' };
  const log = { data: 'YWJj', mediaType: 'text/plain', name: 'app.log' };
  function ask() {
    const events: AgentEvent[] = [];
    const session = Object.assign(freshSession(), { emit: (e: AgentEvent) => { events.push(e); } });
    const answer = requestPermission(session, { requestId: '', toolName: 'AskUserQuestion', toolUseId: 't1', toolInput: {}, toolCategory: 'question' }, session.emit);
    return { session, events, answer, requestId: [...session.pendingPermissions.keys()][0] };
  }

  it('gives the agent the answer and the path of each saved copy, and the thread what to show', async () => {
    const { session, events, answer, requestId } = ask();
    expect(await answerWithFiles(session, { requestId, behavior: 'deny', message: 'Like this', images: [shot], files: [log] })).toBe(true);
    const { message } = await answer as { message: string };
    expect(message).toMatch(/^Like this\n\n<attached_files>\nThe user attached these files to their answer\./);
    expect(message).toContain('<file name="shot.png" type="image/png" size="3" path="/att/s1/h-shot.png" />');
    expect(message).toContain('<file name="app.log" type="text/plain" size="3" path="/att/s1/h-app.log" />');
    expect(events.at(-1)).toEqual({
      type: 'permission_resolved', requestId, toolUseId: 't1', decision: 'deny', message: 'Like this',
      images: [{ file: 'h-shot.png', name: 'shot.png' }],
      files: [{ file: 'h-app.log', name: 'app.log', mediaType: 'text/plain', size: 3 }],
    });
  });

  it('takes files alone as an answer', async () => {
    const { session, events, answer, requestId } = ask();
    await answerWithFiles(session, { requestId, behavior: 'deny', message: '', images: [shot] });
    expect((await answer as { message: string }).message).toMatch(/^<attached_files>/);
    expect(events.at(-1)).not.toHaveProperty('message');
  });

  it('tells both sides about one that could not be saved', async () => {
    vi.mocked(saveImages).mockResolvedValueOnce([]);
    const { session, events, answer, requestId } = ask();
    expect(await answerWithFiles(session, { requestId, behavior: 'deny', message: '', images: [shot] })).toBe(true);
    expect(await answer).toEqual({ behavior: 'deny', message: "An attached file could not be saved, so you don't have it." });
    expect(events.at(-1)).toMatchObject({ type: 'status', level: 'warning', message: expect.stringContaining('left out of your answer') });
  });

  it("doesn't time out while the files save", async () => {
    vi.useFakeTimers();
    let saved!: () => void;
    vi.mocked(saveFiles).mockReturnValueOnce(new Promise((resolve) => { saved = () => resolve([]); }));
    const { session, answer, requestId } = ask();
    const sent = answerWithFiles(session, { requestId, behavior: 'deny', message: 'this', files: [log] });
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    saved();
    expect(await sent).toBe(true);
    expect((await answer as { message: string }).message).toMatch(/^this/);
  });

  it('says the answer did not go when the agent stopped while the files saved', async () => {
    const { session, events, answer, requestId } = ask();
    const sent = answerWithFiles(session, { requestId, behavior: 'deny', message: 'this', files: [log] });
    denyPendingPermissions(session, 'Query stopped by user', session.emit ?? null);
    expect(await sent).toBe(false);
    expect(await answer).toEqual({ behavior: 'deny', message: 'Query stopped by user' });
    expect(events.filter((e) => e.type === 'permission_resolved')).toHaveLength(1);
  });

  it('saves nothing for a question that is no longer open', async () => {
    vi.mocked(saveFiles).mockClear();
    const { session, requestId } = ask();
    respondToPermission(session, { requestId, behavior: 'deny', message: 'x' });
    expect(await answerWithFiles(session, { requestId, behavior: 'deny', files: [log] })).toBe(false);
    expect(saveFiles).not.toHaveBeenCalled();
  });
});
