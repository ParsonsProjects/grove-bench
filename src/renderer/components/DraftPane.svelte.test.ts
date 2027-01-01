import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import DraftPane from './DraftPane.svelte';
import { clearOpenPrsForTests } from '../lib/open-prs.js';
import { NEW_THREAD, unsentStore } from '../stores/unsent.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import type { AgentPrerequisiteStatus, AgentSummary, PrerequisiteStatus, PrReference } from '../../shared/types.js';

const claude: AgentSummary = { id: 'claude-code', displayName: 'Claude Agent', capabilities: { permissionModes: true }, isDefault: true };
const codex: AgentSummary = { id: 'codex', displayName: 'Codex', capabilities: {} };

const agentStatus = (authenticated: boolean, label: string): AgentPrerequisiteStatus => ({
  available: true,
  authenticated,
  apiKey: { label, helpUrl: 'https://example.com/keys', saved: false, canStore: true },
});

function status(claudeIn: boolean, codexIn?: boolean): PrerequisiteStatus {
  return {
    git: { available: true, meetsMinimum: true },
    agents: {
      'claude-code': agentStatus(claudeIn, 'Anthropic API key'),
      ...(codexIn === undefined ? {} : { codex: agentStatus(codexIn, 'OpenAI API key') }),
    },
  };
}

function createSessionMock() {
  return (mockGroveBench as unknown as { createSession: ReturnType<typeof vi.fn> }).createSession;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  vi.clearAllMocks();
  store.repos = ['/repo/one'];
  store.sessions = [];
  store.activeSessionId = null;
  store.prerequisites = status(true);
  agentsStore.list = [claude];
  agentsStore.loaded = true;
  mockGroveBench.checkPrerequisites.mockResolvedValue(status(false));
  mockGroveBench.getModels.mockResolvedValue([{ id: 'opus', label: 'Opus' }]);
  mockGroveBench.getAdapterControls.mockResolvedValue([]);
  // No skills unless a test gives some: clearAllMocks keeps the skills tests'
  // list, and CI shuffles the order (the placeholder names skills).
  mockGroveBench.listAgentSkills.mockResolvedValue([]);
  (mockGroveBench as unknown as { createSession: ReturnType<typeof vi.fn> }).createSession = vi.fn()
    .mockResolvedValue({ id: 'new1', branch: 'grove/new1', agentType: 'claude-code' });
  draftStore.discard();
  draftStore.refusedDrafts = [];
  store.clearError();
  draftStore.forgetSkills();
  draftStore.open('/repo/one');
  await settle();
});

afterEach(() => {
  cleanup();
  draftStore.discard();
  store.repos = [];
  store.sessions = [];
  store.prerequisites = null;
  agentsStore.list = [];
  agentsStore.loaded = false;
});

describe('DraftPane', () => {
  it('focuses the message box, and says where the thread will run', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await waitFor(() => expect(box).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Where this thread runs: one, new branch' })).toHaveAttribute('title', expect.stringContaining('new branch from main, in a separate copy'));
  });

  it('starts on Enter and sends the message', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await fireEvent.input(box, { target: { value: 'Fix API-12 login crash' } });
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(createSessionMock()).toHaveBeenCalled());
    // The thread's id is picked by the draft store and sent with the create.
    const { id } = createSessionMock().mock.calls[0][0];
    await waitFor(() => expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(id, 'Fix API-12 login crash', undefined, undefined, { uuid: expect.any(String) }));
  });

  it('starts in the background on Alt+Enter, leaving an empty draft in its place', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    expect(screen.getByRole('button', { name: 'Start' })).toHaveAttribute('title', expect.stringContaining('Alt+Enter starts it in the background'));
    await fireEvent.input(box, { target: { value: 'Fix the crash' } });
    await fireEvent.keyDown(box, { key: 'Enter', altKey: true });
    await waitFor(() => expect(mockGroveBench.sendMessage).toHaveBeenCalled());
    expect(store.activeSessionId).toBeNull();
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo/one', text: '' });
    await waitFor(() => expect(screen.getByLabelText('First message')).toHaveValue(''));
  });

  it('starts one thread when Alt+Enter is held or pressed twice', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await fireEvent.input(box, { target: { value: 'Fix the crash' } });
    await fireEvent.keyDown(box, { key: 'Enter', altKey: true });
    await fireEvent.keyDown(box, { key: 'Enter', altKey: true, repeat: true });
    await fireEvent.keyDown(box, { key: 'Enter', altKey: true });
    await settle();
    expect(createSessionMock()).toHaveBeenCalledTimes(1);
  });

  it('offers a refused message over the empty box, and puts it back with why', async () => {
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_r, reject) => { fail = reject; }));
    render(DraftPane);
    const box = () => screen.getByLabelText('First message');
    const listed = () => screen.queryByRole('region', { name: "Couldn't start" });
    await fireEvent.input(box(), { target: { value: 'Fix the crash' } });
    await fireEvent.keyDown(box(), { key: 'Enter', altKey: true });
    await fireEvent.input(box(), { target: { value: 'Next job' } });
    fail(new Error('No such branch'));
    await waitFor(() => expect(draftStore.refusedDrafts).toHaveLength(1));
    expect(listed()).toBeNull();
    await fireEvent.input(box(), { target: { value: '' } });
    await fireEvent.click(await within((await waitFor(() => { expect(listed()).not.toBeNull(); return listed(); }))!).findByRole('button', { name: 'Fix the crash' }));
    expect(box()).toHaveValue('Fix the crash');
    expect(screen.getByRole('alert')).toHaveTextContent('No such branch');
    expect(listed()).toBeNull();
  });

  it('starts in the background on Alt+Enter from the larger editor too', async () => {
    render(DraftPane);
    await fireEvent.input(screen.getByLabelText('First message'), { target: { value: 'Fix the crash' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Expand the message box' }));
    await fireEvent.keyDown(within(await screen.findByRole('dialog')).getByRole('textbox'), { key: 'Enter', altKey: true });
    await waitFor(() => expect(mockGroveBench.sendMessage).toHaveBeenCalled());
    expect(store.activeSessionId).toBeNull();
    expect(draftStore.draft?.text).toBe('');
  });

  it('keeps Shift+Enter as a new line', async () => {
    render(DraftPane);
    await fireEvent.keyDown(screen.getByLabelText('First message'), { key: 'Enter', shiftKey: true });
    expect(createSessionMock()).not.toHaveBeenCalled();
  });

  it('shows a failed start and keeps the draft', async () => {
    createSessionMock().mockRejectedValue(new Error('Branch "x" already exists'));
    render(DraftPane);
    await fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already exists');
    expect(draftStore.draft).not.toBeNull();
  });

  it('discards the draft, keeping one with a message to undo', async () => {
    render(DraftPane);
    await fireEvent.input(screen.getByLabelText('First message'), { target: { value: 'Fix the crash' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(draftStore.draft).toBeNull();
    expect(draftStore.discarded?.text).toBe('Fix the crash');
  });

  it('discards an empty draft with nothing to undo', async () => {
    render(DraftPane);
    await fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(draftStore.draft).toBeNull();
    expect(draftStore.discarded).toBeNull();
  });
});

describe('DraftPane skills', () => {
  const skills = [
    { name: 'triage', description: 'Sort new issues', source: 'project' as const },
    { name: 'release-notes', description: 'Draft release notes', source: 'user' as const },
  ];

  // jsdom has neither: the menus fade, and the list scrolls to the pick.
  const realAnimate = Element.prototype.animate;
  const realScroll = Element.prototype.scrollIntoView;
  beforeEach(() => {
    mockGroveBench.listAgentSkills.mockResolvedValue(skills);
    // Each animation ends straight away, so a menu that fades out goes.
    Element.prototype.animate = vi.fn(() => {
      const animation = { onfinish: null as null | (() => void), cancel() {}, finished: Promise.resolve(), currentTime: 0 };
      queueMicrotask(() => animation.onfinish?.());
      return animation as unknown as Animation;
    });
    Element.prototype.scrollIntoView = function scrollIntoView() {};
  });

  afterEach(() => {
    cleanup();
    Element.prototype.animate = realAnimate;
    Element.prototype.scrollIntoView = realScroll;
  });

  it("lists the agent's skills on /, and Enter starts the message with the one picked", async () => {
    render(DraftPane);
    const box = screen.getByLabelText<HTMLTextAreaElement>('First message');
    await waitFor(() => expect(box.placeholder).toMatch(/\(\/ skills\)$/));
    await fireEvent.input(box, { target: { value: '/' } });
    expect(await screen.findByText('/triage')).toBeInTheDocument();
    expect(screen.getByText('/release-notes')).toBeInTheDocument();
    await fireEvent.keyDown(box, { key: 'ArrowDown' });
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(draftStore.draft?.text).toBe('Use the `release-notes` skill for this task.\n\n');
    expect(screen.queryByText('/triage')).toBeNull();
    expect(createSessionMock()).not.toHaveBeenCalled();
    await waitFor(() => expect(box.selectionStart).toBe(box.value.length));
  });

  it('narrows the list as you type, and starts as usual when nothing matches', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await fireEvent.input(box, { target: { value: '/rel' } });
    expect(await screen.findByText('/release-notes')).toBeInTheDocument();
    expect(screen.queryByText('/triage')).toBeNull();
    await fireEvent.input(box, { target: { value: '/compact' } });
    expect(await screen.findByText('No skill matches.')).toBeInTheDocument();
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(createSessionMock()).toHaveBeenCalled());
  });

  it('closes on Escape and on a space, keeping the text', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await fireEvent.input(box, { target: { value: '/' } });
    await screen.findByText('/triage');
    await fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByText('/triage')).toBeNull();
    expect(draftStore.draft?.text).toBe('/');
    await fireEvent.input(box, { target: { value: '/t' } });
    await screen.findByText('/triage');
    await fireEvent.input(box, { target: { value: '/t x' } });
    expect(screen.queryByText('/triage')).toBeNull();
  });

  it("doesn't say it's looking again once it knows there are none", async () => {
    mockGroveBench.listAgentSkills.mockResolvedValueOnce([]).mockReturnValueOnce(new Promise(() => {}));
    render(DraftPane);
    await waitFor(() => expect(mockGroveBench.listAgentSkills).toHaveBeenCalled());
    await settle();
    await fireEvent.input(screen.getByLabelText('First message'), { target: { value: '/' } });
    expect(await screen.findByText('Claude Agent has no skills in this project.')).toBeInTheDocument();
    expect(screen.queryByText('Looking for skills…')).toBeNull();
  });

  it("says it couldn't read the skills, with Try again, rather than that there are none", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockGroveBench.listAgentSkills.mockRejectedValue(new Error('EBUSY'));
    render(DraftPane);
    await fireEvent.input(screen.getByLabelText('First message'), { target: { value: '/' } });
    expect(await screen.findByText("Couldn't read Claude Agent's skills in this project.")).toBeInTheDocument();
    expect(screen.queryByText(/has no skills/)).toBeNull();
    mockGroveBench.listAgentSkills.mockResolvedValue(skills);
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('/triage')).toBeInTheDocument();
    warn.mockRestore();
  });

  it('says it is looking until the skills are in', async () => {
    let answer!: (list: typeof skills) => void;
    mockGroveBench.listAgentSkills.mockReturnValue(new Promise((r) => { answer = r; }));
    render(DraftPane);
    await fireEvent.input(screen.getByLabelText('First message'), { target: { value: '/' } });
    expect(await screen.findByText('Looking for skills…')).toBeInTheDocument();
    answer(skills);
    expect(await screen.findByText('/triage')).toBeInTheDocument();
  });

  it('adds a skill to a message already written, from a / typed before it', async () => {
    render(DraftPane);
    const box = screen.getByLabelText<HTMLTextAreaElement>('First message');
    await fireEvent.input(box, { target: { value: 'Fix the login bug' } });
    box.value = '/tri Fix the login bug';
    box.setSelectionRange(4, 4);
    await fireEvent.input(box);
    expect(await screen.findByText('/triage')).toBeInTheDocument();
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(draftStore.draft?.text).toBe('Use the `triage` skill for this task.\n\nFix the login bug');
    expect(createSessionMock()).not.toHaveBeenCalled();
  });
});

describe('DraftPane drag and drop', () => {
  // jsdom has no DataTransfer: fireEvent puts this object on the event.
  const dropped = (...files: File[]) => ({ dataTransfer: { types: ['Files'], files } });
  const notes = () => new File(['steps'], 'notes.md', { type: 'text/markdown' });

  it('attaches files dropped on the pane and sends them with the first message', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await fireEvent.dragOver(box, dropped(notes()));
    expect(screen.getByText('Drop files to attach')).toBeInTheDocument();
    await fireEvent.drop(box, dropped(notes()));
    expect(await screen.findByText('notes.md')).toBeInTheDocument();
    expect(screen.queryByText('Drop files to attach')).not.toBeInTheDocument();

    await fireEvent.input(box, { target: { value: 'Fix the crash' } });
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(mockGroveBench.sendMessage).toHaveBeenCalled());
    expect(mockGroveBench.sendMessage.mock.calls[0][1]).toBe('<file path="notes.md" length="5" attached="true">\nsteps\n</file>\n\nFix the crash');
  });

  it('leaves dragged text to the message box', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    // Not prevented, so the browser drops the text as usual.
    expect(await fireEvent.dragOver(box, { dataTransfer: { types: ['text/plain'] } })).toBe(true);
    expect(screen.queryByText('Drop files to attach')).not.toBeInTheDocument();
  });

  it('stops showing the drop target when the drag leaves the pane', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await fireEvent.dragOver(box, dropped(notes()));
    await fireEvent.dragLeave(box, { relatedTarget: null });
    expect(screen.queryByText('Drop files to attach')).not.toBeInTheDocument();
  });

  it('attaches files picked with the paperclip, and pasted images', async () => {
    const { container } = render(DraftPane);
    const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
    const press = vi.spyOn(input, 'click').mockImplementation(() => {});
    await fireEvent.click(screen.getByRole('button', { name: 'Attach files' }));
    expect(press).toHaveBeenCalled();
    await fireEvent.change(input, { target: { files: [notes()] } });
    expect(await screen.findByText('notes.md')).toBeInTheDocument();

    const shot = () => new File(['png'], 'image.png', { type: 'image/png' });
    const paste = () => {
      const file = shot();
      return fireEvent.paste(screen.getByLabelText('First message'), {
        clipboardData: { files: [file], items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }], getData: () => '' },
      });
    };
    // Prevented, so nothing is typed too. A second one is not taken for the first.
    expect(await paste()).toBe(false);
    await waitFor(() => expect(draftStore.draft?.attachments).toHaveLength(2));
    await paste();
    await waitFor(() => expect(draftStore.draft?.attachments).toHaveLength(3));
  });

  it('attaches long text pasted, but not with Ctrl+Shift+V or after a command', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    const paste = () => fireEvent.paste(box, { clipboardData: { items: [], getData: () => 'x'.repeat(40_000) } });
    expect(await paste()).toBe(false);
    expect(await screen.findByText(/^pasted-text-/)).toBeInTheDocument();
    expect(screen.getByText(/^Long text attached as pasted-text-/)).toBeInTheDocument();

    await fireEvent.keyDown(box, { key: 'V', ctrlKey: true, shiftKey: true });
    expect(await paste()).toBe(true);
    await fireEvent.input(box, { target: { value: '/review ' } });
    expect(await paste()).toBe(true);
    expect(draftStore.draft?.attachments).toHaveLength(1);
  });

  it('removes a dropped file', async () => {
    render(DraftPane);
    await fireEvent.drop(screen.getByLabelText('First message'), dropped(notes()));
    await fireEvent.click(await screen.findByRole('button', { name: 'Remove notes.md' }));
    expect(screen.queryByText('notes.md')).not.toBeInTheDocument();
    expect(draftStore.draft?.attachments).toEqual([]);
  });

  it('sends dropped files with nothing typed as the first message', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await fireEvent.drop(box, dropped(notes()));
    await screen.findByText('notes.md');
    const startButton = screen.getByRole('button', { name: 'Start' });
    expect(startButton).toBeEnabled();
    expect(startButton).toHaveAttribute('title', expect.stringMatching(/^Start the thread and send this message\./));
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(mockGroveBench.sendMessage).toHaveBeenCalled());
    expect(mockGroveBench.sendMessage.mock.calls[0][1]).toBe('<file path="notes.md" length="5" attached="true">\nsteps\n</file>');
  });

  it('keeps a files drag that has no files out of the message box', async () => {
    render(DraftPane);
    // Prevented, so the browser doesn't drop it into the box as text.
    expect(await fireEvent.drop(screen.getByLabelText('First message'), dropped())).toBe(false);
    expect(draftStore.draft?.attachments).toEqual([]);
  });

  describe('while files are being read', () => {
    /** Reads held until release() is called. */
    let held: (() => void)[] = [];
    const release = async () => {
      for (const read of held.splice(0)) read();
      await settle();
    };
    beforeEach(() => {
      held = [];
      vi.spyOn(FileReader.prototype, 'readAsText').mockImplementation(function (this: FileReader) {
        held.push(() => {
          Object.defineProperty(this, 'result', { value: 'steps' });
          this.onload?.(new ProgressEvent('load') as ProgressEvent<FileReader>);
        });
      });
    });
    afterEach(() => vi.restoreAllMocks());

    it('waits for them before starting', async () => {
      render(DraftPane);
      const box = screen.getByLabelText('First message');
      await fireEvent.input(box, { target: { value: 'Fix the crash' } });
      await fireEvent.drop(box, dropped(notes()));
      await settle();
      const startButton = screen.getByRole('button', { name: 'Start' });
      expect(startButton).toHaveAttribute('title', 'Reading the attached files…');
      await fireEvent.keyDown(box, { key: 'Enter' });
      expect(createSessionMock()).not.toHaveBeenCalled();

      await release();
      expect(screen.getByText('notes.md')).toBeInTheDocument();
      expect(startButton).toBeEnabled();
    });

    it('reads a second drop after the first, so the same file is attached once', async () => {
      render(DraftPane);
      const box = screen.getByLabelText('First message');
      await fireEvent.drop(box, dropped(notes()));
      await fireEvent.drop(box, dropped(notes()));
      await settle();
      await release(); // the first drop; the second is only read after it
      await release();
      expect(draftStore.draft?.attachments.map((f) => f.name)).toEqual(['notes.md']);
    });
  });

  it('asks for files to wait when the first message is a slash command', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await fireEvent.drop(box, dropped(notes()));
    await screen.findByText('notes.md');
    await fireEvent.input(box, { target: { value: '/review this' } });
    expect(screen.getByRole('button', { name: 'Start' })).toHaveAttribute(
      'title',
      "A slash command can't take attached files. Remove them, or send them in the next message.",
    );
  });
});

describe('DraftPane credentials', () => {
  it('asks for a key when the agent has none, and blocks starting', async () => {
    store.prerequisites = status(false);
    render(DraftPane);
    expect(await screen.findByLabelText('Anthropic API key')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    await waitFor(() => expect(mockGroveBench.checkPrerequisites).toHaveBeenCalled());
  });

  it('says why Enter does nothing while credentials are missing', async () => {
    store.prerequisites = status(false);
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toHaveAttribute('title', 'Add credentials above to start.'));
    expect(screen.queryByText('Add credentials above to start.')).toBeNull();
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByText('Add credentials above to start.')).toBeInTheDocument();
    expect(createSessionMock()).not.toHaveBeenCalled();
  });

  it('confirms when credentials turn up after a Re-check', async () => {
    const signedIn = status(true);
    signedIn.agents['claude-code'].email = 'sam@example.com';
    store.prerequisites = status(false);
    mockGroveBench.checkPrerequisites.mockResolvedValueOnce(status(false)).mockResolvedValue(signedIn);
    render(DraftPane);
    await fireEvent.click(await screen.findByRole('button', { name: 'Re-check' }));
    expect(await screen.findByText(/Signed in as sam@example.com\. You're ready to start\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start' })).not.toBeDisabled();
  });

  it('asks for a new key when the saved one was refused', async () => {
    const refused = status(true);
    refused.agents['claude-code'].apiKey = { label: 'Anthropic API key', helpUrl: 'https://example.com/keys', saved: true, canStore: true, rejected: true };
    store.prerequisites = refused;
    mockGroveBench.checkPrerequisites.mockResolvedValue(refused);
    render(DraftPane);
    expect(await screen.findByText(/couldn't sign in with the saved API key/)).toBeInTheDocument();
    expect(screen.getByText(/The saved key was refused/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
  });

  it('says git is missing in a new conversation, with a way to get it', async () => {
    store.prerequisites = { ...status(true), git: { available: false } };
    render(DraftPane);
    expect(await screen.findByText(/Git isn't installed/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Download Git' }));
    expect(mockGroveBench.openExternal).toHaveBeenCalledWith('https://git-scm.com/downloads');
  });

  it('checks the picked agent\'s own credentials', async () => {
    agentsStore.list = [claude, codex];
    store.prerequisites = status(true, false);
    mockGroveBench.checkPrerequisites.mockResolvedValue(status(true, false));
    render(DraftPane);
    expect(screen.getByRole('button', { name: 'Start' })).not.toBeDisabled();

    draftStore.setAgent('codex');
    expect(await screen.findByLabelText('OpenAI API key')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
  });
});

describe('DraftPane sign-in choices', () => {
  const cliSignIn = {
    accountLabel: 'Claude plan',
    accountDetail: 'Pro, Max, Team or Enterprise',
    cliName: 'Claude Code',
    command: 'claude',
    setupUrl: 'https://example.com/setup',
  };
  function withCli(available: boolean): PrerequisiteStatus {
    const s = status(false);
    s.agents['claude-code'] = {
      ...s.agents['claude-code'],
      available,
      cliSignIn,
      apiKey: { ...s.agents['claude-code'].apiKey!, billingNote: 'Billed per use, separately from any plan.' },
    };
    return s;
  }

  it('offers the plan sign-in first, then an API key with how it is billed', async () => {
    store.prerequisites = withCli(true);
    mockGroveBench.checkPrerequisites.mockResolvedValue(withCli(true));
    render(DraftPane);
    expect(await screen.findByText('Claude Agent runs on Claude Code, so it signs in the same way.')).toBeInTheDocument();
    const plan = await screen.findByRole('region', { name: 'Sign in with Claude Code' });
    expect(plan).toHaveTextContent('Use your Claude plan (Pro, Max, Team or Enterprise)');
    expect(plan).toHaveTextContent('Run this in a terminal and sign in when it asks');
    expect(screen.queryByRole('button', { name: 'How to install Claude Code' })).toBeNull();
    const key = screen.getByRole('region', { name: 'Use an API key' });
    expect(key).toHaveTextContent('Or use an API key');
    expect(key).toHaveTextContent('Billed per use, separately from any plan. Stored encrypted');
  });

  it('links to the install guide when the CLI is not installed', async () => {
    store.prerequisites = withCli(false);
    mockGroveBench.checkPrerequisites.mockResolvedValue(withCli(false));
    render(DraftPane);
    const install = await screen.findByRole('button', { name: 'How to install Claude Code' });
    await fireEvent.click(install);
    expect(mockGroveBench.openExternal).toHaveBeenCalledWith('https://example.com/setup');
  });
});

describe('DraftPane for agents that sign in with their own CLI', () => {
  const gemini: AgentSummary = { id: 'gemini-cli', displayName: 'Gemini CLI', capabilities: {} };
  const cliSignIn = { accountLabel: 'Google account', cliName: 'Gemini CLI', command: 'gemini', setupUrl: 'https://example.com/gemini' };
  function withGemini(agent: Partial<AgentPrerequisiteStatus>): PrerequisiteStatus {
    const s = status(true);
    s.agents['gemini-cli'] = { available: true, installRequired: true, cliSignIn, signInCheckable: true, ...agent };
    return s;
  }

  beforeEach(() => {
    agentsStore.list = [claude, gemini];
  });

  it('says it is signed out, in the agent\'s own words, with the command to copy and a real check', async () => {
    const signedOut = withGemini({ authenticated: false, authMessage: 'This client is no longer supported' });
    store.prerequisites = signedOut;
    mockGroveBench.checkPrerequisites.mockResolvedValue(signedOut);
    mockGroveBench.checkAgentSignIn.mockResolvedValue(signedOut);
    draftStore.setAgent('gemini-cli');
    render(DraftPane);

    expect(await screen.findByText("Gemini CLI isn't signed in.")).toBeInTheDocument();
    expect(screen.getByTestId('auth-message')).toHaveTextContent('Gemini CLI said: This client is no longer supported');
    expect(screen.getByRole('group', { name: 'Sign-in command' })).toHaveTextContent('gemini');
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();

    await fireEvent.click(screen.getByRole('button', { name: 'Check sign-in' }));
    expect(mockGroveBench.checkAgentSignIn).toHaveBeenCalledWith('gemini-cli');
    expect(await screen.findByRole('alert')).toHaveTextContent("Gemini CLI still isn't signed in.");
  });

  it('asks for the program before a saved key counts, with its install command', async () => {
    const missing = withGemini({
      available: false, authenticated: false, installCommand: 'npm install -g @google/gemini-cli',
      apiKey: { label: 'Gemini API key', helpUrl: 'https://example.com', saved: true, canStore: true },
    });
    store.prerequisites = missing;
    mockGroveBench.checkPrerequisites.mockResolvedValue(missing);
    draftStore.setAgent('gemini-cli');
    render(DraftPane);

    expect(await screen.findByText("Gemini CLI isn't installed on this computer.")).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Install command' })).toHaveTextContent('npm install -g @google/gemini-cli');
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
  });
});

describe('DraftPane with no agent', () => {
  it('says so instead of waiting forever, and can try again', async () => {
    agentsStore.list = [];
    draftStore.discard();
    draftStore.open('/repo/one');
    draftStore.draft!.agentId = '';
    mockGroveBench.listAdapters.mockResolvedValue([]);
    render(DraftPane);
    expect(await screen.findByText(/No agent is available/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();

    mockGroveBench.listAdapters.mockResolvedValue([claude]);
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(draftStore.draft?.agentId).toBe('claude-code'));
    expect(await screen.findByLabelText('First message')).toBeInTheDocument();
  });
});

describe('DraftPane git identity heads-up', () => {
  it('warns before the first message when git has no name and email for the project', async () => {
    mockGroveBench.hasGitIdentity.mockResolvedValue(false);
    render(DraftPane);
    expect(await screen.findByText(/Git doesn't have your name and email for this project/)).toBeInTheDocument();
    expect(screen.getByText(/Run these in a terminal with your own details/)).toBeInTheDocument();
    expect(mockGroveBench.hasGitIdentity).toHaveBeenCalledWith('/repo/one');
    mockGroveBench.hasGitIdentity.mockResolvedValue(true);
  });

  it('says nothing when git knows who you are', async () => {
    render(DraftPane);
    await waitFor(() => expect(mockGroveBench.hasGitIdentity).toHaveBeenCalled());
    await settle();
    expect(screen.queryByText(/Git doesn't have your name and email/)).not.toBeInTheDocument();
  });

  it('does not ask in a folder project without git', async () => {
    store.setFolderProject('/repo/one', true);
    mockGroveBench.repoKind.mockResolvedValue('folder');
    draftStore.discard();
    draftStore.open('/repo/one');
    await settle();
    render(DraftPane);
    await settle();
    expect(mockGroveBench.hasGitIdentity).not.toHaveBeenCalled();
    const where = screen.getByRole('button', { name: 'Where this thread runs: one, project folder' });
    expect(where).toHaveAttribute('title', expect.stringMatching(/project folder itself, without git, so its edits land in place and can't be rewound\./));
    store.setFolderProject('/repo/one', false);
    mockGroveBench.repoKind.mockResolvedValue('git');
  });
});

describe('DraftPane larger editor', () => {
  async function openEditor() {
    await fireEvent.click(screen.getByRole('button', { name: 'Expand the message box' }));
    return screen.findByRole('dialog', { name: 'First message' });
  }

  it('says in it where long pasted text went', async () => {
    render(DraftPane);
    const editor = await openEditor();
    await fireEvent.paste(within(editor).getByRole('textbox'), { clipboardData: { items: [], getData: () => 'x'.repeat(40_000) } });
    expect(await within(editor).findByText(/^Long text attached as /)).toBeInTheDocument();
  });

  it('opens with the message so far, and edits the same draft', async () => {
    render(DraftPane);
    const box = screen.getByLabelText<HTMLTextAreaElement>('First message');
    await fireEvent.input(box, { target: { value: 'Fix the login' } });

    const editor = await openEditor();
    const big = within(editor).getByRole('textbox');
    expect(big).toHaveValue('Fix the login');
    expect(big).toHaveAttribute('placeholder', 'What should the agent work on?');

    await fireEvent.input(big, { target: { value: 'Fix the login\nand add a test' } });
    expect(draftStore.draft?.text).toBe('Fix the login\nand add a test');
    expect(box.value).toBe('Fix the login\nand add a test');

    await fireEvent.click(within(editor).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(box).toHaveFocus());
  });

  it('adds a line on Enter and starts on Ctrl+Enter', async () => {
    render(DraftPane);
    const editor = await openEditor();
    const big = within(editor).getByRole('textbox');
    await fireEvent.input(big, { target: { value: 'Fix API-12 login crash' } });

    const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true });
    big.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    await settle();
    expect(createSessionMock()).not.toHaveBeenCalled();

    await fireEvent.keyDown(big, { key: 'Enter', ctrlKey: true });

    await waitFor(() => expect(createSessionMock()).toHaveBeenCalled());
    const { id } = createSessionMock().mock.calls[0][0];
    await waitFor(() => expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(id, 'Fix API-12 login crash', undefined, undefined, { uuid: expect.any(String) }));
    expect(draftStore.draft).toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('says in the editor why it can\'t start yet', async () => {
    store.prerequisites = status(false);
    render(DraftPane);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled());
    const editor = await openEditor();

    expect(within(editor).getByRole('button', { name: 'Start' })).toBeDisabled();
    await fireEvent.keyDown(within(editor).getByRole('textbox'), { key: 'Enter', ctrlKey: true });

    // The form is behind the editor, so it says to go back to it.
    expect(within(editor).getByText('Add credentials to start. Click Done to see the form.')).toBeInTheDocument();
    expect(createSessionMock()).not.toHaveBeenCalled();
  });

  it('shows the attached files, and takes dropped ones', async () => {
    render(DraftPane);
    const editor = await openEditor();
    const notes = new File(['steps'], 'notes.md', { type: 'text/markdown' });

    await fireEvent.drop(within(editor).getByRole('textbox'), { dataTransfer: { types: ['Files'], files: [notes] } });

    expect(await within(editor).findByText('notes.md')).toBeInTheDocument();
    expect(draftStore.draft?.attachments.map((f) => f.name)).toEqual(['notes.md']);
  });

  it('gives the editor the cursor back after a file is removed in it', async () => {
    render(DraftPane);
    const editor = await openEditor();
    const big = within(editor).getByRole('textbox');
    await fireEvent.drop(big, { dataTransfer: { types: ['Files'], files: [new File(['steps'], 'notes.md', { type: 'text/markdown' })] } });

    // As from the keyboard: the button has focus, then goes with the file.
    const remove = await within(editor).findByRole('button', { name: 'Remove notes.md' });
    remove.focus();
    await fireEvent.click(remove);

    expect(draftStore.draft?.attachments).toEqual([]);
    expect(big).toHaveFocus();
  });

  it('shows the / menu again, back in the box, for a /word typed in the editor', async () => {
    mockGroveBench.listAgentSkills.mockResolvedValue([{ name: 'triage', description: 'Sort new issues', source: 'project' as const }]);
    Element.prototype.scrollIntoView ??= function scrollIntoView() {};
    render(DraftPane);
    const editor = await openEditor();
    await fireEvent.input(within(editor).getByRole('textbox'), { target: { value: '/tri' } });

    await fireEvent.click(within(editor).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(await screen.findByText('/triage')).toBeInTheDocument();
    await fireEvent.keyDown(screen.getByLabelText('First message'), { key: 'Enter' });
    expect(draftStore.draft?.text).toBe('Use the `triage` skill for this task.\n\n');
    expect(createSessionMock()).not.toHaveBeenCalled();
  });
});

describe('DraftPane layout', () => {
  it('is an empty thread: its name and project, then the message box with its settings under it', () => {
    render(DraftPane);
    expect(screen.getByRole('heading', { name: 'New thread' })).toBeInTheDocument();
    expect(screen.getByTitle('/repo/one')).toHaveTextContent('one');
    const box = screen.getByLabelText('First message');
    for (const name of ['Attach files', /^Agent settings/, /^Where this thread runs/, 'Start']) {
      expect(box.compareDocumentPosition(screen.getByRole('button', { name })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('names the group it joins, and can leave it', async () => {
    draftStore.open('/repo/one', { group: { newGroupName: 'Auth rework' } });
    render(DraftPane);
    expect(screen.getByTitle('Starts the group Auth rework')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: "Don't add to Auth rework" }));
    expect(screen.queryByText('Auth rework')).toBeNull();
  });
});

describe('DraftPane follow-ups', () => {
  const add = (id: string, more = {}) => ({ id, repoPath: '/repo/one', title: `Do ${id}`, details: `Why ${id}`, createdAt: 1, ...more });
  const listed = () => screen.queryByRole('region', { name: 'Left for later' });
  afterEach(() => { followUpsStore.list = []; followUpsStore.toggleDrawer(false); });

  it("offers the project's, most urgent first, and writes the one picked as the first message", async () => {
    followUpsStore.list = [
      add('low', { priority: 'low' }), add('a'), add('b'), add('high', { priority: 'high' }),
      add('done', { doneAt: 2 }), add('begun', { startedSessionIds: ['s'] }), add('other', { repoPath: '/repo/two' }),
    ] as never;
    render(DraftPane);
    const buttons = () => within(listed()!).getAllByRole('button').map((b) => b.textContent?.trim());
    expect(buttons()).toEqual(['All 4', 'Do high', 'Do a', 'Do b']);
    await fireEvent.click(within(listed()!).getByRole('button', { name: 'All 4' }));
    expect(followUpsStore.drawerOpen).toBe(true);

    await fireEvent.click(within(listed()!).getByRole('button', { name: 'Do high' }));
    expect(draftStore.draft).toMatchObject({ followUpId: 'high' });
    expect(screen.getByLabelText<HTMLTextAreaElement>('First message').value).toContain('Why high');
    expect(listed()).toBeNull();
    expect(createSessionMock()).not.toHaveBeenCalled();
  });

  it('leaves out one whose thread is still starting', async () => {
    followUpsStore.list = [add('a'), add('b')] as never;
    let finish!: (v: unknown) => void;
    createSessionMock().mockReturnValueOnce(new Promise((r) => { finish = r; }));
    render(DraftPane);
    await fireEvent.click(within(listed()!).getByRole('button', { name: 'Do a' }));
    await fireEvent.keyDown(screen.getByLabelText('First message'), { key: 'Enter', altKey: true });
    await waitFor(() => expect(within(listed()!).getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['Do b']));
    finish({ id: 'new1', branch: 'b', agentType: 'claude-code' });
    // Main's list says it from here on.
    await waitFor(() => expect(draftStore.followUpsTaken).toEqual([]));
  });

  it('says when the one it is about was done, closed or deleted meanwhile', async () => {
    followUpsStore.list = [add('a')] as never;
    followUpsStore.ready = true;
    render(DraftPane);
    await fireEvent.click(within(listed()!).getByRole('button', { name: 'Do a' }));
    expect(screen.queryByText(/since you opened it here/)).toBeNull();
    followUpsStore.list = [add('a', { doneAt: 3 })] as never;
    expect(await screen.findByText(/was marked done since you opened it here/)).toBeInTheDocument();
    followUpsStore.list = [add('a', { closedAt: 3 })] as never;
    expect(await screen.findByText(/was closed since you opened it here/)).toBeInTheDocument();
    followUpsStore.list = [];
    expect(await screen.findByText(/was deleted since you opened it here/)).toBeInTheDocument();
    // Now about something else.
    draftStore.setText('Try dark mode');
    await waitFor(() => expect(screen.queryByText(/since you opened it here/)).toBeNull());
  });

  it('goes once you write something of your own', async () => {
    followUpsStore.list = [add('a')] as never;
    render(DraftPane);
    expect(listed()).not.toBeNull();
    draftStore.setText('Mine');
    await waitFor(() => expect(listed()).toBeNull());
  });
});

describe('DraftPane keyboard', () => {
  it('puts the keyboard back in the message box when the draft is asked for again', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await waitFor(() => expect(box).toHaveFocus());
    box.blur();
    draftStore.show();
    await waitFor(() => expect(box).toHaveFocus());
  });

  it('is a combobox over the skills while they are listed, and Tab closes the list', async () => {
    mockGroveBench.listAgentSkills.mockResolvedValue([
      { name: 'review', description: 'Review a PR', command: '/review' }, { name: 'release', description: 'Ship it', command: '/release' },
    ] as never);
    draftStore.forgetSkills();
    render(DraftPane);
    const box = screen.getByLabelText<HTMLTextAreaElement>('First message');
    expect(box).not.toHaveAttribute('role');
    await fireEvent.input(box, { target: { value: '/re' } });
    await screen.findAllByRole('option');
    await fireEvent.keyDown(box, { key: 'ArrowDown' });
    const at = () => document.getElementById(box.getAttribute('aria-activedescendant') ?? '');
    await waitFor(() => expect(at()).toHaveAttribute('aria-selected', 'true'));
    expect(at()).toBe(screen.getAllByRole('option')[1]);

    expect(await fireEvent.keyDown(box, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box).toHaveValue('/re');
  });
});

describe('DraftPane: threads and pull requests', () => {
  beforeEach(() => {
    clearOpenPrsForTests();
    store.sessions = [{ id: 'old', branch: 'grove/login', repoPath: '/repo/one', status: 'stopped', displayName: 'Login fix' }];
    mockGroveBench.getThreadReference.mockResolvedValue({ title: 'Login fix', text: 'What was said' });
    mockGroveBench.getPrReference.mockResolvedValue({
      pr: {
        number: 12, title: 'Branch picker', body: 'What it changes', author: 'sam', state: 'OPEN', isDraft: false, url: '',
        baseRefName: 'main', headRefName: 'feat/picker', additions: 1, deletions: 0, changedFiles: 0, files: [],
      },
      comments: null,
    });
    mockGroveBench.listOpenPrs.mockResolvedValue([{ number: 12, title: 'Branch picker', headRefName: 'x', author: 'sam', isDraft: false, isCrossRepository: false, url: '' }]);
  });
  afterEach(() => { mockGroveBench.listOpenPrs.mockResolvedValue([]); });

  it('attaches what is picked with @ and #, and sends it with the first message', async () => {
    render(DraftPane);
    const box = screen.getByLabelText<HTMLTextAreaElement>('First message');
    await fireEvent.input(box, { target: { value: 'Go on from @login' } });
    await screen.findByRole('option', { name: /Login fix/ });
    await fireEvent.keyDown(box, { key: 'Enter' });
    await screen.findByText('Thread: Login fix');
    expect(box.value).toBe('Go on from "Login fix" ');

    await fireEvent.input(box, { target: { value: `${box.value}and #12` } });
    await screen.findByRole('option', { name: /Branch picker/ });
    await fireEvent.keyDown(box, { key: 'Enter' });
    await screen.findByText('PR #12: Branch picker');
    expect(mockGroveBench.getPrReference).toHaveBeenCalledWith('/repo/one', 12);
    expect(draftStore.draft?.attachments.map((a) => a.name)).toEqual(['Thread: Login fix', 'PR #12: Branch picker']);
    expect(createSessionMock()).not.toHaveBeenCalled();
  });

  it('attaches to the draft it was picked for, discarded meanwhile or not', async () => {
    let done!: (r: { title: string; text: string }) => void;
    mockGroveBench.getThreadReference.mockReturnValueOnce(new Promise((r) => { done = r; }));
    render(DraftPane);
    const box = screen.getByLabelText<HTMLTextAreaElement>('First message');
    await fireEvent.input(box, { target: { value: 'Go on from @login' } });
    await screen.findByRole('option', { name: /Login fix/ });
    await fireEvent.keyDown(box, { key: 'Enter' });
    draftStore.discardWithUndo();
    done({ title: 'Login fix', text: 'What was said' });
    await waitFor(() => expect(draftStore.discarded?.attachments).toHaveLength(1));
    draftStore.undoDiscard();
    expect(draftStore.draft?.attachments.map((a) => a.name)).toEqual(['Thread: Login fix']);
  });

  it("says when the message can't all be saved for a restart", async () => {
    render(DraftPane);
    unsentStore.notices = { [NEW_THREAD]: { text: 'Too big to save.', isError: false } };
    expect(await screen.findByText('Too big to save.')).toBeInTheDocument();
    expect(unsentStore.notices).toEqual({});
  });

  describe('when another thread is opened while a pull request is read', () => {
    async function pickAndLeave() {
      let read!: { done: (r: PrReference) => void; fail: (e: Error) => void };
      mockGroveBench.getPrReference.mockReturnValueOnce(new Promise((done, fail) => { read = { done, fail }; }));
      const pane = render(DraftPane);
      const box = screen.getByLabelText<HTMLTextAreaElement>('First message');
      await fireEvent.input(box, { target: { value: 'Fix the comments on #12' } });
      await screen.findByRole('option', { name: /Branch picker/ });
      await fireEvent.keyDown(box, { key: 'Enter' });
      await waitFor(() => expect(mockGroveBench.getPrReference).toHaveBeenCalled());
      pane.unmount();
      return read;
    }
    const pressEnter = () => fireEvent.keyDown(screen.getByLabelText('First message'), { key: 'Enter' });

    it('still waits for it, and says so', async () => {
      const read = await pickAndLeave();
      render(DraftPane);
      expect(screen.getByText('Reading the attached files…')).toBeInTheDocument();
      await pressEnter();
      expect(createSessionMock()).not.toHaveBeenCalled();

      read.done({ pr: { number: 12, title: 'Branch picker', body: '', author: 'sam', state: 'OPEN', isDraft: false, url: '', baseRefName: 'main', headRefName: 'x', additions: 0, deletions: 0, changedFiles: 0, files: [] }, comments: null });
      await screen.findByText('PR #12: Branch picker');
      expect(screen.queryByText('Reading the attached files…')).toBeNull();
      await pressEnter();
      await waitFor(() => expect(createSessionMock()).toHaveBeenCalled());
    });

    it('says when you are back that it could not be read', async () => {
      const read = await pickAndLeave();
      read.fail(new Error('gh is not signed in'));
      await waitFor(() => expect(draftStore.reading).toBe(false));
      render(DraftPane);
      expect(await screen.findByText("Couldn't attach the thread or pull request you picked: gh is not signed in")).toBeInTheDocument();
    });
  });

  it('closes the list when the cursor moves off what was typed', async () => {
    render(DraftPane);
    const box = screen.getByLabelText<HTMLTextAreaElement>('First message');
    await fireEvent.input(box, { target: { value: 'Go on from @login' } });
    await screen.findByRole('option', { name: /Login fix/ });
    box.setSelectionRange(0, 0);
    await fireEvent(box, new Event('selectionchange'));
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('starts on Enter when @ names no thread', async () => {
    render(DraftPane);
    const box = screen.getByLabelText('First message');
    await fireEvent.input(box, { target: { value: 'Look at @src/app.ts' } });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(createSessionMock()).toHaveBeenCalled());
  });
});
