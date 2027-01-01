import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import type { AttachedFile } from '../lib/file-attachments.js';
import type { Unsent } from './unsent.svelte.js';

const SID = 's1';
const TEXT_KEY = `grove-bench:unsent:${SID}`;
const FILES_KEY = `grove-bench:unsent-files:${SID}`;
const image = (size = 4): AttachedFile => ({ type: 'image', name: 'a.png', dataUrl: `data:image/png;base64,${'A'.repeat(size)}` });
const notes: AttachedFile = { type: 'text', name: 'notes.txt', content: 'hi' };
const message = (text: string, attachments: AttachedFile[] = []): Unsent => ({ text, attachments });

/** The stores as the app has them when it starts. */
async function start() {
  vi.resetModules();
  const { unsentStore, NEW_THREAD } = await import('./unsent.svelte.js');
  return { unsentStore, NEW_THREAD };
}
async function startApp() {
  const { unsentStore, NEW_THREAD } = await start();
  const { messageStore } = await import('./messages.svelte.js');
  const { draftStore } = await import('./draft.svelte.js');
  const { store } = await import('./sessions.svelte.js');
  const { agentsStore } = await import('./agents.svelte.js');
  store.repos = ['/repo/one', '/repo/two'];
  agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: {}, isDefault: true }];
  agentsStore.loaded = true;
  return { unsentStore, NEW_THREAD, messageStore, draftStore, store };
}
/** What waits for the current task: a check for an emptied message, an effect. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const close = () => window.dispatchEvent(new Event('pagehide'));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  mockGroveBench.getModels.mockResolvedValue([{ id: 'opus', label: 'Opus' }]);
  mockGroveBench.getAdapterControls.mockResolvedValue([
    { id: 'effort', label: 'Effort', default: 'medium', options: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] },
  ]);
  mockGroveBench.getDefaultBranch.mockResolvedValue('main');
});
afterEach(() => {
  // Nothing left waiting to be written in another test.
  close();
  vi.useRealTimers();
});

describe('what is typed elsewhere in a thread, with no room to save it', () => {
  it('is said once in its message box: a comment, a linked project\'s too, an answer and a commit message', async () => {
    const { unsentStore } = await import('./unsent.svelte.js');
    const { reviewStore, linkedReviewKey } = await import('./review.svelte.js');
    const { threadCommentStore } = await import('./threadComments.svelte.js');
    const { COMMIT_MESSAGE, saveTyped } = await import('../lib/typed-text.js');
    const line = { filePath: 'a.ts', side: 'new' as const, startLine: 1, endLine: 1, snippet: 'x', body: 'Why?' };
    const restore = room(10);
    try {
      reviewStore.addComment('own', line);
      reviewStore.openDraft(linkedReviewKey('linked', '/code/billing'), line);
      threadCommentStore.add('thread', { msgId: 'm1', messageUuid: 'u1', quote: { exact: 'x', prefix: '', suffix: '' }, at: 0, passage: 'x', body: 'Yes' });
      saveTyped('answer', 'r1', 'Postgres', 'answer');
      saveTyped('commit', COMMIT_MESSAGE, 'Fix it', 'commit message');
      const comments = { text: "There isn't room to save your comments, so they will be lost if Grove Bench closes.", isError: true };
      expect(unsentStore.notices).toEqual({
        own: comments, linked: comments, thread: comments,
        answer: { text: "There isn't room to save your answer, so it will be lost if Grove Bench closes.", isError: true },
        commit: { text: "There isn't room to save your commit message, so it will be lost if Grove Bench closes.", isError: true },
      });
      unsentStore.takeNotice('own');
      reviewStore.addComment('own', line);
      // Nothing of the user's own words in a viewed mark.
      reviewStore.setViewed('marks', 'a.ts', 'h1', true);
      expect(unsentStore.notices.own).toBeUndefined();
      expect(unsentStore.notices.marks).toBeUndefined();
    } finally {
      restore();
    }
  });
});

/** localStorage with room for only `max` characters of values. */
function room(max: number) {
  const setItem = vi.mocked(localStorage.setItem);
  const real = setItem.getMockImplementation()!;
  setItem.mockImplementation((key, value) => {
    let used = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const other = localStorage.key(i)!;
      if (other !== key) used += localStorage.getItem(other)!.length;
    }
    if (used + value.length > max) throw new Error('QuotaExceededError');
    real(key, value);
  });
  return () => setItem.mockImplementation(real);
}

describe('unsentStore', () => {
  it('writes what is typed at most once a second, and at once when the window closes', async () => {
    const { unsentStore } = await start();
    let text = '';
    const writes = () => vi.mocked(localStorage.setItem).mock.calls.filter(([k]) => k === TEXT_KEY).length;
    const before = writes();
    for (const char of 'hello') {
      text += char;
      unsentStore.save(SID, () => message(text));
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(writes()).toBe(before);
    await vi.advanceTimersByTimeAsync(1000);
    expect(writes()).toBe(before + 1);
    expect(unsentStore.load(SID)?.text).toBe('hello');

    unsentStore.save(SID, () => message('hello again'));
    close();
    expect((await start()).unsentStore.loadThreads()).toEqual({ [SID]: message('hello again') });
  });

  it('writes the files only when they change, not with every key', async () => {
    const { unsentStore } = await start();
    const files = [image()];
    unsentStore.save(SID, () => message('a', files));
    unsentStore.flush();
    const writes = () => vi.mocked(localStorage.setItem).mock.calls.filter(([k]) => k === FILES_KEY).length;
    const before = writes();
    unsentStore.save(SID, () => message('ab', files));
    unsentStore.flush();
    expect(writes()).toBe(before);
    expect(unsentStore.load(SID)).toEqual(message('ab', files));
    unsentStore.save(SID, () => message('ab'));
    unsentStore.flush();
    expect(unsentStore.load(SID)).toEqual(message('ab'));
  });

  it("drops an emptied message's copy without waiting", async () => {
    const { unsentStore } = await start();
    unsentStore.save(SID, () => message('a', [image()]));
    unsentStore.flush();
    unsentStore.save(SID, () => message(''));
    await settle();
    expect(localStorage.getItem(TEXT_KEY)).toBeNull();
    expect(localStorage.getItem(FILES_KEY)).toBeNull();
  });

  it('keeps the text, and the text files, of a message whose files are too big, and says so once in each box', async () => {
    const { unsentStore } = await start();
    unsentStore.save(SID, () => message('look', [image(1_100_000), notes]));
    unsentStore.flush();
    expect(unsentStore.load(SID)).toEqual(message('look', [notes]));
    expect(unsentStore.takeNotice(SID)).toMatchObject({ isError: false });

    unsentStore.save('s2', () => message('and', [image(1_100_000)]));
    unsentStore.save(SID, () => message('look again', [image(1_100_000)]));
    unsentStore.flush();
    expect(unsentStore.load('s2')).toEqual(message('and'));
    expect(unsentStore.takeNotice('s2')).toMatchObject({ isError: false });
    expect(unsentStore.notices).toEqual({});
  });

  it('gives text the room files take when storage is full, and says when there is none for it either', async () => {
    const { unsentStore } = await start();
    const restore = room(5000);
    try {
      unsentStore.save('s2', () => message('with a file', [image(4000)]));
      unsentStore.flush();
      expect(unsentStore.load('s2')?.attachments).toHaveLength(1);

      unsentStore.save(SID, () => message('x'.repeat(3000)));
      unsentStore.flush();
      expect(unsentStore.load(SID)?.text).toHaveLength(3000);
      expect(unsentStore.load('s2')).toEqual(message('with a file'));
      // Said where the file is, not where the text is typed.
      expect(unsentStore.notices).toEqual({ s2: { text: expect.stringContaining("isn't room any more"), isError: false } });

      unsentStore.save(SID, () => message('x'.repeat(6000)));
      unsentStore.flush();
      expect(unsentStore.notices[SID]).toMatchObject({ isError: true });
      // Better what was saved a moment ago than nothing.
      expect(unsentStore.load(SID)?.text).toHaveLength(3000);
    } finally {
      restore();
    }
  });

  it('saves files again that went to make room, once there is some, and takes the note back', async () => {
    const { unsentStore } = await start();
    const files = [image(4000)];
    const restore = room(5000);
    try {
      unsentStore.save('s2', () => message('with a file', files));
      unsentStore.flush();
      unsentStore.save(SID, () => message('x'.repeat(3000)));
      unsentStore.flush();

      // Still none.
      unsentStore.save('s2', () => message('with a file, still', files));
      unsentStore.flush();
      expect(unsentStore.load('s2')).toEqual(message('with a file, still'));
      expect(unsentStore.notices.s2).toBeDefined();

      unsentStore.forget(SID);
      unsentStore.save('s2', () => message('with a file, again', files));
      unsentStore.flush();
      expect(unsentStore.load('s2')).toEqual(message('with a file, again', files));
      expect(unsentStore.notices).toEqual({});
    } finally {
      restore();
    }
  });

  it('lets go of the largest files first, and only as many as it takes', async () => {
    const { unsentStore } = await start();
    const restore = room(5000);
    try {
      unsentStore.save('s2', () => message('small', [image(500)]));
      unsentStore.save('s3', () => message('large', [image(3500)]));
      unsentStore.flush();
      unsentStore.save(SID, () => message('x'.repeat(3000)));
      unsentStore.flush();
      expect(unsentStore.load('s2')?.attachments).toHaveLength(1);
      expect(unsentStore.load('s3')?.attachments).toEqual([]);
      expect(Object.keys(unsentStore.notices)).toEqual(['s3']);
    } finally {
      restore();
    }
  });

  it("gives the text of queues, first messages and messages put aside the boxes' room too", async () => {
    const { unsentStore } = await start();
    const { saveQueue, saveFirstMessage, loadQueues } = await import('../lib/queue-storage.js');
    const { promptStash } = await import('./promptStash.svelte.js');
    const text = 'q'.repeat(1000);
    const item = { displayText: text, outgoing: text };
    const saves: Array<[string, () => void, () => unknown]> = [
      ['queue', () => saveQueue('q', [{ ...item, id: '1' }]), () => loadQueues().q?.length],
      ['first message', () => saveFirstMessage('f', item), () => loadQueues().f?.length],
      ['put aside', () => promptStash.add('p', text, []), () => (JSON.parse(localStorage.getItem('grove-bench:prompt-stash:p') ?? '[]') as unknown[]).length],
    ];
    for (const [name, save, saved] of saves) {
      localStorage.clear();
      const restore = room(5000);
      try {
        unsentStore.save('s2', () => message('with a file', [image(4000)]));
        unsentStore.flush();
        save();
        expect(saved(), name).toBe(1);
        expect(unsentStore.load('s2'), name).toEqual(message('with a file'));
      } finally {
        restore();
      }
    }
  });

  it("skips what it can't read", async () => {
    const set = (id: string, text: string, files?: string) => {
      localStorage.setItem(`grove-bench:unsent:${id}`, text);
      if (files) localStorage.setItem(`grove-bench:unsent-files:${id}`, files);
    };
    set('bad', '{not json');
    set('newer', JSON.stringify({ v: 2, text: 'x' }));
    set('odd', JSON.stringify({ v: 1, text: 3 }));
    set('list', '[]');
    set('nothing', 'null');
    set('files', JSON.stringify({ v: 1, text: 'ok' }), JSON.stringify([null, { type: 'image', name: 'x' }, notes]));
    set('files-bad', JSON.stringify({ v: 1, text: 'ok too' }), '{');
    expect((await start()).unsentStore.loadThreads()).toEqual({ files: message('ok', [notes]), 'files-bad': message('ok too') });
  });
});

describe("a thread's message box over a restart", () => {
  it('comes back with its files, and not once it is sent or the thread is deleted', async () => {
    let app = await startApp();
    app.messageStore.setDraft(SID, 'half typed');
    app.messageStore.setAttachments(SID, [image()]);
    app.messageStore.setDraft('s2', 'other');
    close();

    app = await startApp();
    expect(app.messageStore.getDraft(SID)).toBe('half typed');
    expect(app.messageStore.getAttachments(SID)).toEqual([image()]);
    app.messageStore.setDraft(SID, '');
    app.messageStore.setAttachments(SID, []);
    app.messageStore.setDraft('s2', 'other, changed');
    app.messageStore.destroySession('s2');
    await settle();
    close();

    app = await startApp();
    expect(app.unsentStore.loadThreads()).toEqual({});
    expect(app.messageStore.getDraft(SID)).toBe('');
  });

  it('is what the box held before while a queued message is edited in it', async () => {
    let app = await startApp();
    app.messageStore.setIsRunning(SID, true);
    app.messageStore.submitMessage(SID, { displayText: 'queued', outgoing: 'queued', typed: message('queued', [notes]) });
    app.messageStore.setDraft(SID, 'half typed');
    app.messageStore.editQueuedMessage(SID, app.messageStore.getQueue(SID)[0].id);
    app.messageStore.setDraft(SID, 'queued, being edited');
    // Selected text sent to the box goes behind the edit too.
    app.messageStore.appendToPrompt(SID, 'and this');
    close();

    app = await startApp();
    expect(app.messageStore.getDraft(SID)).toBe('half typed\nand this');
    expect(app.messageStore.getAttachments(SID)).toEqual([]);
    // The queue has the message as it was changed.
    expect(app.messageStore.getQueue(SID).map((m) => m.displayText)).toEqual(['[notes.txt] queued, being edited']);
  });

  it('is left alone by a page of history read again', async () => {
    const { messageStore, unsentStore } = await startApp();
    messageStore.setDraft(SID, 'half typed');
    unsentStore.flush();
    messageStore.replayEvents(SID, [
      { type: 'user_message', text: 'old', uuid: 'u1' },
      { type: 'rewind', toMessageId: 'u1' },
    ]);
    unsentStore.flush();
    expect(unsentStore.load(SID)?.text).toBe('half typed');
  });

  it('comes back when the thread was rewound to it and the app died at once', async () => {
    const said = { type: 'user_message', text: 'old', uuid: 'u1' } as const;
    const rewound = { type: 'rewind', toMessageId: 'u1' } as const;
    let app = await startApp();
    app.messageStore.ingestEvent(SID, said);
    app.messageStore.ingestEvent(SID, rewound);

    app = await startApp();
    app.messageStore.replayEvents(SID, [said, rewound]);
    expect(app.messageStore.getDraft(SID)).toBe('old');

    // Emptied since, it stays so.
    app.messageStore.setDraft(SID, '');
    close();
    app = await startApp();
    app.messageStore.replayEvents(SID, [said, rewound]);
    expect(app.messageStore.getDraft(SID)).toBe('');
  });
});

describe("the new thread's message over a restart", () => {
  async function restartWith(change: (app: Awaited<ReturnType<typeof startApp>>) => void) {
    const app = await startApp();
    app.draftStore.open('/repo/one');
    change(app);
    await settle();
    close();
    return startApp();
  }

  it('comes back as it was, set aside', async () => {
    const { draftStore } = await restartWith((app) => {
      app.draftStore.setText('build it');
      app.draftStore.addAttachments([image()]);
      app.draftStore.setModel('opus');
      app.draftStore.setControl('effort', 'high');
      app.draftStore.toggleLinkedRepo('/repo/two');
      app.draftStore.setStart({ kind: 'existing', branch: 'feat/x', pr: { number: 7, title: 'X' } });
    });
    expect(draftStore.visible).toBe(false);
    draftStore.show();
    expect(draftStore.visible).toBe(true);
    expect(draftStore.draft).toEqual({
      repoPath: '/repo/one', agentId: 'claude-code', model: 'opus', controls: { effort: 'high' }, text: 'build it', attachments: [image()],
      linkedRepos: ['/repo/two'], start: { kind: 'existing', branch: 'feat/x', pr: { number: 7, title: 'X' } },
    });
  });

  it('is not kept without a message, or once it was discarded or sent', async () => {
    expect((await restartWith(() => {})).draftStore.draft).toBeNull();
    expect((await restartWith(({ draftStore }) => {
      draftStore.setText('no');
      draftStore.discardWithUndo();
    })).draftStore.draft).toBeNull();
    mockGroveBench.createSession.mockReturnValueOnce(new Promise(() => {}));
    const app = await restartWith(({ draftStore }) => {
      draftStore.setText('go');
      void draftStore.start();
    });
    expect(app.draftStore.draft).toBeNull();
    // Only as the thread's first message.
    expect(Object.values(app.messageStore.queuedBySession).flat().map((m) => m.displayText)).toEqual(['go']);
  });

  it('starts on the default agent, and says so, when its own was removed', async () => {
    const { draftStore } = await restartWith((app) => {
      app.draftStore.setText('build it');
      app.draftStore.draft!.agentId = 'gone-agent';
    });
    await draftStore.checkRestored();
    expect(draftStore.draft?.agentId).toBe('claude-code');
    expect(draftStore.error).toContain('(gone-agent) was removed, so it starts on Claude Agent');
    expect(draftStore.draft?.text).toBe('build it');
  });

  it('keeps the message of one whose project was removed, and of one that is damaged', async () => {
    const { draftStore, store } = await restartWith((app) => app.draftStore.setText('build it'));
    store.repos = ['/repo/two'];
    expect(await draftStore.start()).toBe(false);
    expect(draftStore.error).toContain('This project was removed. Pick another project');
    expect(draftStore.draft?.text).toBe('build it');

    localStorage.setItem('grove-bench:unsent:new-thread', JSON.stringify({ v: 1, text: 'still here', start: 5, controls: [1], linkedRepos: 'x', agentId: null }));
    expect((await startApp()).draftStore.draft).toEqual({
      repoPath: '', agentId: '', model: '', controls: {}, text: 'still here', attachments: [], start: { kind: 'new', branchName: '', baseBranch: '' },
    });
  });
});

describe('a message whose thread could not start', () => {
  it('waits over the empty box after a restart too, until it is taken back', async () => {
    const file = { name: 'a.txt', content: 'x', type: 'text' as const };
    let app = await startApp();
    let fail!: (e: Error) => void;
    mockGroveBench.createSession.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    app.draftStore.open('/repo/two');
    await settle();
    app.draftStore.setText('first');
    app.draftStore.addAttachments([file]);
    const started = app.draftStore.start();
    app.draftStore.open('/repo/one');
    app.draftStore.setText('second');
    fail(new Error('No'));
    await started;
    close();

    app = await startApp();
    expect(app.draftStore.draft?.text).toBe('second');
    expect(app.messageStore.draftBySession).toEqual({});
    const [refused] = app.draftStore.refusedDrafts;
    expect(refused).toMatchObject({ error: 'No', draft: { repoPath: '/repo/two', text: 'first', attachments: [file] } });

    app.draftStore.setText('');
    app.draftStore.takeBack(refused);
    await settle();
    close();
    app = await startApp();
    expect(app.draftStore.draft).toMatchObject({ repoPath: '/repo/two', text: 'first', attachments: [file] });
    expect(app.draftStore.refusedDrafts).toEqual([]);
  });
});

describe('a thread Grove Bench closed on while it was being set up', () => {
  const shot = image();
  beforeEach(() => { mockGroveBench.hasThread.mockResolvedValue(false); });
  afterEach(() => { mockGroveBench.hasThread.mockReset(); });
  /** Started with `text`, and the app gone before main had made it. */
  async function cutOff(app: Awaited<ReturnType<typeof startApp>>, text: string) {
    mockGroveBench.createSession.mockReturnValueOnce(new Promise(() => {}));
    app.draftStore.open('/repo/two');
    await settle();
    app.draftStore.setText(text);
    app.draftStore.addAttachments([shot]);
    app.draftStore.setControl('effort', 'high');
    app.draftStore.toggleLinkedRepo('/repo/one');
    app.draftStore.setStart({ kind: 'new', branchName: 'feat/x', baseBranch: 'dev' });
    void app.draftStore.start();
    return app.store.sessions[0].id;
  }
  const stash = async () => {
    const { NEXT_THREAD, promptStash } = await import('./promptStash.svelte.js');
    return { promptStash, next: () => promptStash.list(NEXT_THREAD).map((p) => p.text) };
  };

  it('has its message come back as it was set up, once, and the rest for the next thread', async () => {
    let app = await startApp();
    const id = await cutOff(app, 'build it');
    app.messageStore.submitMessage(id, { displayText: 'then this', outgoing: 'then this' });
    app.messageStore.setDraft(id, 'half typed');
    (await stash()).promptStash.add(id, 'put aside', []);
    close();

    mockGroveBench.createSession.mockClear();
    app = await startApp();
    await app.draftStore.recoverUnstarted();
    expect(mockGroveBench.hasThread).toHaveBeenCalledWith(id);
    expect(app.draftStore.refusedDrafts).toMatchObject([{
      error: 'Grove Bench closed before this thread was set up.',
      draft: {
        repoPath: '/repo/two', agentId: 'claude-code', text: 'build it', attachments: [shot], controls: { effort: 'high' },
        linkedRepos: ['/repo/one'], start: { kind: 'new', branchName: 'feat/x', baseBranch: 'dev' },
      },
    }]);
    expect((await stash()).next()).toEqual(['half typed', 'then this', 'put aside']);
    expect(app.store.error).toContain('Its message is kept in your next new thread');
    expect(app.messageStore.queuedBySession[id]).toBeUndefined();
    expect(app.unsentStore.loadThreads()).toEqual({});
    expect(mockGroveBench.createSession).not.toHaveBeenCalled();

    // The next time there is nothing more to bring back.
    app = await startApp();
    await app.draftStore.recoverUnstarted();
    expect(app.draftStore.refusedDrafts).toHaveLength(1);
    expect((await stash()).next()).toHaveLength(3);
    expect(app.store.error).toBeNull();
  });

  it('is left alone when main has it, or cannot say, and when it was started in this run', async () => {
    let app = await startApp();
    const id = await cutOff(app, 'build it');
    for (const answer of [() => Promise.resolve(true), () => Promise.reject(new Error('The manifest could not be read'))]) {
      mockGroveBench.hasThread.mockImplementationOnce(answer);
      app = await startApp();
      await app.draftStore.recoverUnstarted();
      expect(app.draftStore.refusedDrafts).toEqual([]);
      expect(app.messageStore.getQueue(id).map((m) => m.typed?.text)).toEqual(['build it']);
      expect(app.messageStore.isQueuePaused(id)).toBe(true);
    }
    localStorage.clear();
    app = await startApp();
    await cutOff(app, 'another');
    mockGroveBench.hasThread.mockClear();
    await app.draftStore.recoverUnstarted();
    expect(mockGroveBench.hasThread).not.toHaveBeenCalled();
  });

  it('puts the thread in its group, and notes it on its follow-up, when main made it after all', async () => {
    let app = await startApp();
    mockGroveBench.createSession.mockReturnValueOnce(new Promise(() => {}));
    app.draftStore.open('/repo/two');
    await settle();
    app.draftStore.setText('build it');
    Object.assign(app.draftStore.draft!, { newGroupName: 'Login', followUpId: 'f1' });
    void app.draftStore.start();
    const [thread] = app.store.sessions;
    close();

    const restart = async () => {
      app = await startApp();
      const { groupStore } = await import('./groups.svelte.js');
      app.store.sessions = [{ ...thread, status: 'stopped' }];
      mockGroveBench.hasThread.mockResolvedValueOnce(true);
      return groupStore;
    };
    // The groups couldn't be read: nothing is lost by that.
    await restart();
    await app.draftStore.recoverUnstarted();
    expect(mockGroveBench.followUpStarted).not.toHaveBeenCalled();

    const groupStore = await restart();
    await groupStore.load();
    await app.draftStore.recoverUnstarted();
    expect(groupStore.groups).toMatchObject([{ name: 'Login', sessionIds: [thread.id] }]);
    expect(mockGroveBench.followUpStarted).toHaveBeenCalledExactlyOnceWith('f1', thread.id);
    expect(app.messageStore.getQueue(thread.id).map((m) => m.outgoing)).toEqual(['build it']);

    // Taken out of the group since: it stays out.
    const again = await restart();
    await again.load();
    await app.draftStore.recoverUnstarted();
    expect(again.groups).toEqual([]);
    expect(app.messageStore.getQueue(thread.id).map((m) => m.outgoing)).toEqual(['build it']);
  });

  it('goes again under the uuid it first went with, which main has on its way', async () => {
    let app = await startApp();
    mockGroveBench.createSession.mockResolvedValueOnce({ branch: 'feat/x', agentType: 'claude-code' } as never);
    app.draftStore.open('/repo/two');
    await settle();
    app.draftStore.setText('build it');
    await app.draftStore.start();
    const { id } = app.store.sessions[0];
    const { uuid } = mockGroveBench.sendMessage.mock.calls.at(-1)![4]!;
    expect(uuid).toMatch(new RegExp(`^${id}-`));
    close();

    app = await startApp();
    mockGroveBench.sendMessage.mockClear();
    app.messageStore.resumeQueue(id);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledExactlyOnceWith(id, 'build it', undefined, undefined, { uuid });
  });

  it('comes back from an older version too, which saved only the message, and says which files are gone', async () => {
    localStorage.setItem('grove-bench:first-message:0ld', JSON.stringify({
      v: 1, items: [{ id: 'first-0ld', displayText: 'old one', outgoing: 'old one', first: true, lost: ['big.png'] }],
    }));
    const app = await startApp();
    app.store.repos = ['/repo/one'];
    await app.draftStore.recoverUnstarted();
    const [refused] = app.draftStore.refusedDrafts;
    expect(refused).toMatchObject({ error: expect.stringContaining('big.png'), draft: { repoPath: '/repo/one', text: 'old one', attachments: [], start: { kind: 'new' } } });
    app.draftStore.takeBack(refused);
    await settle();
    expect(app.draftStore.draft).toMatchObject({ text: 'old one', agentId: 'claude-code' });
  });
});
