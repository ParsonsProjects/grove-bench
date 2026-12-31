/** The keys and lists of both message boxes: a thread's (PromptEditor) and a
 *  new thread's (DraftPane). */
import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';

import DraftPane from './DraftPane.svelte';
import PromptEditor from './PromptEditor.svelte';
import { messageStore } from '../stores/messages.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';
import { promptStash } from '../stores/promptStash.svelte.js';
import { store as sessionStore } from '../stores/sessions.svelte.js';
import { threadCommentStore } from '../stores/threadComments.svelte.js';
import { mockGroveBench } from '../__mocks__/setup.js';

/** The @ list's files are remembered per thread, so each test has its own. */
let SID = '';
let threads = 0;

beforeEach(() => {
  SID = `keys-${threads++}`;
  vi.clearAllMocks();
  messageStore.destroyAllSessions();
  messageStore.messagesBySession = { [SID]: [] };
  mockGroveBench.listFiles.mockResolvedValue(['src/app.ts', 'src/apple.ts', 'README.md']);
  mockGroveBench.readFile.mockResolvedValue('content');
  sessionStore.sessions = [{ id: SID, branch: 'grove/me', repoPath: '/repo', status: 'running' }];
});

afterEach(() => {
  cleanup();
  threadCommentStore.clear(SID);
  promptStash.clear(SID);
  sessionStore.sessions = [];
  draftStore.discard();
});

/** What the thread's agent says it can do. */
function commands(...names: string[]) {
  messageStore.setSystemInfo(SID, { tools: [], agents: [], skills: [], slashCommands: names, mcpServers: [] });
}

const messageBox = () => document.querySelector('textarea')!;

/** Type `text`, as if the box held nothing before. */
async function type(text: string, box = messageBox()) {
  box.focus();
  box.value = text;
  box.setSelectionRange(text.length, text.length);
  await fireEvent.input(box);
  return box;
}

const press = (key: string, more: KeyboardEventInit = {}) => fireEvent.keyDown(messageBox(), { key, ...more });
const listed = () => screen.queryAllByRole('option').map((o) => o.textContent!.trim());
const chosen = () => screen.queryAllByRole('option', { selected: true }).map((o) => o.textContent!.trim());
const sentTexts = () => mockGroveBench.sendMessage.mock.calls.map((c) => c[1] as string);

describe('a message that starts with a path', () => {
  const text = '/api/users returns 500, see @src/app.ts';

  it('takes the files it names, attachments and comments, as any other', async () => {
    commands('compact', 'review');
    messageStore.setAttachments(SID, [{ type: 'text', name: 'log.txt', content: 'boom' }]);
    threadCommentStore.add(SID, { msgId: 'm1', messageUuid: 'u1', quote: { exact: 'x', prefix: '', suffix: '' }, at: 0, passage: 'Use Redis?', body: 'No.' });
    render(PromptEditor, { sessionId: SID });
    await type(`${text} `);
    await press('Enter');

    await waitFor(() => expect(sentTexts()).toHaveLength(1));
    expect(sentTexts()[0]).toContain('<file path="log.txt"');
    expect(sentTexts()[0]).toContain('<file path="src/app.ts"');
    expect(sentTexts()[0]).toContain('> Use Redis?\n\nNo.');
    expect(threadCommentStore.list(SID)).toEqual([]);
  });

  it('can be steered and merged in the queue', async () => {
    messageStore.setIsRunning(SID, true);
    render(PromptEditor, { sessionId: SID });
    for (const message of ['/api/users returns 500', '/api/teams too']) {
      await type(message);
      await press('Enter');
    }
    expect(messageStore.getQueue(SID).map((m) => messageStore.canSteerQueued(m))).toEqual([true, true]);
    expect(messageStore.queueMergeBlocker(SID)).toBeNull();
  });

  it("leaves the agent's own commands as they were", async () => {
    commands('review');
    const submit = vi.spyOn(messageStore, 'submitCommand').mockReturnValue('sent');
    messageStore.setAttachments(SID, [{ type: 'text', name: 'log.txt', content: 'boom' }]);
    render(PromptEditor, { sessionId: SID });
    for (const command of ['/review this', '/rewind ']) {
      await type(command);
      await press('Enter');
      expect(await screen.findByText(/^A slash command can't take attached files/)).toBeInTheDocument();
    }
    await fireEvent.click(screen.getByRole('button', { name: /Remove log\.txt/ }));
    await press('Enter');
    expect(submit).toHaveBeenCalledExactlyOnceWith(SID, '/rewind');
    submit.mockRestore();
  });
});

describe('a command the agent has not listed', () => {
  it('goes as typed, with nothing ahead of it, and takes no files', async () => {
    commands('compact', 'review');
    render(PromptEditor, { sessionId: SID });
    for (const command of ['/new-skill @src/app.ts', '/3d-review @src/app.ts']) {
      messageStore.isRunning = {};
      await type(`${command} `);
      await press('Enter');
      expect(sentTexts().at(-1)).toBe(command);
    }
    expect(mockGroveBench.readFile).not.toHaveBeenCalled();
    messageStore.isRunning = {};
    messageStore.setAttachments(SID, [{ type: 'text', name: 'log.txt', content: 'boom' }]);
    cleanup();
    render(PromptEditor, { sessionId: SID });
    await type('/new-skill now');
    await press('Enter');
    expect(await screen.findByText(/^A slash command can't take attached files/)).toBeInTheDocument();
    expect(sentTexts()).toHaveLength(2);
  });
});

describe('a message that names a file', () => {
  /** Reads that finish when the test says so. */
  function slowReads() {
    const done: ((text: string) => void)[] = [];
    mockGroveBench.readFile.mockImplementation(() => new Promise<string>((r) => { done.push(r); }));
    return done;
  }

  it('keeps its place ahead of the messages after it', async () => {
    const done = slowReads();
    render(PromptEditor, { sessionId: SID });
    await type('first @src/app.ts ');
    await press('Enter');
    await type('second');
    await press('Enter');
    expect(messageBox().value).toBe('');
    done[0]('the code');

    await waitFor(() => expect(sentTexts()).toHaveLength(1));
    expect(sentTexts()[0]).toBe('<file path="src/app.ts" length="8">\nthe code\n</file>\n\nfirst @src/app.ts');
    await waitFor(() => expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['second']));
  });

  it('saves a queued message at once, which goes when its file is read, and leaves what is typed since', async () => {
    const done = slowReads();
    messageStore.setIsRunning(SID, true);
    render(PromptEditor, { sessionId: SID });
    await type('queued');
    await press('Enter');
    await type('my draft');
    const { id } = messageStore.getQueue(SID)[0];
    messageStore.editQueuedMessage(SID, id);
    await waitFor(() => expect(messageBox().value).toBe('queued'));
    await type('queued, see @src/app.ts ');
    await press('Enter');

    await waitFor(() => expect(messageBox().value).toBe('my draft'));
    await type('my draft, longer');
    messageStore.setIsRunning(SID, false);
    messageStore.flushQueue(SID);
    expect(messageStore.sendQueuedNow(SID, id)).toBe(false);
    expect(sentTexts()).toEqual([]);

    done[0]('the code');
    await waitFor(() => expect(sentTexts()).toHaveLength(1));
    expect(sentTexts()[0]).toContain('the code\n</file>\n\nqueued, see @src/app.ts');
    expect(messageBox().value).toBe('my draft, longer');
    expect(messageStore.getQueue(SID)).toEqual([]);
  });

  it('goes without a file that never finishes reading', async () => {
    slowReads();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      render(PromptEditor, { sessionId: SID });
      await type('see @src/app.ts ');
      await press('Enter');
      await vi.advanceTimersByTimeAsync(15_000);
      expect(sentTexts()).toHaveLength(1);
      expect(sentTexts()[0]).toContain('(could not read)');
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't go to a thread deleted meanwhile", async () => {
    const done = slowReads();
    render(PromptEditor, { sessionId: SID });
    await type('see @src/app.ts ');
    await press('Enter');
    messageStore.destroySession(SID);
    done[0]('the code');
    await new Promise((r) => setTimeout(r));
    expect(sentTexts()).toEqual([]);
  });
});

describe('a file still being read when the message in the box changes', () => {
  /** A file whose text comes when the test says so. */
  function slowFile() {
    let finish!: () => void;
    const spy = vi.spyOn(FileReader.prototype, 'readAsText').mockImplementation(function (this: FileReader) {
      finish = () => {
        Object.defineProperty(this, 'result', { value: 'steps' });
        this.onload?.(new ProgressEvent('load') as ProgressEvent<FileReader>);
      };
    });
    onTestFinished(() => spy.mockRestore());
    const file = new File(['steps'], 'notes.md', { type: 'text/markdown' });
    return { transfer: { types: ['Files'], files: [file], getData: () => '' }, started: () => waitFor(() => expect(finish).toBeDefined()), finish: () => finish() };
  }

  it('is put aside, not added to a queued message opened meanwhile', async () => {
    const file = slowFile();
    messageStore.setIsRunning(SID, true);
    render(PromptEditor, { sessionId: SID });
    await type('queued');
    await press('Enter');
    await type('look at this');
    await fireEvent.drop(messageBox(), { dataTransfer: file.transfer });
    await file.started();
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    await waitFor(() => expect(messageBox().value).toBe('queued'));
    file.finish();

    expect(await screen.findByText(/^Put aside: notes\.md\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove notes.md' })).not.toBeInTheDocument();
    expect(promptStash.list(SID)).toMatchObject([{ text: '', attachments: [{ name: 'notes.md', content: 'steps' }] }]);
  });

  it('stays with the new thread it was for', async () => {
    const file = slowFile();
    draftStore.open('/repo/one');
    render(DraftPane);
    await fireEvent.drop(messageBox(), { dataTransfer: file.transfer });
    await file.started();
    const first = draftStore.draft!;
    draftStore.discard();
    draftStore.open('/repo/two');
    file.finish();
    await waitFor(() => expect(first.attachments.map((f) => f.name)).toEqual(['notes.md']));
    expect(draftStore.draft?.attachments).toEqual([]);
  });
});

describe('Ctrl+C with nothing selected', () => {
  const ctrlC = { key: 'c', code: 'KeyC', ctrlKey: true };

  it('puts the message aside, files and all, and says how to get it back', async () => {
    messageStore.setAttachments(SID, [{ type: 'text', name: 'log.txt', content: 'boom' }]);
    render(PromptEditor, { sessionId: SID });
    await type('a long message');
    expect(await fireEvent.keyDown(messageBox(), ctrlC)).toBe(false);
    expect(messageBox().value).toBe('');
    expect(promptStash.list(SID)).toMatchObject([{ text: 'a long message', attachments: [{ name: 'log.txt' }] }]);
    expect(screen.getByText('Put aside. Alt+S in the empty box brings it back.')).toBeInTheDocument();

    // The empty box has nothing to put aside, and nothing comes back.
    expect(await fireEvent.keyDown(messageBox(), ctrlC)).toBe(true);
    expect(promptStash.list(SID)).toHaveLength(1);
    expect(messageBox().value).toBe('');
  });

  it('leaves copying, and the letters AltGr types, alone', async () => {
    render(PromptEditor, { sessionId: SID });
    const box = await type('a long message');
    box.setSelectionRange(0, 6);
    expect(await fireEvent.keyDown(box, ctrlC)).toBe(true);
    box.setSelectionRange(3, 3);
    for (const more of [{ altKey: true }, { shiftKey: true }]) expect(await fireEvent.keyDown(box, { ...ctrlC, ...more })).toBe(true);
    expect(box.value).toBe('a long message');
    expect(promptStash.list(SID)).toEqual([]);
  });

  it('keeps a queued message being edited, and the draft behind it', async () => {
    messageStore.setIsRunning(SID, true);
    render(PromptEditor, { sessionId: SID });
    await type('queued');
    await press('Enter');
    await type('my draft');
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    await waitFor(() => expect(messageBox().value).toBe('queued'));
    await type('queued, edited');
    await fireEvent.keyDown(messageBox(), ctrlC);
    expect(messageBox().value).toBe('queued, edited');
    expect(screen.getByText('Finish editing the queued message first.')).toBeInTheDocument();
    await press('Escape');
    await waitFor(() => expect(messageBox().value).toBe('my draft'));
  });
});

describe('the lists over a thread\'s box', () => {
  const submitCommand = () => {
    const submit = vi.spyOn(messageStore, 'submitCommand').mockReturnValue('sent');
    onTestFinished(() => submit.mockRestore());
    return submit;
  };

  it('close when the box is given other text, so Enter runs nothing on it', async () => {
    const submit = submitCommand();
    commands('review');
    messageStore.setIsRunning(SID, true);
    render(PromptEditor, { sessionId: SID });
    await type('queued');
    await press('Enter');
    await type('/re');
    expect(listed()).toContain('/review');
    messageStore.editQueuedMessage(SID, messageStore.getQueue(SID)[0].id);
    await waitFor(() => expect(messageBox().value).toBe('queued'));
    expect(listed()).toEqual([]);
    await press('Enter');
    expect(submit).not.toHaveBeenCalled();
    expect(messageStore.getQueue(SID).map((m) => m.outgoing)).toEqual(['queued']);
  });

  it('close when text is added to what was typed', async () => {
    const submit = submitCommand();
    commands('review');
    render(PromptEditor, { sessionId: SID });
    for (const [typed, row] of [['/re', '/review'], ['see @app', 'app.ts src/']] as const) {
      await type(typed);
      await waitFor(() => expect(listed()).toContain(row));
      messageStore.requestPromptInsert(SID, 'a passage');
      await waitFor(() => expect(messageBox().value).toBe(`${typed}\na passage`));
      expect(listed()).toEqual([]);
    }
    expect(submit).not.toHaveBeenCalled();
  });

  it('stay closed for a suggestion taken with Tab', async () => {
    messageStore.promptSuggestionBySession = { [SID]: '/clear' };
    render(PromptEditor, { sessionId: SID });
    messageBox().focus();
    await press('Tab');
    expect(messageBox().value).toBe('/clear');
    expect(listed()).toEqual([]);
  });

  it('close when the box is left, and stay for another window', async () => {
    commands('review');
    render(PromptEditor, { sessionId: SID });
    const box = await type('/re');
    await fireEvent.blur(box);
    expect(listed()).not.toEqual([]);
    box.blur();
    await tick();
    expect(listed()).toEqual([]);

    await type('see @app');
    await waitFor(() => expect(listed()).not.toEqual([]));
    // The scrollbar and headings don't take the cursor from the box.
    expect(await fireEvent.mouseDown(screen.getByRole('listbox'))).toBe(false);
    box.blur();
    await tick();
    expect(listed()).toEqual([]);
  });

  it('put the command of that name first, then those that start with it', async () => {
    const submit = submitCommand();
    commands('code-review', 'review-pr', 'review');
    render(PromptEditor, { sessionId: SID });
    await type('/review');
    expect(listed()).toEqual(['/review', '/review-pr', '/code-review']);
    await press('Enter');
    expect(submit).toHaveBeenCalledExactlyOnceWith(SID, '/review');
  });

  it('keep the row chosen when commands arrive, and never pick one unseen', async () => {
    const submit = submitCommand();
    render(PromptEditor, { sessionId: SID });
    await type('/re');
    expect(chosen()).toEqual(['/rewind Rewind to a previous checkpoint']);
    commands('re', 'review');
    await tick();
    expect(listed()[0]).toBe('/re');
    expect(chosen()).toEqual(['/rewind Rewind to a previous checkpoint']);

    await press('ArrowDown');
    expect(chosen()).toEqual(['/review']);
    commands('re', 'release');
    await tick();
    expect(chosen()).toEqual([]);
    await press('Enter');
    expect(submit).not.toHaveBeenCalled();
    expect(chosen()).toEqual(['/re']);
    await press('Enter');
    expect(submit).toHaveBeenCalledExactlyOnceWith(SID, '/re');
  });

  it('start over when more is typed', async () => {
    commands('review', 'review-pr');
    render(PromptEditor, { sessionId: SID });
    await type('/r');
    await press('ArrowDown');
    expect(chosen()).toEqual(['/review']);
    await type('/rev');
    await press('ArrowDown');
    expect(chosen()).toEqual(['/review-pr']);
    await type('/revi');
    expect(chosen()).toEqual(['/review']);
  });

  it('keep the file chosen when a newer listing moves it', async () => {
    render(PromptEditor, { sessionId: SID });
    await type('@app');
    await waitFor(() => expect(chosen()).toEqual(['app.ts src/']));
    await type('');
    let arrive!: (paths: string[]) => void;
    mockGroveBench.listFiles.mockReturnValueOnce(new Promise((r) => { arrive = r; }));
    await type('@app');
    await waitFor(() => expect(chosen()).toEqual(['app.ts src/']));
    arrive(['app', 'src/app.ts', 'src/apple.ts']);
    await waitFor(() => expect(listed()[0]).toBe('app'));
    expect(chosen()).toEqual(['app.ts src/']);
    await press('Enter');
    expect(messageBox().value).toBe('@src/app.ts ');
  });

  it("don't send a half-typed name while the files are listed", async () => {
    let arrive!: (paths: string[]) => void;
    mockGroveBench.listFiles.mockReturnValueOnce(new Promise((r) => { arrive = r; }));
    render(PromptEditor, { sessionId: SID });
    await type('see @app');
    await screen.findByText('Loading files...');
    for (const key of ['Enter', 'Tab', 'ArrowUp']) expect(await press(key)).toBe(false);
    expect(messageBox().value).toBe('see @app');
    arrive(['src/app.ts']);
    await waitFor(() => expect(chosen()).toEqual(['app.ts src/']));
    await press('Enter');
    expect(messageBox().value).toBe('see @src/app.ts ');
    expect(sentTexts()).toEqual([]);
  });

  it("don't send with the Enter that picked, still held", async () => {
    render(PromptEditor, { sessionId: SID });
    await type('see @app');
    await waitFor(() => expect(chosen()).toEqual(['app.ts src/']));
    await press('Enter');
    await press('Enter', { repeat: true });
    expect(messageBox().value).toBe('see @src/app.ts ');
    expect(sentTexts()).toEqual([]);
    await press('Enter');
    await waitFor(() => expect(sentTexts()).toHaveLength(1));
  });

  it("don't open for an @ inside a word", async () => {
    render(PromptEditor, { sessionId: SID });
    const box = await type('ask me@app');
    expect(box).not.toHaveAttribute('role', 'combobox');
    await press('Enter');
    await waitFor(() => expect(sentTexts()).toHaveLength(1));
  });
});

describe("the lists over a new thread's box", () => {
  const skill = (name: string) => ({ name, description: '', source: 'project' as const });

  beforeEach(async () => {
    sessionStore.sessions = [];
    agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: {}, isDefault: true }];
    agentsStore.loaded = true;
    mockGroveBench.listAgentSkills.mockResolvedValue(['code-review', 'review-pr', 'review'].map(skill));
    draftStore.forgetSkills();
    draftStore.open('/repo/one');
    render(DraftPane);
    await waitFor(() => expect(draftStore.skills).toHaveLength(3));
  });
  afterEach(() => { mockGroveBench.listAgentSkills.mockResolvedValue([]); });

  it('put the skill of that name first, and keep the row chosen when skills arrive', async () => {
    await type('/review');
    expect(listed()).toEqual(['/review', '/review-pr', '/code-review']);
    await press('ArrowDown');
    expect(chosen()).toEqual(['/review-pr']);
    draftStore.skills = ['review-all', 'review-pr'].map(skill);
    await tick();
    expect(listed()).toEqual(['/review-all', '/review-pr']);
    expect(chosen()).toEqual(['/review-pr']);
    draftStore.skills = [skill('review-all')];
    await tick();
    expect(chosen()).toEqual([]);
    await press('Enter');
    expect(messageBox().value).toBe('/review');
    expect(chosen()).toEqual(['/review-all']);
  });

  it('close when the box is given other text, or left', async () => {
    await type('/re');
    expect(listed()).not.toEqual([]);
    draftStore.setText('/review the parser');
    await tick();
    expect(listed()).toEqual([]);

    const box = await type('/re');
    expect(listed()).not.toEqual([]);
    box.blur();
    await tick();
    expect(listed()).toEqual([]);
  });

  it("don't start the thread with an Enter still held", async () => {
    const start = vi.spyOn(draftStore, 'start').mockResolvedValue(undefined as never);
    onTestFinished(() => start.mockRestore());
    await type('Fix it');
    await press('Enter', { repeat: true });
    expect(start).not.toHaveBeenCalled();
  });
});
