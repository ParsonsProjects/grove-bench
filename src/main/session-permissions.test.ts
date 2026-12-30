import { describe, it, expect, vi, afterEach } from 'vitest';
import { requestPermission, respondToPermission } from './session-permissions.js';
import type { ManagedSession } from './session-types.js';

vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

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
