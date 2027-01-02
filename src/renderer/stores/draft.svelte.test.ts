import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { draftStore } from './draft.svelte.js';
import { store } from './sessions.svelte.js';
import { agentsStore } from './agents.svelte.js';
import { messageStore } from './messages.svelte.js';
import { loadQueues } from '../lib/queue-storage.js';
import { arrivalScene } from './arrivalScene.svelte.js';
import { settingsStore } from './settings.svelte.js';
import { groupStore } from './groups.svelte.js';
import { todoStore } from './todo.svelte.js';
import { NEXT_THREAD, promptStash } from './promptStash.svelte.js';
import { unsentStore } from './unsent.svelte.js';
import { boardStore } from './board.svelte.js';
import { followUpsStore } from './followUps.svelte.js';
import { forgetConversation } from '../lib/forget-conversation.js';
import type { FollowUp } from '../../shared/follow-ups.js';
import type { ControlDescriptor } from '../../shared/types.js';

const modeControl: ControlDescriptor = {
  id: 'permissionMode', label: 'Mode', default: 'default',
  options: [{ value: 'default', label: 'Ask' }, { value: 'plan', label: 'Plan' }, { value: 'acceptEdits', label: 'Edit' }],
};
const effortControl: ControlDescriptor = {
  id: 'effort', label: 'Effort', default: 'medium',
  options: [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }],
};

function createSessionMock() {
  return (mockGroveBench as unknown as { createSession: ReturnType<typeof vi.fn> }).createSession;
}

/** Let the async model/control loads settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  draftStore.discard();
  draftStore.refusedDrafts = [];
  draftStore.forgetSkills();
  promptStash.clear(NEXT_THREAD);
  // The store picks the new conversation's id; pin it to 'new1', the id the
  // mocked createSession returns. Starting with a message begins its
  // arrival scene.
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('new1' as ReturnType<typeof crypto.randomUUID>);
  arrivalScene.end('new1');
  store.repos = ['/repo/one', '/repo/two'];
  store.sessions = [];
  store.activeSessionId = null;
  agentsStore.list = [
    { id: 'claude-code', displayName: 'Claude Agent', capabilities: { permissionModes: true }, isDefault: true },
    { id: 'codex', displayName: 'Codex', capabilities: {} },
  ];
  agentsStore.loaded = true;
  mockGroveBench.getModels.mockResolvedValue([{ id: 'opus', label: 'Opus' }, { id: 'haiku', label: 'Haiku' }]);
  mockGroveBench.getAdapterControls.mockResolvedValue([modeControl, effortControl]);
  mockGroveBench.getDefaultBranch.mockResolvedValue('main');
  (mockGroveBench as unknown as { createSession: ReturnType<typeof vi.fn> }).createSession = vi.fn()
    .mockResolvedValue({ id: 'new1', branch: 'grove/new1', agentType: 'claude-code' });
});

afterEach(() => {
  vi.mocked(crypto.randomUUID).mockRestore();
  messageStore.destroySession('new1');
  draftStore.discard();
  groupStore.groups = [];
  store.repos = [];
  store.sessions = [];
  store.activeSessionId = null;
  agentsStore.list = [];
  agentsStore.loaded = false;
  settingsStore.current = { ...settingsStore.current, adapterDefaults: {} };
});

describe('draftStore.open', () => {
  it('takes the main pane from the board (alpha), and so does showing it again', async () => {
    boardStore.show();
    draftStore.open('/repo/one');
    await settle();
    expect(boardStore.open).toBe(false);
    expect(draftStore.visible).toBe(true);

    boardStore.show();
    draftStore.show();
    expect(boardStore.open).toBe(false);
    expect(draftStore.visible).toBe(true);
  });

  it('opens in the given project on the default agent, starting a new branch from the default branch', async () => {
    draftStore.open('/repo/two');
    await settle();
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo/two', agentId: 'claude-code', start: { kind: 'new', branchName: '', baseBranch: 'main' } });
    expect(draftStore.visible).toBe(true);
    expect(draftStore.models.map((m) => m.value)).toEqual(['opus', 'haiku']);
  });

  it('defaults to the open conversation\'s project, agent and model', () => {
    store.sessions = [{ id: 's1', branch: 'feat/x', repoPath: '/repo/two', status: 'running', agentType: 'codex' }];
    store.activeSessionId = 's1';
    vi.spyOn(messageStore, 'getModel').mockReturnValue('o4');
    draftStore.open();
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo/two', agentId: 'codex', model: 'o4' });
    // Opening the draft takes over the main pane.
    expect(store.activeSessionId).toBeNull();
  });

  it("starts on the user's default agent rather than the open conversation's, once one is picked", () => {
    store.sessions = [{ id: 's1', branch: 'feat/x', repoPath: '/repo/two', status: 'running', agentType: 'claude-code' }];
    store.activeSessionId = 's1';
    vi.spyOn(messageStore, 'getModel').mockReturnValue('opus');
    const saved = settingsStore.current;
    try {
      settingsStore.current = { ...saved, defaultAgent: 'codex' };
      draftStore.open();
      // Another agent: the open conversation's model doesn't carry over.
      expect(draftStore.draft).toMatchObject({ agentId: 'codex', model: '' });
      draftStore.discard();
      // Asked for by name still wins.
      store.activeSessionId = 's1';
      draftStore.open('', { agentId: 'claude-code' });
      expect(draftStore.draft?.agentId).toBe('claude-code');
    } finally {
      settingsStore.current = saved;
    }
  });

  it('keeps the typed message when opened again in another project', () => {
    draftStore.open('/repo/one');
    draftStore.setText('Fix API-12');
    draftStore.open('/repo/two');
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo/two', text: 'Fix API-12' });
  });

  it('does nothing without a project', () => {
    store.repos = [];
    draftStore.open();
    expect(draftStore.draft).toBeNull();
  });

  describe('an alpha agent', () => {
    beforeEach(() => {
      agentsStore.list = [...agentsStore.list, { id: 'opencode', displayName: 'OpenCode', capabilities: {}, stage: 'alpha' }];
    });
    afterEach(() => {
      settingsStore.current = { ...settingsStore.current, enabledAlphaAgents: [] };
    });

    it('is not offered until turned on, even from a conversation that runs on it', () => {
      store.sessions = [{ id: 's1', branch: 'b', repoPath: '/repo/one', status: 'running', agentType: 'opencode' }];
      store.activeSessionId = 's1';
      draftStore.open();
      expect(draftStore.draft?.agentId).toBe('claude-code');
      draftStore.setAgent('opencode');
      expect(draftStore.draft?.agentId).toBe('claude-code');
      draftStore.discard();
      draftStore.open('/repo/one', { agentId: 'opencode' });
      expect(draftStore.draft?.agentId).toBe('claude-code');
    });

    it('can be picked once turned on', () => {
      settingsStore.current = { ...settingsStore.current, enabledAlphaAgents: ['opencode'] };
      draftStore.open('/repo/one');
      draftStore.setAgent('opencode');
      expect(draftStore.draft?.agentId).toBe('opencode');
    });

    it('doesn\'t start a conversation if it was turned off after being picked', async () => {
      settingsStore.current = { ...settingsStore.current, enabledAlphaAgents: ['opencode'] };
      draftStore.open('/repo/one');
      draftStore.setAgent('opencode');
      draftStore.setText('hi');
      settingsStore.current = { ...settingsStore.current, enabledAlphaAgents: [] };
      expect(await draftStore.start()).toBe(false);
      expect(createSessionMock()).not.toHaveBeenCalled();
      expect(draftStore.error).toBe('OpenCode is turned off. Turn it on in Settings → Agents, or pick another agent at the bottom of the message box.');
    });
  });

  it('switches agent when opened for another agent', async () => {
    draftStore.open('/repo/one');
    draftStore.setModel('haiku');
    draftStore.open('/repo/one', { agentId: 'codex' });
    await settle();
    expect(draftStore.draft).toMatchObject({ agentId: 'codex', model: '' });
    expect(mockGroveBench.getModels).toHaveBeenLastCalledWith('codex');
  });
});

describe('draftStore choices', () => {
  beforeEach(async () => {
    draftStore.open('/repo/one');
    await settle();
  });

  it('shows saved and picked control values', () => {
    expect(draftStore.controlValue('permissionMode')).toBe('default');
    draftStore.setControl('effort', 'high');
    expect(draftStore.controlValue('effort')).toBe('high');
  });

  it('leaves the mode alone when a PR or branch is picked', () => {
    draftStore.setStart({ kind: 'existing', branch: 'feat/a', pr: { number: 7, title: 'Add login' } });
    expect(draftStore.controlValue('permissionMode')).toBe('default');

    draftStore.setControl('permissionMode', 'acceptEdits');
    draftStore.setStart({ kind: 'existing', branch: 'fix/b' });
    expect(draftStore.controlValue('permissionMode')).toBe('acceptEdits');
    draftStore.setStart({ kind: 'existing', branch: 'feat/a', pr: { number: 7, title: 'Add login' } });
    expect(draftStore.controlValue('permissionMode')).toBe('acceptEdits');
  });

  it('resets model and controls when the agent changes', async () => {
    draftStore.setModel('haiku');
    draftStore.setControl('effort', 'high');
    draftStore.setAgent('codex');
    await settle();
    expect(draftStore.draft).toMatchObject({ agentId: 'codex', model: '', controls: {} });
  });

  it('moving to another project goes back to a new branch', async () => {
    draftStore.setStart({ kind: 'existing', branch: 'feat/a' });
    draftStore.setRepo('/repo/two');
    await settle();
    expect(draftStore.draft?.start).toEqual({ kind: 'new', branchName: '', baseBranch: 'main' });
  });
});

describe('draftStore skills', () => {
  const skill = (name: string) => ({ name, description: `About ${name}`, source: 'project' as const });

  beforeEach(async () => {
    draftStore.open('/repo/one');
    await settle();
  });

  afterEach(() => {
    settingsStore.current = { ...settingsStore.current, disabledSkills: [] };
  });

  it("lists the agent's skills in the project, leaving out Claude Code's turned-off ones only", async () => {
    agentsStore.list = [
      { id: 'claude-code', displayName: 'Claude Agent', capabilities: { skills: true }, isDefault: true },
      { id: 'codex', displayName: 'Codex', capabilities: { skills: false } },
    ];
    settingsStore.current = { ...settingsStore.current, disabledSkills: ['old'] };
    mockGroveBench.listAgentSkills.mockResolvedValue([skill('triage'), skill('old')]);
    await draftStore.loadSkills();
    expect(mockGroveBench.listAgentSkills).toHaveBeenLastCalledWith('claude-code', '/repo/one');
    expect(draftStore.skills.map((s) => s.name)).toEqual(['triage']);

    draftStore.setAgent('codex');
    await draftStore.loadSkills();
    expect(draftStore.skills.map((s) => s.name)).toEqual(['triage', 'old']);
  });

  it("drops another agent's skills at once, and an answer that comes back too late", async () => {
    mockGroveBench.listAgentSkills.mockResolvedValueOnce([skill('triage')]);
    await draftStore.loadSkills();
    let answer!: (list: ReturnType<typeof skill>[]) => void;
    mockGroveBench.listAgentSkills.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    draftStore.setAgent('codex');
    const late = draftStore.loadSkills();
    expect(draftStore.skills).toEqual([]);
    draftStore.setRepo('/repo/two');
    mockGroveBench.listAgentSkills.mockResolvedValueOnce([skill('deploy')]);
    await draftStore.loadSkills();
    answer([skill('stale')]);
    await late;
    expect(draftStore.skills.map((s) => s.name)).toEqual(['deploy']);
  });

  /** A load the test answers when it likes, given as the next answer. */
  function nextAnswer() {
    let answer!: (list: ReturnType<typeof skill>[]) => void;
    let fail!: (err: Error) => void;
    mockGroveBench.listAgentSkills.mockReturnValueOnce(new Promise((resolve, reject) => { answer = resolve; fail = reject; }));
    return { answer: (list: ReturnType<typeof skill>[]) => answer(list), fail: (err: Error) => fail(err) };
  }

  it('says it is looking until the newest load answers, keeping its answer', async () => {
    const older = nextAnswer();
    const newer = nextAnswer();
    const first = draftStore.loadSkills();
    expect(draftStore.lookingForSkills).toBe(true);
    // A menu opening loads again: the first answer is older, so it isn't shown.
    const second = draftStore.loadSkills();
    older.answer([skill('stale')]);
    await first;
    expect(draftStore.lookingForSkills).toBe(true);
    expect(draftStore.skills).toEqual([]);
    newer.answer([skill('triage')]);
    await second;
    expect(draftStore.skillsLoading).toBe(false);
    expect(draftStore.lookingForSkills).toBe(false);
    expect(draftStore.skills.map((s) => s.name)).toEqual(['triage']);
  });

  it("doesn't say it is looking again once it knows there are none", async () => {
    mockGroveBench.listAgentSkills.mockResolvedValueOnce([]);
    await draftStore.loadSkills();
    nextAnswer();
    void draftStore.loadSkills();
    expect(draftStore.skillsLoading).toBe(true);
    expect(draftStore.lookingForSkills).toBe(false);
  });

  it('shows the list an agent had last time at once, while a fresh one loads', async () => {
    settingsStore.current = { ...settingsStore.current, disabledSkills: ['old'] };
    agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: { skills: true }, isDefault: true }];
    mockGroveBench.listAgentSkills.mockResolvedValueOnce([skill('triage'), skill('old')]);
    await draftStore.loadSkills();

    draftStore.discard();
    draftStore.open('/repo/one');
    const fresh = nextAnswer();
    const load = draftStore.loadSkills();
    // Turned-off skills stay out of the remembered list too.
    expect(draftStore.skills.map((s) => s.name)).toEqual(['triage']);
    expect(draftStore.skillsLoading).toBe(true);
    expect(draftStore.lookingForSkills).toBe(false);
    fresh.answer([skill('triage'), skill('deploy')]);
    await load;
    expect(draftStore.skills.map((s) => s.name)).toEqual(['triage', 'deploy']);

    // Another project has a list of its own: none seen there yet.
    draftStore.setRepo('/repo/two');
    nextAnswer();
    void draftStore.loadSkills();
    expect(draftStore.skills).toEqual([]);
  });

  it('remembers an answer that came in after the draft moved to another agent', async () => {
    const claude = nextAnswer();
    const first = draftStore.loadSkills();
    draftStore.setAgent('codex');
    mockGroveBench.listAgentSkills.mockResolvedValueOnce([skill('deploy')]);
    await draftStore.loadSkills();
    claude.answer([skill('triage')]);
    await first;
    expect(draftStore.skills.map((s) => s.name)).toEqual(['deploy']);

    draftStore.setAgent('claude-code');
    nextAnswer();
    void draftStore.loadSkills();
    expect(draftStore.skills.map((s) => s.name)).toEqual(['triage']);
  });

  it("drops a remembered list it couldn't check, rather than offer skills that may be gone", async () => {
    mockGroveBench.listAgentSkills.mockResolvedValueOnce([skill('triage')]);
    await draftStore.loadSkills();
    draftStore.discard();
    draftStore.open('/repo/one');
    const refresh = nextAnswer();
    const load = draftStore.loadSkills();
    expect(draftStore.skills.map((s) => s.name)).toEqual(['triage']);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    refresh.fail(new Error('no disk'));
    await load;
    warn.mockRestore();
    expect(draftStore.skills).toEqual([]);

    draftStore.discard();
    draftStore.open('/repo/one');
    nextAnswer();
    void draftStore.loadSkills();
    expect(draftStore.skills).toEqual([]);
    expect(draftStore.lookingForSkills).toBe(true);
  });

  it('forgets the lists when skills change, and looks again for the draft', async () => {
    mockGroveBench.listAgentSkills.mockResolvedValueOnce([skill('triage')]);
    await draftStore.loadSkills();
    // A load from before the change answers after it: not remembered.
    const before = nextAnswer();
    const old = draftStore.loadSkills();
    nextAnswer();
    draftStore.forgetSkills();
    expect(mockGroveBench.listAgentSkills).toHaveBeenCalledTimes(3);
    before.answer([skill('triage')]);
    await old;

    draftStore.discard();
    draftStore.open('/repo/one');
    nextAnswer();
    void draftStore.loadSkills();
    expect(draftStore.skills).toEqual([]);
  });

  it('starts the message by asking for a skill, swapping one already there', () => {
    draftStore.setText('Fix the login bug');
    draftStore.useSkill('triage');
    expect(draftStore.draft?.text).toBe('Use the `triage` skill for this task.\n\nFix the login bug');
    draftStore.useSkill('deploy');
    expect(draftStore.draft?.text).toBe('Use the `deploy` skill for this task.\n\nFix the login bug');
    draftStore.useSkill(null);
    expect(draftStore.draft?.text).toBe('Fix the login bug');
  });
});

describe('draftStore.buildOpts', () => {
  beforeEach(async () => {
    draftStore.open('/repo/one');
    await settle();
  });

  it('sends only what was picked', () => {
    const opts = draftStore.buildOpts(draftStore.draft!, 'main');
    expect(opts).toEqual({ repoPath: '/repo/one', adapterType: 'claude-code', branchName: '', baseBranch: 'main' });
  });

  it('sends the picked model, controls and mode', () => {
    draftStore.setModel('haiku');
    draftStore.setControl('effort', 'high');
    draftStore.setControl('permissionMode', 'plan');
    expect(draftStore.buildOpts(draftStore.draft!, 'main')).toMatchObject({
      model: 'haiku', controls: { effort: 'high' }, permissionMode: 'plan',
    });
  });

  it('maps each place to run to its create options', () => {
    draftStore.setStart({ kind: 'folder' });
    expect(draftStore.buildOpts(draftStore.draft!, '')).toMatchObject({ branchName: '', direct: true });
    draftStore.setStart({ kind: 'existing', branch: 'feat/a' });
    expect(draftStore.buildOpts(draftStore.draft!, '')).toMatchObject({ branchName: 'feat/a', useExisting: true });
    draftStore.setStart({ kind: 'new', branchName: ' feat/API-1 ', baseBranch: 'develop' });
    expect(draftStore.buildOpts(draftStore.draft!, 'develop')).toMatchObject({ branchName: 'feat/API-1', baseBranch: 'develop' });
  });
});

describe('draftStore other projects the thread works in', () => {
  beforeEach(async () => {
    store.repos = ['/repo/one', '/repo/two', '/repo/notes'];
    store.setFolderProject('/repo/notes', true);
    draftStore.open('/repo/one');
    await settle();
  });
  afterEach(() => store.setFolderProject('/repo/notes', false));

  it("offers the git projects other than the draft's own", () => {
    expect(draftStore.linkableRepos).toEqual(['/repo/two']);
  });

  it('sends the linked projects for a thread on a branch, and none for one in the project folder', () => {
    draftStore.toggleLinkedRepo('/repo/two');
    expect(draftStore.buildOpts(draftStore.draft!, 'main')).toMatchObject({ linkedRepos: ['/repo/two'] });
    draftStore.setStart({ kind: 'folder' });
    expect(draftStore.buildOpts(draftStore.draft!, '')).not.toHaveProperty('linkedRepos');
    // Unticked: gone again.
    draftStore.setStart({ kind: 'new', branchName: '', baseBranch: '' });
    draftStore.toggleLinkedRepo('/repo/two');
    expect(draftStore.buildOpts(draftStore.draft!, 'main')).not.toHaveProperty('linkedRepos');
  });

  it('drops a linked project that becomes the draft\'s own', () => {
    draftStore.toggleLinkedRepo('/repo/two');
    draftStore.setRepo('/repo/two');
    expect(draftStore.draft?.linkedRepos).toEqual([]);
    draftStore.toggleLinkedRepo('/repo/two');
    expect(draftStore.draft?.linkedRepos).toEqual([]);
  });

  it('sends no linked project that was removed since it was ticked', () => {
    draftStore.toggleLinkedRepo('/repo/two');
    store.repos = ['/repo/one', '/repo/notes'];
    expect(draftStore.buildOpts(draftStore.draft!, 'main')).not.toHaveProperty('linkedRepos');
  });

  it("shows the thread's row with its linked projects from the start", async () => {
    draftStore.toggleLinkedRepo('/repo/two');
    draftStore.setText('fix the login');
    await draftStore.start();
    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ linkedRepos: ['/repo/two'] }));
    expect(store.sessions.find((s) => s.id === 'new1')?.linkedRepos).toEqual(['/repo/two']);
  });
});

describe('starting in the background', () => {
  beforeEach(async () => {
    store.clearError();
    draftStore.startedOutOfSight = null;
    draftStore.open('/repo/one');
    await settle();
    draftStore.setModel('haiku');
    draftStore.setControl('permissionMode', 'plan');
    draftStore.setText('Fix the login');
  });

  it('keeps the screen on an empty draft with the same settings', async () => {
    expect(await draftStore.start({ background: true })).toBe(true);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith('new1', 'Fix the login', undefined, undefined, { uuid: expect.any(String) });
    expect(store.activeSessionId).toBeNull();
    expect(draftStore.visible).toBe(true);
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo/one', model: 'haiku', controls: { permissionMode: 'plan' }, text: '' });
    expect(draftStore.startedOutOfSight).toEqual({ id: 'new1' });
  });

  it('brings a refused message back into the empty draft', async () => {
    createSessionMock().mockRejectedValueOnce(new Error('No'));
    expect(await draftStore.start({ background: true })).toBe(false);
    expect(draftStore.draft?.text).toBe('Fix the login');
    expect(draftStore.error).toBe('No');
    expect(store.error).toBeNull();
    expect(draftStore.startedOutOfSight).toBeNull();
  });

  it('starts nothing from an empty draft', async () => {
    draftStore.setText(' ');
    expect(await draftStore.start({ background: true })).toBe(false);
    expect(createSessionMock()).not.toHaveBeenCalled();
  });

  it('says a refusal in a toast while the board covers the draft', async () => {
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_r, reject) => { fail = reject; }));
    const started = draftStore.start({ background: true });
    boardStore.show();
    try {
      fail(new Error('No'));
      expect(await started).toBe(false);
      expect(store.error).toBe("The thread couldn't start: No");
      expect(draftStore.draft?.text).toBe('Fix the login');
    } finally {
      boardStore.close();
      store.clearError();
    }
  });

  it('gets what was put aside in a refused thread, as any the user starts does', async () => {
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_r, reject) => { fail = reject; }));
    const first = draftStore.start();
    promptStash.add('new1', 'and then this', []);
    fail(new Error('No'));
    await first;
    vi.mocked(crypto.randomUUID).mockReturnValue('new2' as ReturnType<typeof crypto.randomUUID>);
    expect(await draftStore.start({ background: true })).toBe(true);
    expect(promptStash.list('new2').map((p) => p.text)).toEqual(['and then this']);
    promptStash.clear('new2');
    arrivalScene.end('new2');
  });

  it('keeps the next message when the one before is refused, says so in a toast, and gives both back', async () => {
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_r, reject) => { fail = reject; }));
    const started = draftStore.start({ background: true });
    draftStore.setText('Next job');
    fail(new Error('No'));
    expect(await started).toBe(false);
    expect(draftStore.draft?.text).toBe('Next job');
    expect(store.error).toBe("The thread couldn't start: No. Its message is kept in your next new thread.");
    store.clearError();

    // Not over what is being written.
    const [refused] = draftStore.refusedDrafts;
    draftStore.takeBack(refused);
    expect(draftStore.draft?.text).toBe('Next job');
    draftStore.setText('');
    draftStore.takeBack(refused);
    expect(draftStore.draft?.text).toBe('Fix the login');
    expect(draftStore.error).toBe('No');
    expect(draftStore.refusedDrafts).toEqual([]);
  });
});

describe('draftStore.cycleControl', () => {
  it('steps to the next option and round again, by id or by what the control stands in for', async () => {
    mockGroveBench.getAdapterControls.mockResolvedValue([
      { id: 'reasoning', role: 'effort', label: 'Reasoning', default: 'low', options: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] },
    ]);
    draftStore.open('/repo/one');
    await settle();
    expect(draftStore.cycleControl('effort')?.id).toBe('reasoning');
    expect(draftStore.controlValue('reasoning')).toBe('high');
    draftStore.cycleControl('effort');
    expect(draftStore.controlValue('reasoning')).toBe('low');
    expect(draftStore.cycleControl('permissionMode')).toBeUndefined();
  });
});

describe('draftStore.start', () => {
  it('creates the conversation, sends the message and clears the draft', async () => {
    const addUserMessage = vi.spyOn(messageStore, 'addUserMessage');
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('Fix API-12 login crash');

    expect(await draftStore.start()).toBe(true);
    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ repoPath: '/repo/one', branchName: '', baseBranch: 'main' }));
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith('new1', 'Fix API-12 login crash', undefined, undefined, { uuid: expect.any(String) });
    expect(addUserMessage).toHaveBeenCalledWith('new1', 'Fix API-12 login crash', undefined, undefined);
    // Kept for the next run until main has it in the thread's history.
    expect(loadQueues().new1).toMatchObject([{ outgoing: 'Fix API-12 login crash', typed: { text: 'Fix API-12 login crash' } }]);
    messageStore.ingestEvent('new1', { type: 'user_message', text: 'Fix API-12 login crash', uuid: mockGroveBench.sendMessage.mock.calls[0][4]!.uuid });
    expect(loadQueues().new1).toBeUndefined();
    expect(store.activeSessionId).toBe('new1');
    // The keyboard goes to the thread's message box, as the draft's is gone.
    expect(store.messageBoxFocus).toBe('new1');
    expect(store.sessions.find((s) => s.id === 'new1')?.displayName).toBeTruthy();
    expect(draftStore.draft).toBeNull();
    // The chat shows the agent walking to its bench until the first reply.
    expect(arrivalScene.for('new1')).not.toBeNull();
    addUserMessage.mockRestore();
    arrivalScene.end('new1');
  });

  it('starts without a message and sends nothing', async () => {
    draftStore.open('/repo/one');
    await settle();
    expect(await draftStore.start()).toBe(true);
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
    expect(arrivalScene.for('new1')).toBeNull();
  });

  it('gives a first message the usage limit turned away back as it was typed', async () => {
    const attachments = [{ name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA', type: 'image' as const }];
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('Fix the crash');
    draftStore.addAttachments(attachments);
    expect(await draftStore.start()).toBe(true);

    messageStore.ingestEvent('new1', { type: 'rate_limit', status: 'rejected', resetsAt: Date.now() / 1000 + 3600 });
    messageStore.ingestEvent('new1', { type: 'result', subtype: 'success', isError: true });

    expect(messageStore.getQueue('new1')).toMatchObject([{ displayText: '[shot.png] Fix the crash', typed: { text: 'Fix the crash', attachments } }]);
    messageStore.destroySession('new1');
  });

  it('sends dropped files with the first message', async () => {
    const addUserMessage = vi.spyOn(messageStore, 'addUserMessage');
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('Fix the crash');
    draftStore.addAttachments([
      { name: 'notes.md', content: 'steps', type: 'text' },
      { name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA', type: 'image' },
      { name: 'spec.pdf', dataUrl: 'data:application/pdf;base64,BBBB', mediaType: 'application/pdf', size: 3, type: 'file' },
    ]);

    expect(await draftStore.start()).toBe(true);
    // Text files go in the message, images and other files alongside it.
    const outgoing = '<file path="notes.md" length="5" attached="true">\nsteps\n</file>\n\nFix the crash';
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith(
      'new1',
      outgoing,
      [{ name: 'shot.png', data: 'AAAA', mediaType: 'image/png' }],
      [{ name: 'spec.pdf', data: 'BBBB', mediaType: 'application/pdf' }],
      { uuid: expect.any(String) },
    );
    expect(addUserMessage).toHaveBeenCalledWith(
      'new1',
      outgoing,
      [{ name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA' }],
      [{ name: 'spec.pdf', mediaType: 'application/pdf', size: 3 }],
    );
    addUserMessage.mockRestore();
    arrivalScene.end('new1');
  });

  it('keeps dropped files with the draft when main refuses', async () => {
    createSessionMock().mockRejectedValue(new Error('Branch "feat/x" already exists'));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('Fix the crash');
    draftStore.addAttachments([{ name: 'notes.md', content: 'steps', type: 'text' }]);

    expect(await draftStore.start()).toBe(false);
    expect(draftStore.draft?.attachments).toEqual([{ name: 'notes.md', content: 'steps', type: 'text' }]);
  });

  it("shows main's refusal without Electron's wrapper", async () => {
    createSessionMock().mockRejectedValue(new Error("Error invoking remote method 'session:create': Error: main is checked out in the project folder."));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('Fix the crash');

    expect(await draftStore.start()).toBe(false);
    expect(draftStore.error).toBe('main is checked out in the project folder.');
  });

  it('brings back a draft discarded with Undo, unless a new one was opened', async () => {
    draftStore.open('/repo/one');
    draftStore.setText('Fix the crash');
    draftStore.discardWithUndo();
    expect(draftStore.draft).toBeNull();
    draftStore.undoDiscard();
    expect(draftStore.draft?.text).toBe('Fix the crash');

    draftStore.discardWithUndo();
    draftStore.open('/repo/one');
    draftStore.undoDiscard();
    expect(draftStore.draft?.text).toBe('');
    expect(draftStore.discarded).toBeNull();
  });

  it('removes a dropped file', async () => {
    draftStore.open('/repo/one');
    draftStore.addAttachments([
      { name: 'a.md', content: 'a', type: 'text' },
      { name: 'b.md', content: 'b', type: 'text' },
    ]);
    draftStore.removeAttachment(0);
    expect(draftStore.draft?.attachments.map((f) => f.name)).toEqual(['b.md']);
  });

  it('resolves the base branch when none is set', async () => {
    draftStore.open('/repo/one');
    await settle();
    draftStore.setStart({ kind: 'new', branchName: '', baseBranch: '' });
    mockGroveBench.getDefaultBranch.mockResolvedValue('trunk');
    await draftStore.start();
    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ baseBranch: 'trunk' }));
  });

  it("asks again on send for a base branch git couldn't say, and never starts from a guess", async () => {
    mockGroveBench.getDefaultBranch.mockRejectedValue(new Error('git was still reading'));
    draftStore.open('/repo/one');
    await settle();
    expect(draftStore.draft?.start).toMatchObject({ kind: 'new', baseBranch: '' });
    draftStore.setText('Fix the login');
    await draftStore.start();
    expect(createSessionMock()).not.toHaveBeenCalled();
    expect(draftStore.error).toContain('git was still reading');
  });

  it('shows the row and the message before main replies, and sends once main has the thread', async () => {
    const addUserMessage = vi.spyOn(messageStore, 'addUserMessage');
    let finish!: (v: unknown) => void;
    createSessionMock().mockReturnValueOnce(new Promise((r) => { finish = r; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('Fix API-12 login crash');

    const started = draftStore.start();
    expect(store.sessions.find((s) => s.id === 'new1')).toMatchObject({
      status: 'starting', branch: 'grove/new1', repoPath: '/repo/one', agentType: 'claude-code',
    });
    expect(store.activeSessionId).toBe('new1');
    expect(draftStore.draft).toBeNull();
    expect(addUserMessage).toHaveBeenCalledWith('new1', 'Fix API-12 login crash', undefined, undefined);
    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ id: 'new1' }));
    // Main has nowhere to put the prompt until it knows the thread.
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();

    finish({ id: 'new1', branch: 'grove/new1', agentType: 'codex' });
    expect(await started).toBe(true);
    expect(store.sessions.find((s) => s.id === 'new1')?.agentType).toBe('codex');
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith('new1', 'Fix API-12 login crash', undefined, undefined, { uuid: expect.any(String) });
    addUserMessage.mockRestore();
    arrivalScene.end('new1');
  });

  it('takes the row away and brings the draft back with the error when main refuses', async () => {
    createSessionMock().mockRejectedValue(new Error('Branch "feat/x" already exists'));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('hello');
    expect(await draftStore.start()).toBe(false);
    expect(draftStore.error).toContain('already exists');
    expect(draftStore.draft?.text).toBe('hello');
    expect(store.sessions.find((s) => s.id === 'new1')).toBeUndefined();
    expect(draftStore.visible).toBe(true);
    expect(arrivalScene.for('new1')).toBeNull();
    // The draft says what went wrong; no toast as well.
    expect(store.error).toBeNull();
  });

  it('gives what was put aside while it started to the next try, when main refuses', async () => {
    const ids = ['new1', 'new2'];
    vi.mocked(crypto.randomUUID).mockImplementation(() => ids.shift() as ReturnType<typeof crypto.randomUUID>);
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('hello');
    const started = draftStore.start();
    promptStash.add('new1', 'and then this', [{ type: 'text', name: 'a.txt', content: 'x' }]);
    fail(new Error('Branch "feat/x" already exists'));
    expect(await started).toBe(false);
    expect(promptStash.list('new1')).toEqual([]);
    expect(localStorage.getItem('grove-bench:prompt-stash:new1')).toBeNull();

    createSessionMock().mockResolvedValue({ id: 'new2', branch: 'grove/new2', agentType: 'claude-code' });
    expect(await draftStore.start()).toBe(true);
    expect(promptStash.list('new2')).toEqual([expect.objectContaining({ text: 'and then this', attachments: [expect.objectContaining({ name: 'a.txt' })] })]);
    promptStash.clear('new2');
  });

  it('keeps what was put aside when main refuses a thread whose draft does not come back', async () => {
    const ids = ['new1', 'new2'];
    vi.mocked(crypto.randomUUID).mockImplementation(() => ids.shift() as ReturnType<typeof crypto.randomUUID>);
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('hello');
    const started = draftStore.start();
    promptStash.add('new1', 'and then this', []);
    draftStore.open('/repo/one');
    draftStore.setText('another');
    fail(new Error('Branch "feat/x" already exists'));
    expect(await started).toBe(false);
    expect(draftStore.draft?.text).toBe('another');
    expect(store.error).toContain('already exists. Its message is kept in your next new thread. What else you wrote in it is put aside for the next thread you start.');

    createSessionMock().mockResolvedValue({ id: 'new2', branch: 'grove/new2', agentType: 'claude-code' });
    expect(await draftStore.start()).toBe(true);
    expect(promptStash.list('new2').map((p) => p.text)).toEqual(['and then this']);
    expect(draftStore.refusedDrafts.map((r) => r.draft.text)).toEqual(['hello']);
    promptStash.clear('new2');
    store.clearError();
  });

  it('keeps what was queued and typed in a refused thread for the next one, over a restart too', async () => {
    const ids = ['new1', 'steer', 'new2'];
    vi.mocked(crypto.randomUUID).mockImplementation(() => ids.shift() as ReturnType<typeof crypto.randomUUID>);
    const file = { name: 'a.txt', content: 'x', type: 'text' as const };
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('hello');
    const started = draftStore.start();
    messageStore.submitMessage('new1', { displayText: '[a.txt] first', outgoing: 'sent', typed: { text: 'first', attachments: [file] } });
    messageStore.submitCommand('new1', '/compact');
    messageStore.submitSteer('new1', { displayText: 'steered', outgoing: 'steered' });
    messageStore.setDraft('new1', 'half typed');
    // One queued is open in the box, over what was typed there.
    messageStore.editQueuedMessage('new1', messageStore.getQueue('new1')[0].id);
    messageStore.setDraft('new1', 'first, edited');
    fail(new Error('Branch "feat/x" already exists.'));
    expect(await started).toBe(false);

    expect(draftStore.draft?.text).toBe('hello');
    expect(draftStore.error).toContain('already exists. What else you wrote in it is put aside for the next thread you start.');
    expect(JSON.parse(localStorage.getItem(`grove-bench:prompt-stash:${NEXT_THREAD}`)!).map((p: { text: string }) => p.text))
      .toEqual(['half typed', '/compact', 'first, edited', 'steered']);

    createSessionMock().mockResolvedValue({ id: 'new2', branch: 'grove/new2', agentType: 'claude-code' });
    expect(await draftStore.start()).toBe(true);
    expect(promptStash.list('new2').map((p) => p.text)).toEqual(['half typed', '/compact', 'first, edited', 'steered']);
    expect(promptStash.list('new2')[2].attachments).toEqual([file]);
    expect(promptStash.list(NEXT_THREAD)).toEqual([]);
    promptStash.clear('new2');
  });

  it("keeps a refused thread's first message, files and all, when another was started meanwhile", async () => {
    const file = { name: 'a.txt', content: 'x', type: 'text' as const };
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('first');
    draftStore.addAttachments([file]);
    const started = draftStore.start();
    draftStore.open('/repo/two');
    draftStore.setText('second');
    fail(new Error('No'));
    expect(await started).toBe(false);

    expect(draftStore.draft?.text).toBe('second');
    expect(store.error).toContain('Its message is kept in your next new thread.');
    expect(draftStore.refusedDrafts).toEqual([expect.objectContaining({ error: 'No', draft: expect.objectContaining({ text: 'first', attachments: [file] }) })]);
    expect(promptStash.list(NEXT_THREAD)).toEqual([]);
    store.clearError();
  });

  it('keeps what was put aside in a refused thread that had no draft, past one started out of sight', async () => {
    const ids = ['new1', 'sched', 'new2'];
    vi.mocked(crypto.randomUUID).mockImplementation(() => ids.shift() as ReturnType<typeof crypto.randomUUID>);
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const started = draftStore.startThread({ repoPath: '/repo/one', text: 'Write a skill' });
    promptStash.add('new1', 'and then this', []);
    fail(new Error('No'));
    expect(await started).toBe(false);

    createSessionMock().mockResolvedValue({ id: 'main', branch: 'grove/x', agentType: 'claude-code' });
    await draftStore.startThread({ repoPath: '/repo/one', text: 'On a schedule', focus: false });
    expect(promptStash.list('sched')).toEqual([]);
    await draftStore.startThread({ repoPath: '/repo/one', text: 'Write it again' });
    expect(promptStash.list('new2').map((p) => p.text)).toEqual(['and then this']);
    promptStash.clear('new2');
    for (const id of ['sched', 'new2']) arrivalScene.end(id);
    store.clearError();
  });

  it('leaves the empty next message alone while a file is read for it, until none is', async () => {
    const file = { name: 'a.txt', content: 'x', type: 'text' as const };
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('first');
    const started = draftStore.start({ background: true });
    let read!: (ok: boolean) => void;
    const attach = () => draftStore.attachRead(async (to) => {
      if (await new Promise<boolean>((r) => { read = r; })) draftStore.addAttachments([file], to);
    });
    attach();
    await settle();

    fail(new Error('No'));
    expect(await started).toBe(false);
    const [refused] = draftStore.refusedDrafts;
    expect(refused.draft.text).toBe('first');
    draftStore.takeBack(refused);
    expect(draftStore.openFollowUp({ id: 'f1', repoPath: '/repo/one', title: 'Later', details: '', status: 'open' } as unknown as FollowUp)).toBe(false);
    expect(draftStore.refusedDrafts).toHaveLength(1);
    read(true);
    await settle();
    expect(draftStore.draft).toMatchObject({ text: '', attachments: [file] });

    // One that couldn't be read holds nothing up.
    draftStore.removeAttachment(0);
    attach();
    await settle();
    read(false);
    await settle();
    draftStore.takeBack(refused);
    expect(draftStore.draft?.text).toBe('first');
    store.clearError();
  });

  it('drops the To do flag of a row flagged while it started, when main refuses', async () => {
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('hello');
    const started = draftStore.start();
    todoStore.ready = true;
    try {
      todoStore.set('new1', true);
      fail(new Error('Branch "feat/x" already exists'));
      expect(await started).toBe(false);
      expect(todoStore.has('new1')).toBe(false);
    } finally {
      todoStore.ids = [];
      todoStore.ready = false;
    }
  });

  it("keeps the first message of a thread closed before main replied in its paused queue, ahead of what is there", async () => {
    let finish!: (v: unknown) => void;
    createSessionMock().mockReturnValueOnce(new Promise((r) => { finish = r; }));
    promptStash.add(NEXT_THREAD, 'from before', []);
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('hello');
    const started = draftStore.start();
    messageStore.submitMessage('new1', { displayText: 'then this', outgoing: 'then this' });
    store.updateStatus('new1', 'stopped');
    finish({ id: 'new1', branch: 'grove/new1', agentType: 'claude-code' });
    expect(await started).toBe(true);

    const queue = () => messageStore.getQueue('new1').map((m) => m.outgoing);
    expect(queue()).toEqual(['hello', 'then this']);
    expect(messageStore.isQueuePaused('new1')).toBe(true);
    expect(messageStore.getMessages('new1')).toEqual([]);
    expect(messageStore.getIsRunning('new1')).toBe(false);
    expect(arrivalScene.for('new1')).toBeNull();
    expect(loadQueues().new1.map((m) => m.outgoing)).toEqual(['hello', 'then this']);
    // It started, so what was put aside before is its own.
    promptStash.clear('new1');
    expect(promptStash.list(NEXT_THREAD)).toEqual([]);

    // Opened again it waits for Resume, and goes once.
    store.updateStatus('new1', 'running');
    messageStore.ingestEvent('new1', { type: 'system_init', sessionId: 'p1', model: 'opus', tools: [] });
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
    messageStore.resumeQueue('new1');
    expect(mockGroveBench.sendMessage).toHaveBeenCalledExactlyOnceWith('new1', 'hello', undefined, undefined, { uuid: expect.any(String) });
    expect(queue()).toEqual(['then this']);
    messageStore.destroySession('new1');
  });

  it.each(['hello', '/review the last commit'])('keeps the first message (%s) of a thread closed before its agent is up in its paused queue, once', async (text) => {
    const shot = { name: 'a.png', type: 'image' as const, mediaType: 'image/png', dataUrl: 'data:image/png;base64,aGk=' };
    const saved = () => loadQueues().new1?.map((m) => m.outgoing);
    createSessionMock().mockResolvedValueOnce({ id: 'new1', branch: 'grove/new1', agentType: 'claude-code' });
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText(text);
    // A command takes no files.
    if (!text.startsWith('/')) draftStore.addAttachments([shot]);
    expect(await draftStore.start()).toBe(true);
    const [, , images, , opts] = mockGroveBench.sendMessage.mock.calls.at(-1)!;
    expect(images?.length).toBe(text.startsWith('/') ? undefined : 1);
    // Main waits for the setup, and the app may close meanwhile.
    expect(saved()).toEqual([text]);
    expect(loadQueues().new1).toMatchObject([{ first: true, sentAs: opts!.uuid }]);

    store.updateStatus('new1', 'stopped');
    messageStore.markSessionStopped('new1', { agentGone: true });
    const queue = () => messageStore.getQueue('new1').map((m) => m.outgoing);
    expect(queue()).toEqual([text]);
    expect(messageStore.isQueuePaused('new1')).toBe(true);
    expect(messageStore.getMessages('new1')).toEqual([]);

    // Another message goes first: this one still waits.
    store.updateStatus('new1', 'running');
    messageStore.ingestEvent('new1', { type: 'system_init', sessionId: 'p1', model: 'opus', tools: [] });
    messageStore.ingestEvent('new1', { type: 'user_message', text: 'another', uuid: 'u1' });
    messageStore.ingestEvent('new1', { type: 'result', subtype: 'success', isError: false });
    expect(queue()).toEqual([text]);
    expect(saved()).toEqual([text]);

    mockGroveBench.sendMessage.mockClear();
    messageStore.resumeQueue('new1');
    expect(mockGroveBench.sendMessage).toHaveBeenCalledExactlyOnceWith('new1', text, images, undefined, opts);
    messageStore.ingestEvent('new1', { type: 'user_message', text, uuid: opts!.uuid });
    expect(queue()).toEqual([]);
    expect(saved()).toBeUndefined();
    messageStore.destroySession('new1');
  });

  it('keeps the first message for a restart when main could not deliver it, until another has gone', async () => {
    createSessionMock().mockResolvedValueOnce({ id: 'new1', branch: 'grove/new1', agentType: 'claude-code' });
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('hello');
    await draftStore.start();
    const { uuid } = mockGroveBench.sendMessage.mock.calls.at(-1)![4]!;
    messageStore.ingestEvent('new1', { type: 'error', message: 'Message not delivered', undelivered: true, uuid });
    expect(loadQueues().new1).toMatchObject([{ outgoing: 'hello', first: true }]);
    messageStore.ingestEvent('new1', { type: 'user_message', text: 'hello', uuid: 'u2' });
    expect(loadQueues().new1).toBeUndefined();
    messageStore.destroySession('new1');
  });

  it('keeps what was written in a thread closed while it started, when main refuses it', async () => {
    promptStash.add(NEXT_THREAD, 'from before', []);
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_r, reject) => { fail = reject; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('hello');
    const started = draftStore.start();
    messageStore.submitMessage('new1', { displayText: 'then this', outgoing: 'then this' });
    store.updateStatus('new1', 'stopped');
    fail(new Error('No'));
    expect(await started).toBe(false);

    expect(draftStore.refusedDrafts).toMatchObject([{ error: 'No', draft: { text: 'hello', repoPath: '/repo/one' } }]);
    // Saved already.
    expect(unsentStore.load(draftStore.refusedDrafts[0].id)?.text).toBe('hello');
    expect(promptStash.list(NEXT_THREAD).map((p) => p.text)).toEqual(['then this', 'from before']);
    // Nothing pops up over what the user is doing.
    expect(draftStore.draft).toBeNull();
    expect(store.error).toBeNull();
    expect(loadQueues().new1).toBeUndefined();
  });

  it('forgets the message of a thread deleted while it starts, and keeps what was put aside before it', async () => {
    for (const accepted of [true, false]) {
      let finish!: () => void;
      createSessionMock().mockReturnValueOnce(new Promise((resolve, reject) => {
        finish = () => (accepted ? resolve({ id: 'new1', branch: 'grove/new1', agentType: 'claude-code' }) : reject(new Error('This operation was aborted')));
      }));
      promptStash.clear(NEXT_THREAD);
      promptStash.add(NEXT_THREAD, 'from before', []);
      draftStore.open('/repo/one');
      await settle();
      draftStore.setText('hello');
      const started = draftStore.start();
      promptStash.add('new1', 'put aside in it', []);
      // As Delete does it: main is asked, and what is kept goes once it is done.
      store.deleting = new Set(['new1']);
      store.updateStatus('new1', 'stopped');
      finish();
      await started;
      forgetConversation('new1');
      store.deleting = new Set();

      expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();
      expect(draftStore.refusedDrafts).toEqual([]);
      expect(loadQueues().new1).toBeUndefined();
      expect(promptStash.list('new1')).toEqual([]);
      expect(promptStash.list(NEXT_THREAD).map((p) => p.text)).toEqual(['from before']);
    }
  });

  it('opens no draft and shows no error for a thread closed before main replied', async () => {
    let finish!: (v: unknown) => void;
    createSessionMock().mockReturnValueOnce(new Promise((r) => { finish = r; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('hello');
    const started = draftStore.start();
    store.updateStatus('new1', 'stopped');
    finish({ id: 'new1', branch: 'grove/new1', agentType: 'claude-code' });
    expect(await started).toBe(true);
    expect(mockGroveBench.sendMessage).not.toHaveBeenCalled();

    arrivalScene.end('new1');

    // Main refuses it: that isn't an error to show.
    vi.mocked(crypto.randomUUID).mockReturnValueOnce('new2' as ReturnType<typeof crypto.randomUUID>);
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_r, reject) => { fail = reject; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('again');
    const second = draftStore.start();
    store.updateStatus('new2', 'stopped');
    fail(new Error('This operation was aborted'));
    expect(await second).toBe(false);
    expect(draftStore.draft).toBeNull();
    expect(store.error).toBeNull();
    expect(store.sessions.find((s) => s.id === 'new2')).toBeUndefined();
    arrivalScene.end('new2');
  });

  it('drops a thread closed before main heard of it', async () => {
    draftStore.open('/repo/one');
    await settle();
    // No base branch yet, so starting looks it up first.
    draftStore.setStart({ kind: 'new', branchName: '', baseBranch: '' });
    let base!: (b: string) => void;
    mockGroveBench.getDefaultBranch.mockReturnValueOnce(new Promise((r) => { base = r; }));
    const started = draftStore.start();
    store.updateStatus('new1', 'stopped');
    base('main');
    expect(await started).toBe(false);
    expect(createSessionMock()).not.toHaveBeenCalled();
    expect(store.sessions.find((s) => s.id === 'new1')).toBeUndefined();
  });

  it('keeps the message of one closed before main heard of it', async () => {
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('hello');
    draftStore.setStart({ kind: 'new', branchName: '', baseBranch: '' });
    let base!: (b: string) => void;
    mockGroveBench.getDefaultBranch.mockReturnValueOnce(new Promise((r) => { base = r; }));
    const started = draftStore.start();
    store.updateStatus('new1', 'stopped');
    base('main');
    expect(await started).toBe(false);
    expect(createSessionMock()).not.toHaveBeenCalled();
    expect(draftStore.refusedDrafts).toMatchObject([{ error: 'This thread was closed before it started.', draft: { text: 'hello' } }]);
    expect(draftStore.draft).toBeNull();
  });

  it('keeps a draft with a message opened meanwhile, and says what failed in a toast', async () => {
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_r, reject) => { fail = reject; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('first');
    const started = draftStore.start();
    draftStore.open('/repo/two');
    draftStore.setText('second');

    fail(new Error('Branch "feat/x" already exists'));
    expect(await started).toBe(false);
    expect(draftStore.draft?.text).toBe('second');
    expect(store.error).toContain('already exists');
    store.clearError();
  });

  it('keeps a draft with only files opened meanwhile', async () => {
    let fail!: (e: Error) => void;
    createSessionMock().mockReturnValueOnce(new Promise((_r, reject) => { fail = reject; }));
    draftStore.open('/repo/one');
    await settle();
    draftStore.setText('first');
    const started = draftStore.start();
    draftStore.open('/repo/two');
    draftStore.addAttachments([{ name: 'notes.md', content: 'steps', type: 'text' }]);

    fail(new Error('Branch "feat/x" already exists'));
    expect(await started).toBe(false);
    expect(draftStore.draft?.attachments.map((f) => f.name)).toEqual(['notes.md']);
    expect(store.error).toContain('already exists');
    store.clearError();
  });

  it('sends an image with nothing typed as the first message', async () => {
    draftStore.open('/repo/one');
    await settle();
    draftStore.addAttachments([{ name: 'shot.png', dataUrl: 'data:image/png;base64,AAAA', type: 'image' }]);
    expect(draftStore.attachmentProblem).toBeNull();
    expect(await draftStore.start()).toBe(true);
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith('new1', '', [{ name: 'shot.png', data: 'AAAA', mediaType: 'image/png' }], undefined, { uuid: expect.any(String) });
    arrivalScene.end('new1');
  });

  it("says in the thread when its first message's files won't outlast a restart, unless it started out of sight", async () => {
    const shot = { name: 'shot.png', dataUrl: `data:image/png;base64,${'A'.repeat(5_300_000)}`, type: 'image' as const };
    for (const background of [false, true]) {
      createSessionMock().mockReturnValueOnce(new Promise(() => {}));
      draftStore.open('/repo/one');
      await settle();
      draftStore.setText('look at this');
      draftStore.addAttachments([shot]);
      void draftStore.start({ background });
      expect(loadQueues().new1).toMatchObject([{ typed: { text: 'look at this', attachments: [] }, lost: ['shot.png'] }]);
      expect(unsentStore.takeNotice('new1')?.text).toEqual(background ? undefined : expect.stringContaining('too big to save'));
      messageStore.destroySession('new1');
      arrivalScene.end('new1');
      draftStore.discard();
      store.sessions = [];
    }
  });

  it('will not start with files and a slash command', async () => {
    draftStore.open('/repo/one');
    await settle();
    draftStore.addAttachments([{ name: 'notes.md', content: 'steps', type: 'text' }]);
    draftStore.setText('/src/app.ts fails');
    expect(draftStore.attachmentProblem).toBeNull();
    draftStore.setText('/review this');
    expect(draftStore.attachmentProblem).toMatch(/slash command can't take attached files/);
    expect(await draftStore.start()).toBe(false);
    expect(createSessionMock()).not.toHaveBeenCalled();
    expect(draftStore.draft).not.toBeNull();
  });

  it('will not start an existing-branch draft with no branch', async () => {
    draftStore.open('/repo/one');
    draftStore.setStart({ kind: 'existing', branch: '' });
    expect(await draftStore.start()).toBe(false);
    expect(createSessionMock()).not.toHaveBeenCalled();
  });
});

describe('draftStore review fixes', () => {
  it('starts a PR on the saved default mode, not Plan', async () => {
    settingsStore.current = { ...settingsStore.current, adapterDefaults: { 'claude-code': { permissionMode: 'acceptEdits' } } };
    draftStore.open('/repo/one');
    await settle();
    draftStore.setStart({ kind: 'existing', branch: 'feat/a', pr: { number: 7, title: 'Add login' } });
    expect(draftStore.controlValue('permissionMode')).toBe('acceptEdits');
    expect(draftStore.buildOpts(draftStore.draft!, '').permissionMode).toBeUndefined();
  });

  it("shows the project's own mode and base branch", async () => {
    settingsStore.current = {
      ...settingsStore.current, defaultBaseBranch: 'develop', adapterDefaults: { 'claude-code': { permissionMode: 'acceptEdits' } },
      projectSettings: { '/repo/one': { baseBranch: 'next', permissionModes: { 'claude-code': 'plan' } } },
    };
    try {
      draftStore.open('/repo/one');
      await settle();
      expect(draftStore.controlValue('permissionMode')).toBe('plan');
      expect(draftStore.draft?.start).toMatchObject({ kind: 'new', baseBranch: 'next' });
      // Main applies the same one: only what is picked is sent.
      expect(draftStore.buildOpts(draftStore.draft!, 'next').permissionMode).toBeUndefined();

      draftStore.open('/repo/two');
      await settle();
      expect(draftStore.controlValue('permissionMode')).toBe('acceptEdits');
      expect(draftStore.draft?.start).toMatchObject({ kind: 'new', baseBranch: 'develop' });
    } finally {
      settingsStore.current = { ...settingsStore.current, defaultBaseBranch: '', projectSettings: {} };
    }
  });

  it('refuses to start in a project that was removed', async () => {
    draftStore.open('/repo/one');
    await settle();
    store.repos = ['/repo/two'];
    expect(await draftStore.start()).toBe(false);
    expect(draftStore.error).toContain('project was removed');
    expect(createSessionMock()).not.toHaveBeenCalled();
  });
});

describe('draftStore in a folder project without git', () => {
  beforeEach(() => {
    store.setFolderProject('/repo/two', true);
    mockGroveBench.repoKind.mockResolvedValue('folder');
  });
  afterEach(() => {
    store.setFolderProject('/repo/two', false);
    mockGroveBench.repoKind.mockResolvedValue('git');
  });

  it('starts in the project folder itself', async () => {
    draftStore.open('/repo/two');
    await settle();
    expect(draftStore.draft?.start).toEqual({ kind: 'folder' });
    draftStore.resetToNewBranch();
    expect(draftStore.draft?.start).toEqual({ kind: 'folder' });
    expect(mockGroveBench.getDefaultBranch).not.toHaveBeenCalled();
  });

  it('creates a conversation in the folder and marks it as having no git', async () => {
    createSessionMock().mockResolvedValue({ id: 'new1', branch: '', agentType: 'claude-code', noGit: true });
    draftStore.open('/repo/two');
    await settle();
    expect(await draftStore.start()).toBe(true);
    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ repoPath: '/repo/two', branchName: '', direct: true }));
    expect(store.sessions.find((s) => s.id === 'new1')).toMatchObject({ direct: true, noGit: true, status: 'running' });
  });

  it('goes back to a new branch when the folder has become a git repository since launch', async () => {
    mockGroveBench.repoKind.mockResolvedValue('git');
    draftStore.open('/repo/two');
    await settle();
    expect(store.isFolderProject('/repo/two')).toBe(false);
    expect(draftStore.draft?.start).toMatchObject({ kind: 'new', baseBranch: 'main' });
  });

  it('keeps a status main sent before it replied', async () => {
    let finish!: (v: unknown) => void;
    createSessionMock().mockReturnValueOnce(new Promise((r) => { finish = r; }));
    draftStore.open('/repo/two');
    await settle();
    const started = draftStore.start();
    expect(store.sessions.find((s) => s.id === 'new1')).toMatchObject({ direct: true, status: 'starting' });
    store.updateStatus('new1', 'error');
    finish({ id: 'new1', branch: '', agentType: 'claude-code', noGit: true });
    await started;
    expect(store.sessions.find((s) => s.id === 'new1')?.status).toBe('error');
  });

  it('trusts main over its own flag when marking the new conversation', async () => {
    // Main found a repository after all, so the conversation runs with git.
    createSessionMock().mockResolvedValue({ id: 'new1', branch: 'main', agentType: 'claude-code' });
    draftStore.open('/repo/two');
    await settle();
    expect(await draftStore.start()).toBe(true);
    expect(store.sessions.find((s) => s.id === 'new1')?.noGit).toBeUndefined();
  });
});

describe('draftStore.start while it is still starting', () => {
  it('files the conversation under the project it started in, even if the picker changes', async () => {
    let finish!: (v: unknown) => void;
    createSessionMock().mockReturnValueOnce(new Promise((r) => { finish = r; }));
    draftStore.open('/repo/one');
    draftStore.setText('hello');
    await settle();

    const started = draftStore.start();
    await settle();
    draftStore.setRepo('/repo/two');
    finish({ id: 'new1', branch: 'grove/new1', agentType: 'claude-code' });
    await started;

    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ repoPath: '/repo/one' }));
    expect(store.sessions.find((s) => s.id === 'new1')?.repoPath).toBe('/repo/one');
  });

  it('stops the first prompt when the user pressed Stop before main had it', async () => {
    let finish!: (v: unknown) => void;
    createSessionMock().mockReturnValueOnce(new Promise((r) => { finish = r; }));
    draftStore.open('/repo/one');
    draftStore.setText('oops');
    await settle();

    const started = draftStore.start();
    await settle();
    const { id } = createSessionMock().mock.calls.at(-1)![0] as { id: string };
    messageStore.markSessionStopped(id, { byUser: true });
    finish({ id, branch: 'grove/new1', agentType: 'claude-code' });
    await started;

    // Sent all the same, so main keeps its text, then stopped.
    const [sent] = vi.mocked(mockGroveBench.sendMessage).mock.invocationCallOrder;
    const [stopped] = vi.mocked(mockGroveBench.stopSession).mock.invocationCallOrder;
    expect(mockGroveBench.stopSession).toHaveBeenCalledWith(id);
    expect(sent).toBeLessThan(stopped);
  });

  it('leaves a new draft opened meanwhile alone', async () => {
    let finish!: (v: unknown) => void;
    createSessionMock().mockReturnValueOnce(new Promise((r) => { finish = r; }));
    draftStore.open('/repo/one');
    draftStore.setText('first');
    await settle();

    const started = draftStore.start();
    await settle();
    draftStore.discard();
    draftStore.open('/repo/two');
    draftStore.setText('second, still being typed');
    finish({ id: 'new1', branch: 'grove/new1', agentType: 'claude-code' });
    await started;

    expect(draftStore.draft?.text).toBe('second, still being typed');
  });
});

describe('draft in a group', () => {
  let billing: string;

  beforeEach(() => {
    groupStore.ready = true;
    store.sessions = [{ id: 'api1', branch: 'feat/billing', repoPath: '/repo/one', status: 'running' }] as any;
    billing = groupStore.create('Billing', ['api1'])!.id;
  });

  it('starts a new branch with the group\'s branch name, but not where the group has one', async () => {
    draftStore.open('/repo/two', { group: { groupId: billing } });
    await settle();
    expect(draftStore.draft).toMatchObject({ groupId: billing, start: { kind: 'new', branchName: 'feat/billing', baseBranch: 'main' } });
    expect(draftStore.onGroupBranch).toBe(true);
    expect(draftStore.groupName).toBe('Billing');

    // The group's conversation in /repo/one has the branch there already.
    draftStore.setRepo('/repo/one');
    expect(draftStore.draft?.start).toMatchObject({ kind: 'new', branchName: '' });
    expect(draftStore.onGroupBranch).toBe(false);
  });

  it('moves an open draft into the group, keeping its message', () => {
    draftStore.open('/repo/two');
    draftStore.setText('keep me');
    draftStore.open('/repo/two', { group: { groupId: billing } });
    expect(draftStore.draft).toMatchObject({ groupId: billing, text: 'keep me', start: { branchName: 'feat/billing' } });
  });

  it('leaves the group when opened from a project, dropping the group\'s branch name', () => {
    draftStore.open('/repo/two', { group: { groupId: billing } });
    draftStore.open('/repo/two');
    expect(draftStore.draft?.groupId).toBeUndefined();
    expect(draftStore.draft?.start).toMatchObject({ kind: 'new', branchName: '' });
  });

  it('stays in the group when shown again without a project', () => {
    draftStore.open('/repo/two', { group: { groupId: billing } });
    draftStore.open();
    expect(draftStore.draft?.groupId).toBe(billing);
  });

  it('leaving the group keeps a branch the user picked', () => {
    draftStore.open('/repo/two', { group: { groupId: billing } });
    draftStore.setStart({ kind: 'new', branchName: 'mine', baseBranch: 'main' });
    draftStore.leaveGroup();
    expect(draftStore.draft?.groupId).toBeUndefined();
    expect(draftStore.draft?.start).toMatchObject({ branchName: 'mine' });
  });

  it('asks main to continue the group\'s branch, and joins the group when it starts', async () => {
    draftStore.open('/repo/two', { group: { groupId: billing } });
    await settle();
    expect(await draftStore.start()).toBe(true);
    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ repoPath: '/repo/two', branchName: 'feat/billing', continueBranch: true }));
    expect(groupStore.get(billing)?.sessionIds).toEqual(['api1', 'new1']);
  });

  it('doesn\'t ask to continue a branch the user renamed', async () => {
    draftStore.open('/repo/two', { group: { groupId: billing } });
    await settle();
    draftStore.setStart({ kind: 'new', branchName: 'feat/other', baseBranch: 'main' });
    await draftStore.start();
    expect(createSessionMock().mock.calls[0][0]).not.toHaveProperty('continueBranch');
    expect(groupStore.get(billing)?.sessionIds).toEqual(['api1', 'new1']);
  });

  it('starts anyway when the group was dropped meanwhile', async () => {
    draftStore.open('/repo/two', { group: { groupId: billing } });
    await settle();
    groupStore.ungroup(billing);
    expect(await draftStore.start()).toBe(true);
    expect(groupStore.groups).toEqual([]);
  });

  describe('a new group', () => {
    it('is made only when its first conversation starts', async () => {
      groupStore.ungroup(billing);
      draftStore.open('/repo/two', { group: { newGroupName: 'Payments' } });
      expect(draftStore.groupName).toBe('Payments');
      expect(groupStore.groups).toEqual([]);

      await draftStore.start();
      expect(groupStore.groups).toEqual([expect.objectContaining({ name: 'Payments', sessionIds: ['new1'] })]);
    });

    it('leaves nothing behind when the draft is discarded', () => {
      groupStore.ungroup(billing);
      draftStore.open('/repo/two', { group: { newGroupName: 'Payments' } });
      draftStore.discard();
      expect(groupStore.groups).toEqual([]);
    });

    it('is replaced by joining an existing group', () => {
      draftStore.open('/repo/two', { group: { newGroupName: 'Payments' } });
      draftStore.open('/repo/two', { group: { groupId: billing } });
      expect(draftStore.draft?.newGroupName).toBeUndefined();
      expect(draftStore.draft?.groupId).toBe(billing);
    });
  });
});

describe('draftStore.startThread', () => {
  it('starts a thread with the given message, agent and model, and leaves the user\'s draft alone', async () => {
    draftStore.open('/repo/two');
    draftStore.setText('half typed');
    await settle();

    expect(await draftStore.startThread({
      repoPath: '/repo/one', agentId: 'codex', model: 'o4', start: { kind: 'new', branchName: '', baseBranch: '' }, text: 'Write a skill',
    })).toBe(true);
    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({
      repoPath: '/repo/one', adapterType: 'codex', model: 'o4', branchName: '', baseBranch: 'main',
    }));
    expect(mockGroveBench.sendMessage).toHaveBeenCalledWith('new1', 'Write a skill', undefined, undefined, { uuid: expect.any(String) });
    expect(store.activeSessionId).toBe('new1');
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo/two', text: 'half typed' });
    arrivalScene.end('new1');
  });

  it('starts without taking the screen when asked, in the mode given, and returns its id', async () => {
    store.activeSessionId = 'shown';
    expect(await draftStore.startThreadFor({
      repoPath: '/repo/one', text: 'Next issue', controls: { permissionMode: 'plan' }, focus: false,
    })).toEqual({ id: 'new1' });
    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ repoPath: '/repo/one', permissionMode: 'plan' }));
    expect(store.activeSessionId).toBe('shown');
    expect(store.sessions.some((s) => s.id === 'new1')).toBe(true);
    arrivalScene.end('new1');
  });

  it('runs in the project folder when asked', async () => {
    createSessionMock().mockResolvedValue({ id: 'new1', branch: 'main', agentType: 'claude-code' });
    await draftStore.startThread({ repoPath: '/repo/one', start: { kind: 'folder' }, text: 'Write a skill' });
    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ repoPath: '/repo/one', direct: true }));
    expect(store.sessions.find((s) => s.id === 'new1')).toMatchObject({ direct: true, status: 'running' });
    arrivalScene.end('new1');
  });

  it('runs in the folder of a project without git, whatever start says', async () => {
    store.setFolderProject('/repo/two', true);
    try {
      createSessionMock().mockResolvedValue({ id: 'new1', branch: '', agentType: 'claude-code', noGit: true });
      await draftStore.startThread({ repoPath: '/repo/two', start: { kind: 'new', branchName: '', baseBranch: '' }, text: 'Write a skill' });
      expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ direct: true }));
      expect(mockGroveBench.getDefaultBranch).not.toHaveBeenCalled();
    } finally {
      store.setFolderProject('/repo/two', false);
      arrivalScene.end('new1');
    }
  });

  it('falls back to the default agent, without the model, when the agent asked for is not offered', async () => {
    agentsStore.list = [...agentsStore.list, { id: 'opencode', displayName: 'OpenCode', capabilities: {}, stage: 'alpha' }];
    await draftStore.startThread({ repoPath: '/repo/one', agentId: 'opencode', model: 'big', text: 'Write a skill' });
    const opts = createSessionMock().mock.calls[0][0];
    expect(opts.adapterType).toBe('claude-code');
    expect(opts.model).toBeUndefined();
    arrivalScene.end('new1');
  });

  it('says what went wrong in a toast when main refuses, and brings no draft back', async () => {
    createSessionMock().mockRejectedValue(new Error('Branch "feat/x" already exists'));
    expect(await draftStore.startThread({ repoPath: '/repo/one', text: 'Write a skill' })).toBe(false);
    expect(store.error).toContain('already exists');
    expect(store.sessions.find((s) => s.id === 'new1')).toBeUndefined();
    expect(draftStore.draft).toBeNull();
    store.clearError();
  });

  it('brings back the thread that was on screen when main refuses', async () => {
    store.sessions = [{ id: 's1', branch: 'feat/x', repoPath: '/repo/one', status: 'running', agentType: 'claude-code' }];
    store.activeSessionId = 's1';
    createSessionMock().mockRejectedValue(new Error('Claude Agent isn\'t installed'));
    expect(await draftStore.startThread({ repoPath: '/repo/one', text: 'Write a skill' })).toBe(false);
    expect(store.activeSessionId).toBe('s1');
    expect(store.error).toContain("isn't installed");
    store.clearError();
  });

  it('with strictAgent, refuses an agent that is not offered instead of using the default', async () => {
    agentsStore.list = [...agentsStore.list, { id: 'opencode', displayName: 'OpenCode', capabilities: {}, stage: 'alpha' }];
    expect(await draftStore.startThreadFor({ repoPath: '/repo/one', agentId: 'opencode', text: 'Next issue', strictAgent: true }))
      .toEqual({ error: 'its agent is turned off or was removed' });
    expect(await draftStore.startThreadFor({ repoPath: '/repo/one', agentId: 'gone', text: 'Next issue', strictAgent: true }))
      .toEqual({ error: 'its agent is turned off or was removed' });
    expect(createSessionMock()).not.toHaveBeenCalled();
    expect(store.error).toContain('turned off or was removed');
    store.clearError();
  });

  it('with strictAgent, loads the agents first when nothing has yet', async () => {
    agentsStore.list = [];
    agentsStore.loaded = false;
    mockGroveBench.listAdapters.mockResolvedValue([{ id: 'codex', displayName: 'Codex', capabilities: {} }]);
    expect(await draftStore.startThreadFor({ repoPath: '/repo/one', agentId: 'codex', text: 'Next issue', strictAgent: true }))
      .toEqual({ id: 'new1' });
    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ adapterType: 'codex' }));
    arrivalScene.end('new1');
  });

  it('when quiet, hands back main\'s reason without a toast', async () => {
    createSessionMock().mockRejectedValue(new Error('Branch "feat/x" already exists'));
    expect(await draftStore.startThreadFor({ repoPath: '/repo/one', text: 'Next issue', quiet: true }))
      .toEqual({ error: 'Branch "feat/x" already exists' });
    expect(store.error).toBeNull();
  });

  it('refuses a project that was removed', async () => {
    expect(await draftStore.startThread({ repoPath: '/repo/gone', text: 'Write a skill' })).toBe(false);
    expect(createSessionMock()).not.toHaveBeenCalled();
    expect(store.error).toContain('project was removed');
    store.clearError();
  });
});

describe('draftStore.openFollowUp', () => {
  const followUp = {
    id: 'a1b2c3', repoPath: '/repo/two', title: 'Add tests', details: 'Cover refresh()', createdAt: 0,
    fromLabel: 'Fix login', fromBranch: 'claude/login',
  };

  it("opens the draft in the follow-up's project with it as the first message", () => {
    expect(draftStore.openFollowUp(followUp)).toBe(true);
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo/two', followUpId: 'a1b2c3' });
    expect(draftStore.draft?.text).toBe('Add tests\n\nCover refresh()\n\n'
      + '(This is follow-up a1b2c3. It was added in the thread "Fix login" (branch claude/login). When it\'s done, mark it done with followup_done. '
      + 'If it turns out it isn\'t needed, close it with followup_close and say why.)');
    expect(draftStore.visible).toBe(true);
  });

  it("leaves a draft with a message of its own as it is, and shows it", () => {
    draftStore.open('/repo/one');
    draftStore.setText('my own words');
    store.activeSessionId = 's1';
    expect(draftStore.openFollowUp(followUp)).toBe(false);
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo/one', text: 'my own words' });
    expect(draftStore.draft).not.toHaveProperty('followUpId');
    expect(store.activeSessionId).toBeNull();
  });

  it('notes the thread against the follow-up once it starts', async () => {
    draftStore.openFollowUp(followUp);
    await settle();
    const started = draftStore.start();
    expect(draftStore.isStarting('a1b2c3')).toBe(true);
    expect(await started).toBe(true);
    await vi.waitFor(() => expect(draftStore.isStarting('a1b2c3')).toBe(false));
    expect(mockGroveBench.followUpStarted).toHaveBeenCalledWith('a1b2c3', 'new1');
  });

  it("doesn't note a thread whose message has become about something else, but does one only reworded", async () => {
    followUpsStore.list = [followUp];
    draftStore.openFollowUp(followUp);
    draftStore.setText('Try a dark theme');
    await settle();
    expect(await draftStore.start()).toBe(true);
    expect(mockGroveBench.followUpStarted).not.toHaveBeenCalled();

    draftStore.openFollowUp(followUp);
    draftStore.setText('Please write the tests for refresh()');
    await settle();
    expect(await draftStore.start()).toBe(true);
    expect(mockGroveBench.followUpStarted).toHaveBeenCalledWith('a1b2c3', 'new1');
    followUpsStore.list = [];
  });

  it('drops the link when the draft moves to another project', async () => {
    draftStore.openFollowUp(followUp);
    draftStore.open('/repo/one');
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo/one' });
    expect(draftStore.draft).not.toHaveProperty('followUpId');
    await settle();
    await draftStore.start();
    expect(mockGroveBench.followUpStarted).not.toHaveBeenCalled();
  });

  it("doesn't note a thread that didn't start", async () => {
    createSessionMock().mockRejectedValue(new Error('no'));
    draftStore.openFollowUp(followUp);
    await settle();
    expect(await draftStore.start()).toBe(false);
    expect(mockGroveBench.followUpStarted).not.toHaveBeenCalled();
  });
});

describe('draftStore.openReview', () => {
  const pr = { number: 7, title: 'Fix login', author: 'sam', headRefName: 'fix/login' };

  it("opens the draft on the PR's branch with a review prompt to look over", () => {
    expect(draftStore.openReview('/repo/two', pr)).toBe(true);
    expect(draftStore.draft).toMatchObject({
      repoPath: '/repo/two',
      start: { kind: 'existing', branch: 'fix/login', pr: { number: 7, title: 'Fix login' } },
    });
    expect(draftStore.draft?.text).toMatch(/^Review pull request #7, titled "Fix login", by sam/);
    expect(draftStore.visible).toBe(true);
    // Nothing is sent until the user sends it.
    expect(createSessionMock()).not.toHaveBeenCalled();
  });

  it('starts the thread on that branch once sent', async () => {
    draftStore.openReview('/repo/two', pr);
    await settle();
    expect(await draftStore.start()).toBe(true);
    expect(createSessionMock()).toHaveBeenCalledWith(expect.objectContaining({ repoPath: '/repo/two', branchName: 'fix/login', useExisting: true }));
  });

  it('leaves a draft with a message of its own as it is, and shows it', () => {
    draftStore.open('/repo/one');
    draftStore.setText('my own words');
    store.activeSessionId = 's1';
    expect(draftStore.openReview('/repo/two', pr)).toBe(false);
    expect(draftStore.draft).toMatchObject({ repoPath: '/repo/one', text: 'my own words', start: { kind: 'new' } });
    expect(store.activeSessionId).toBeNull();
  });
});
