import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import { allCommands } from './app-commands.js';
import { mayLead, searchCommands } from './command-search.js';
import { COMMAND_GROUPS } from './commands.js';
import WorkspacePane from '../components/WorkspacePane.svelte';
import { agentModelsStore } from '../stores/agentModels.svelte.js';
import { agentMonitorStore } from '../stores/agentMonitor.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { boardStore } from '../stores/board.svelte.js';
import { bookmarkStore } from '../stores/bookmarks.svelte.js';
import { draftStore } from '../stores/draft.svelte.js';
import { followUpsStore } from '../stores/followUps.svelte.js';
import { gitRequestStore } from '../stores/gitRequests.svelte.js';
import { gitStatusStore } from '../stores/gitStatus.svelte.js';
import { goalStore } from '../stores/goals.svelte.js';
import { linkedStore } from '../stores/linked.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
import { threadActionsStore, type ThreadAction } from '../stores/threadActions.svelte.js';
import { threadItemsStore } from '../stores/threadItems.svelte.js';
import { usageReportStore } from '../stores/usageReport.svelte.js';
import type { ControlDescriptor } from '../../shared/types.js';

const ID = 's1';
const MODE: ControlDescriptor = {
  id: 'permissionMode', label: 'Mode', default: 'default',
  options: [{ value: 'default', label: 'Ask' }, { value: 'plan', label: 'Plan' }],
};
const EFFORT: ControlDescriptor = {
  id: 'effort', label: 'Effort', default: 'high',
  options: [{ value: 'high', label: 'High' }, { value: 'max', label: 'Max' }],
};

const settle = () => new Promise((r) => setTimeout(r, 0));
const labels = (group?: string) => allCommands().filter((c) => !group || c.group === group).map((c) => c.label);
const ids = () => allCommands().map((c) => c.id);
function command(id: string) {
  const found = allCommands().find((c) => c.id === id);
  if (!found) throw new Error(`no command ${id} in ${ids().join(', ')}`);
  return found;
}

function openThread(over: object = {}) {
  store.sessions = [{ id: ID, branch: 'feat', repoPath: '/code/api', status: 'running', agentType: 'claude-code', ...over }] as never;
  store.activeSessionId = ID;
}

const action = vi.fn();
const finish = vi.fn();
const row = (label: string, icon: ThreadAction['icon'], over: Partial<ThreadAction> = {}): ThreadAction => ({ label, icon, action: () => action(label), ...over });
let menu: ThreadAction[];
let takeAway: () => void;

/** The branch's next step, as the ship track gives it. */
function nextStep(what: string) {
  const now = prStore.branchShip(ID);
  vi.spyOn(prStore, 'branchShip').mockReturnValue({
    ...now, track: { ...now.track, actionable: true, next: { step: 'push', headline: '2 commits not pushed', action: what, tone: 'act' } },
  } as never);
}

/** Everything git or GitHub that changes something. */
const MUTATING = ['push', 'commit', 'gitRebase', 'gitSquash', 'gitCherryPick', 'switchBranch', 'mergePr', 'deletePrBranch', 'createPr', 'setPrAutoMerge',
  'setPrDraft', 'setPrOpen', 'updatePrBranch', 'submitPrReview', 'replyToPrComment', 'setPrThreadResolved', 'stageFile', 'unstageFile', 'revertFile'] as const;

beforeEach(() => {
  vi.clearAllMocks();
  store.repos = ['/code/api'];
  menu = [row('Mark as To Do', 'todo'), row('Rename', 'rename'), row('Open Folder', 'folder'), row('Close Thread', 'close'), row('Delete Thread', 'destroy', { variant: 'destructive' })];
  takeAway = threadActionsStore.provide({ items: () => menu, finish, open: (id) => { store.activeSessionId = id; } });
  settingsStore.loaded = true;
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  takeAway();
  draftStore.discard();
  draftStore.aside = false;
  boardStore.close();
  await settle(); // a refresh or load still under way lands now
  messageStore.destroyAllSessions();
  messageStore.controlsBySession = {};
  messageStore.setActiveTab(ID, 'activity');
  gitStatusStore.clear(ID);
  linkedStore.forget(ID);
  threadItemsStore.destroy(ID);
  goalStore.goals = {};
  goalStore.editRequest = null;
  pickedProjectStore.pick(null);
  settingsStore.current = { ...settingsStore.current, boardView: false, showConversationGoal: false, theme: 'system' };
  settingsStore.draft = { ...settingsStore.current };
  settingsStore.loaded = false;
  settingsStore.panelOpen = false;
  settingsStore.requestedSection = null;
  bookmarkStore.drawerOpen = false;
  followUpsStore.drawerOpen = false;
  skillsPanelStore.close();
  usageReportStore.open = false;
  agentMonitorStore.open = false;
  agentsStore.list = [];
  agentsStore.loaded = false;
  store.finderOpen = false;
  store.messageBoxFocus = null;
  store.error = null;
  store.sessions = [];
  store.repos = [];
  store.activeSessionId = null;
});

describe('what is listed', () => {
  it('has nothing about a thread on the landing or the board', () => {
    const groups = () => [...new Set(allCommands().map((c) => c.group))];
    expect(groups()).toEqual(['Go to', 'App']);
    expect(labels()).toContain('New thread');
    // Already there.
    expect(labels()).not.toContain('Home');

    settingsStore.current = { ...settingsStore.current, boardView: true };
    expect(labels()).toContain('Board');
    boardStore.show();
    expect(groups()).toEqual(['Go to', 'App']);
    expect(labels()).not.toContain('Board');
    expect(labels()).toContain('Home');
  });

  it('has no New thread without a project to start one in', () => {
    store.repos = [];
    expect(labels('App')).not.toContain('New thread');
  });

  it("has the thread's panels, views, menu and git with one open", () => {
    openThread();
    expect(labels('This thread')).toEqual([
      'Changes', 'By turn', 'Terminal', 'Preview', 'Branch and PR',
      'Thread view: Detailed', 'Thread view: Summary', 'Thread view: Focus', 'Skills in this thread',
      'Rename Thread…', 'Mark as To Do', 'Open Folder', 'Done', 'Close Thread', 'Delete Thread…',
    ]);
    expect(labels('Git')).toEqual(['Switch branch…', 'Rebase, squash or cherry-pick…']);
    expect(command('thread:destroy').destructive).toBe(true);
    // Only a thread with files has a Files button.
    threadItemsStore.bySession = { [ID]: { files: [{}] } } as never;
    expect(labels('This thread')).toContain('Files');
  });

  it('is the same for a sleeping thread', () => {
    openThread();
    const running = ids();
    openThread({ status: 'sleeping' });
    expect(ids()).toEqual(running);
  });

  it('has only what the sidebar can do to a thread that is stopped', () => {
    openThread({ status: 'stopped' });
    messageStore.controlsBySession = { [ID]: { descriptors: [MODE], values: {} } };
    expect(labels('This thread')).toEqual(['Rename Thread…', 'Mark as To Do', 'Open Folder', 'Close Thread', 'Delete Thread…']);
    expect(labels('Agent')).toEqual([]);
    expect(labels('Git')).toEqual([]);
  });

  it('has no git, nor the panels that need it, without git', () => {
    openThread({ noGit: true, branch: '' });
    nextStep('push');
    expect(labels('Git')).toEqual([]);
    const panels = ids().filter((id) => id.startsWith('thread:panel:'));
    expect(panels).toEqual(['thread:panel:terminal', 'thread:panel:preview']);
  });

  it('has no Switch branch while the agent works, as the picker is off', () => {
    openThread();
    messageStore.setIsRunning(ID, true);
    expect(labels('Git')).not.toContain('Switch branch…');
  });

  it('brings a drawer covered by another panel back over it', () => {
    openThread();
    const drawers = { bookmarks: bookmarkStore, 'follow-ups:/code/api': followUpsStore };
    for (const [page, drawer] of Object.entries(drawers)) {
      command(`go:${page}`).run();
      expect(drawer.drawerOpen).toBe(true);
      messageStore.setActiveTab(ID, 'changes');
      expect(messageStore.getTabOpening(ID)).toBeGreaterThan(drawer.opening);
      command(`go:${page}`).run();
      expect(drawer.drawerOpen).toBe(true);
      expect(drawer.opening).toBeGreaterThan(messageStore.getTabOpening(ID));
      messageStore.setActiveTab(ID, 'activity');
    }
  });

  it('starts with one that changes nothing, as Enter runs it with nothing typed', async () => {
    /** The first as the palette lists them, by group. */
    const first = () => COMMAND_GROUPS.flatMap((g) => allCommands().filter((c) => c.group === g))[0];
    expect(first().id).toBe('go:find'); // the landing
    boardStore.show();
    expect(first().id).toBe('go:find');
    boardStore.close();

    messageStore.controlsBySession = { [ID]: { descriptors: [MODE], values: {} } };
    openThread();
    messageStore.setIsRunning(ID, true);
    expect(first().id).toBe('thread:panel:changes');
    messageStore.setActiveTab(ID, 'changes');
    expect(first().id).toBe('thread:panel:changes');
    openThread({ noGit: true });
    expect(first().id).toBe('thread:panel:terminal');
    openThread({ status: 'stopped' });
    expect(first().id).toBe('thread:rename');

    // The new thread's mode and model, each the one it has already.
    store.activeSessionId = null;
    agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: {}, isDefault: true }] as never;
    agentsStore.loaded = true;
    mockGroveBench.getModels.mockResolvedValueOnce([{ id: 'opus', label: 'Opus' }]);
    mockGroveBench.getAdapterControls.mockResolvedValueOnce([{ ...MODE, default: 'plan' }]);
    draftStore.open('/code/api');
    await settle();
    expect(first()).toMatchObject({ label: 'Mode: Plan', current: true });
    first().run();
    expect(draftStore.draft?.controls).toEqual({});
  });

  it('marks what ends something or changes the mode, so Enter never repeats it from Recent', () => {
    messageStore.controlsBySession = { [ID]: { descriptors: [MODE, EFFORT], values: {} } };
    openThread();
    messageStore.setIsRunning(ID, true);
    expect(allCommands().filter((c) => c.careful || c.destructive).map((c) => c.label))
      .toEqual(['Done', 'Close Thread', 'Delete Thread…', 'Stop the agent', 'Mode: Plan']);
  });

  it('never closes the thread for a word that is not in the name of what closes it', () => {
    openThread();
    for (const query of ['next thread', 'stop', 'finish', 'end']) {
      const top = searchCommands(allCommands(), query, ['thread:done', 'thread:close']).at(0);
      expect(!!top && mayLead(top, query) && ['thread:done', 'thread:close'].includes(top.id), query).toBe(false);
    }
  });

  it("marks an ACP agent's own settings the same, as Grove can't tell what they do, but for its effort", () => {
    const own: ControlDescriptor = {
      id: 'acp:mode', label: 'Agent mode', default: 'default', options: [{ value: 'default', label: 'Default' }, { value: 'autoEdit', label: 'Auto Edit' }],
    };
    const access: ControlDescriptor = {
      id: 'acp:access', label: 'Access', default: 'ask', options: [{ value: 'ask', label: 'Ask' }, { value: 'full', label: 'Full' }],
    };
    messageStore.controlsBySession = { [ID]: { descriptors: [own, access, { ...EFFORT, id: 'acp:effort', role: 'effort' }], values: {} } };
    openThread();
    expect(allCommands().filter((c) => c.group === 'Agent' && c.careful).map((c) => c.label)).toEqual(['Agent mode: Auto Edit', 'Access: Full']);
  });

  it('finds the Branch tab first by "pr"', () => {
    openThread();
    nextStep('create-pr');
    expect(searchCommands(allCommands(), 'pr')[0].id).toBe('thread:panel:pr');
    expect(searchCommands(allCommands(), 'branch')[0].id).toBe('thread:panel:pr');
  });

  it('has an id of its own for each, with several projects, groups by one name, and options', () => {
    store.repos = ['/code/api', '/work/api', '/code/web'];
    openThread();
    settingsStore.current = { ...settingsStore.current, boardView: true, showConversationGoal: true };
    goalStore.goals = { [ID]: { text: null, source: null, hidden: false } };
    menu = [...menu, row('Add to Release', 'add'), row('Add to Release', 'add'), row('New Group…', 'add')];
    messageStore.setIsRunning(ID, true);
    messageStore.messagesBySession = { [ID]: [{ kind: 'text', id: 't', text: 'Done' }] } as never;
    messageStore.controlsBySession = { [ID]: { descriptors: [MODE, EFFORT], values: {} } };
    messageStore.setActiveTab(ID, 'terminal');
    threadItemsStore.bySession = { [ID]: { files: [{}] } } as never;
    nextStep('push');
    const all = ids();
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(expect.arrayContaining(['thread:add:Add to Release', 'thread:add:Add to Release#2', 'app:new-thread:/work/api', 'go:memory:/code/web', 'thread:goal:write']));
    // They don't follow how many projects there are.
    store.repos = ['/code/api'];
    expect(ids()).toContain('go:memory:/code/api');
  });
});

describe('This thread', () => {
  beforeEach(() => openThread());

  it("runs the sidebar's own actions, and Done", () => {
    command('thread:rename').run();
    expect(action).toHaveBeenCalledWith('Rename');
    command('thread:done').run();
    expect(finish).toHaveBeenCalledWith(ID);
  });

  it('opens a panel, marks it as open, and goes back to the thread', () => {
    expect(ids()).not.toContain('thread:back');
    command('thread:panel:changes').run();
    expect(messageStore.getActiveTab(ID)).toBe('changes');
    expect(allCommands().filter((c) => c.current && c.id.startsWith('thread:panel')).map((c) => c.id)).toEqual(['thread:panel:changes']);
    command('thread:back').run();
    expect(messageStore.getActiveTab(ID)).toBe('activity');
    expect(store.messageBoxFocus).toBe(ID);
  });

  it('changes the view', () => {
    command('thread:view:focus').run();
    expect(messageStore.getViewMode(ID)).toBe('focus');
    expect(command('thread:view:focus').current).toBe(true);
  });

  it('asks for a goal, over the chat', () => {
    settingsStore.current = { ...settingsStore.current, showConversationGoal: true };
    goalStore.goals = { [ID]: { text: null, source: null, hidden: false } };
    messageStore.setActiveTab(ID, 'terminal');
    expect(ids()).not.toContain('thread:goal:write'); // nothing said yet
    command('thread:goal:add').run();
    expect(goalStore.editRequest).toBe(ID);
    expect(messageStore.getActiveTab(ID)).toBe('activity');
    // On show it has its own buttons.
    goalStore.goals = { [ID]: { text: 'Ship it', source: 'user', hidden: false } };
    expect(ids().filter((id) => id.startsWith('thread:goal'))).toEqual([]);
  });
});

describe('Agent', () => {
  it('stops the turn only while one runs', () => {
    openThread();
    expect(ids()).not.toContain('agent:stop');
    messageStore.setIsRunning(ID, true);
    command('agent:stop').run();
    expect(mockGroveBench.stopSession).toHaveBeenCalledWith(ID);
    expect(ids()).not.toContain('agent:stop');
  });

  it("sets a thread's mode, effort and model as the message box does", async () => {
    openThread();
    messageStore.controlsBySession = { [ID]: { descriptors: [MODE, EFFORT], values: {} } };
    messageStore.setModelOverride(ID, 'opus');
    mockGroveBench.getModels.mockResolvedValueOnce([{ id: 'opus', label: 'Opus' }, { id: 'haiku', label: 'Haiku' }]);
    await agentModelsStore.load('claude-code');
    expect(labels('Agent')).toEqual(['Mode: Ask', 'Mode: Plan', 'Effort: High', 'Effort: Max', 'Model: Opus', 'Model: Haiku']);
    const inUse = () => allCommands().filter((c) => c.group === 'Agent' && c.current).map((c) => c.label);
    expect(inUse()).toEqual(['Mode: Ask', 'Effort: High', 'Model: Opus']);

    command('agent:control:permissionMode:default').run();
    expect(mockGroveBench.setMode).not.toHaveBeenCalled();
    command('agent:control:permissionMode:plan').run();
    command('agent:control:effort:max').run();
    command('agent:model:haiku').run();
    expect(mockGroveBench.setMode).toHaveBeenCalledExactlyOnceWith(ID, 'plan');
    expect(mockGroveBench.setControl).toHaveBeenCalledExactlyOnceWith(ID, 'effort', 'max');
    expect(mockGroveBench.setModel).toHaveBeenCalledExactlyOnceWith(ID, 'haiku');
    expect(inUse()).toEqual(['Mode: Plan', 'Effort: Max', 'Model: Haiku']);
    expect(labels('Agent')[0]).toBe('Mode: Plan');

    mockGroveBench.setModel.mockRejectedValueOnce(new Error('no'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    command('agent:model:opus').run();
    await settle();
    expect(messageStore.getModel(ID)).toBe('haiku');
    delete messageStore.modeBySession[ID];
  });

  it("sets the new thread's own while that shows", async () => {
    agentsStore.list = [{ id: 'claude-code', displayName: 'Claude Agent', capabilities: {}, isDefault: true }] as never;
    agentsStore.loaded = true;
    mockGroveBench.getModels.mockResolvedValueOnce([{ id: 'opus', label: 'Opus' }, { id: 'haiku', label: 'Haiku' }]);
    mockGroveBench.getAdapterControls.mockResolvedValueOnce([MODE]).mockResolvedValueOnce([MODE]);
    draftStore.open('/code/api');
    await settle();
    expect(labels('Agent')).toEqual(['Mode: Ask', 'Mode: Plan', 'Model: Opus', 'Model: Haiku']);
    expect(labels('This thread')).toEqual([]);
    expect(labels('Git')).toEqual([]);
    command('agent:control:permissionMode:plan').run();
    command('agent:model:haiku').run();
    expect(draftStore.draft).toMatchObject({ model: 'haiku', controls: { permissionMode: 'plan' } });
    expect(mockGroveBench.setMode).not.toHaveBeenCalled();
    expect(mockGroveBench.setModel).not.toHaveBeenCalled();

    // The board goes over it.
    boardStore.show();
    expect(labels('Agent')).toEqual([]);
  });
});

describe('Git', () => {
  beforeEach(() => openThread());

  it("opens the Branch tab for the branch's next step, on its project", () => {
    nextStep('merge');
    expect(command('git:next-step').label).toBe('Merge…');
    linkedStore.show(ID, null);
    command('git:next-step').run();
    expect(messageStore.getActiveTab(ID)).toBe('pr');
    // The tab says it now.
    expect(ids()).not.toContain('git:next-step');
  });

  it('changes nothing by itself, whatever is run', async () => {
    for (const what of ['push', 'retry-push', 'create-pr', 'merge', 'update-branch', 'mark-ready']) {
      messageStore.setActiveTab(ID, 'activity');
      vi.restoreAllMocks();
      nextStep(what);
      for (const c of allCommands().filter((x) => x.group === 'Git' || x.id.startsWith('thread:panel'))) c.run();
    }
    await settle();
    for (const method of MUTATING) expect(mockGroveBench[method], method).not.toHaveBeenCalled();
  });

  it('offers to publish a project with no remote, in the dialog', async () => {
    store.prerequisites = { gh: { available: true } } as typeof store.prerequisites;
    expect(ids()).not.toContain('git:publish');
    mockGroveBench.getGitSyncStatus.mockResolvedValueOnce({ upstream: null, ahead: 0, behind: 0, unpublished: 'no-remote' });
    await prStore.readPosition(ID);
    command('git:publish').run();
    expect(prStore.publishingFor).toBe(ID);
    expect(mockGroveBench.publishProject).not.toHaveBeenCalled();
    prStore.clear(ID);
    expect(prStore.publishingFor).toBeNull();
    store.prerequisites = null;
  });

  it('is asked of a panel once, and not of one you have left since', () => {
    command('git:ops').run();
    expect(messageStore.getActiveTab(ID)).toBe('changes');
    expect(gitRequestStore.take(ID, 'switch-branch')).toBe(false);
    expect(gitRequestStore.take(ID, 'git-ops')).toBe(true);
    expect(gitRequestStore.take(ID, 'git-ops')).toBe(false);

    command('git:switch-branch').run();
    messageStore.setActiveTab(ID, 'activity');
    messageStore.setActiveTab(ID, 'pr');
    expect(gitRequestStore.take(ID, 'switch-branch')).toBe(false);

    command('git:ops').run();
    store.activeSessionId = null;
    expect(gitRequestStore.take(ID, 'git-ops')).toBe(false);
  });

  it('opens the dialog though Changes was never opened before, and the branch picker', async () => {
    // The picker flies in, and jsdom has no Web Animations.
    const realAnimate = Element.prototype.animate;
    Element.prototype.animate = function () {
      return { onfinish: null, cancel() {}, currentTime: 0 } as unknown as Animation;
    };
    try {
      gitStatusStore.statusBySession = { [ID]: { entries: [] } };
      render(WorkspacePane, { sessionId: ID });
      await settle();
      command('git:ops').run();
      expect(await screen.findByRole('dialog', { name: /branch/i })).toBeTruthy();
      expect(messageStore.getActiveTab(ID)).toBe('changes');

      command('git:switch-branch').run();
      expect(await screen.findByRole('combobox', { name: 'Branch to switch to' })).toBeTruthy();
      for (const method of MUTATING) expect(mockGroveBench[method], method).not.toHaveBeenCalled();
    } finally {
      cleanup();
      Element.prototype.animate = realAnimate;
    }
  });
});

describe('Go to and App', () => {
  it('opens the pages, each with its keys', () => {
    openThread();
    command('go:settings:git').run();
    expect(settingsStore.requestedSection).toBe('git');
    expect(command('go:settings:general').keywords).toContain('Spell checking');
    command('go:usage').run();
    expect(usageReportStore.open).toBe(true);
    command('go:monitor').run();
    expect(agentMonitorStore.open).toBe(true);
    command('go:find').run();
    expect(store.finderOpen).toBe(true);
    expect(command('go:bookmarks').shortcut).toBe('Ctrl+B');
    command('go:home').run();
    expect(store.activeSessionId).toBeNull();
  });

  it('goes back and forward between threads, only when there is one to go to', () => {
    openThread();
    store.sessions = [...store.sessions, { id: 's2', branch: 'fix-settings', displayName: 'Fix settings and git push', repoPath: '/code/api', status: 'running' }] as never;
    try {
      const visits = () => allCommands().filter((c) => c.id === 'go:back' || c.id === 'go:forward').map((c) => [c.label, c.project, c.shortcut]);
      expect(visits()).toEqual([]);
      store.activeSessionId = 's2';
      expect(visits()).toEqual([['Back to', 'feat', 'Alt+Left']]);
      command('go:back').run();
      expect(store.activeSessionId).toBe(ID);
      expect(visits()).toEqual([['Forward to', 'Fix settings and git push', 'Alt+Right']]);
      // The finder stays first in its group.
      expect(ids().filter((id) => id.startsWith('go:')).slice(0, 2)).toEqual(['go:find', 'go:forward']);
      const top = (query: string) => searchCommands(allCommands(), query)[0].id;
      expect(top('forward')).toBe('go:forward');
      expect(top('next thread')).toBe('go:forward');

      store.activeSessionId = 's2';
      expect(top('back')).toBe('go:back');
      expect(top('previous thread')).toBe('go:back');
      expect(top('feat')).toBe('go:back');
      // With a panel open, back is out of that first, as it was before.
      messageStore.setActiveTab('s2', 'terminal');
      expect(searchCommands(allCommands(), 'back').slice(0, 2).map((c) => c.id)).toEqual(['thread:back', 'go:back']);
      messageStore.setActiveTab('s2', 'activity');

      // A thread named after a command doesn't come before it.
      store.activeSessionId = ID;
      expect(command('go:back').project).toBe('Fix settings and git push');
      for (const query of ['settings', 'push', 'git']) expect(top(query), query).not.toBe('go:back');
    } finally {
      store.removeSession('s2');
      store.removeSession(ID);
    }
  });

  it('starts a new thread where Ctrl+N does, or in another project', async () => {
    store.repos = ['/code/web', '/code/api'];
    openThread();
    const starts = () => allCommands().filter((c) => c.label === 'New thread').map((c) => [c.project, c.shortcut]);
    expect(starts()).toEqual([['api', 'Ctrl+N'], ['web', undefined]]);
    pickedProjectStore.pick('/code/web');
    expect(starts()).toEqual([['web', 'Ctrl+N'], ['api', undefined]]);
    command('app:new-thread').run();
    expect(draftStore.draft?.repoPath).toBe('/code/web');
    command('app:new-thread:/code/api').run();
    expect(draftStore.draft?.repoPath).toBe('/code/api');
    await settle();
  });

  it('goes back to a draft in a group without taking it out, as Ctrl+N does', async () => {
    draftStore.open('/code/api', { group: { newGroupName: 'Checkout' } });
    draftStore.aside = true;
    command('app:new-thread').run();
    expect(draftStore.visible).toBe(true);
    expect(draftStore.draft?.newGroupName).toBe('Checkout');
    await settle();
  });

  it('saves the theme and nothing else, and not before settings are read', async () => {
    settingsStore.draft = { ...settingsStore.current, branchNamingRule: 'half typ' };
    expect(command('app:theme:system').current).toBe(true);
    command('app:theme:dark').run();
    await settle();
    expect(mockGroveBench.saveSettings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ theme: 'dark', branchNamingRule: '' }));
    expect(settingsStore.draft).toMatchObject({ theme: 'dark', branchNamingRule: 'half typ' });

    mockGroveBench.saveSettings.mockRejectedValueOnce(new Error('disk full'));
    command('app:theme:light').run();
    await tick();
    await settle();
    expect(store.error).toBe("Couldn't save the theme: disk full");

    settingsStore.loaded = false;
    expect(labels('App')).toEqual(['New thread', 'Add a project…', 'Clone a repository…', 'New project…', 'Settings']);
  });
});
