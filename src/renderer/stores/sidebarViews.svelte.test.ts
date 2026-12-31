import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { starterViews } from '../../shared/sidebar-views.js';
import { sidebarViewsStore as views, sessionSortFor, threadFacts, viewContext, viewStatus } from './sidebarViews.svelte.js';
import { messageStore } from './messages.svelte.js';
import { store } from './sessions.svelte.js';
import { prStore } from './pr.svelte.js';
import { todoStore } from './todo.svelte.js';
import { groupStore } from './groups.svelte.js';

beforeEach(async () => {
  views.resetForTests();
  mockGroveBench.getSidebarViews.mockResolvedValue({ views: starterViews(), activeId: 'open' });
  mockGroveBench.getSidebarViewFolds.mockResolvedValue({});
  await views.load();
  mockGroveBench.setSidebarViews.mockClear();
  mockGroveBench.setSidebarViewFolds.mockClear();
});

afterEach(() => {
  store.sessions = [];
  store.repos = [];
  store.deferredResume = {};
  prStore.prsBySession = {};
  todoStore.ids = [];
  groupStore.groups = [];
});

const lastSaved = () => mockGroveBench.setSidebarViews.mock.calls.at(-1)?.[0];

describe('loading', () => {
  it('takes the saved views and the one in use', async () => {
    const mine = { ...starterViews()[0], id: 'mine', name: 'Mine' };
    mockGroveBench.getSidebarViews.mockResolvedValue({ views: [mine], activeId: 'mine' });
    mockGroveBench.getSidebarViewFolds.mockResolvedValue({ mine: { idle: true } });
    views.resetForTests();
    await views.load();
    expect(views.active.name).toBe('Mine');
    expect(views.isFolded('idle')).toBe(true);
    expect(views.ready).toBe(true);
  });

  it('takes no change before the saved views are read, so none is lost under them', async () => {
    const mine = { ...starterViews()[0], id: 'mine', name: 'Mine' };
    mockGroveBench.getSidebarViews.mockResolvedValue({ views: [starterViews()[0], mine], activeId: 'mine' });
    views.resetForTests();
    views.select('projects');
    views.edit((v) => { v.groupBy = 'agent'; });
    views.toggleFold('idle');
    expect(views.activeId).toBe('open');
    expect(views.isChanged('open')).toBe(false);
    await views.load();
    expect(views.active.name).toBe('Mine');
    expect(views.drafts).toEqual({});
    expect(mockGroveBench.setSidebarViews).not.toHaveBeenCalled();
    expect(mockGroveBench.setSidebarViewFolds).not.toHaveBeenCalled();
  });

  it('keeps the starter views when loading fails, and then saves nothing over the saved ones', async () => {
    views.resetForTests();
    mockGroveBench.getSidebarViews.mockRejectedValue(new Error('locked'));
    await views.load(0);
    expect(views.views.map((v) => v.id)[0]).toBe('open');
    expect(views.ready).toBe(true);
    expect(views.readFailed).toBe(true);
    // Still usable this run, just not saved.
    views.select('projects');
    views.create('Mine');
    expect(views.active.name).toBe('Mine');
    expect(mockGroveBench.setSidebarViews).not.toHaveBeenCalled();
    views.toggleFold('idle');
    expect(mockGroveBench.setSidebarViewFolds).toHaveBeenCalled();
  });

  it('asks again while the saved views can\'t be read, and saves changes once they are', async () => {
    const mine = { ...starterViews()[0], id: 'mine', name: 'Mine' };
    mockGroveBench.getSidebarViews.mockReset().mockResolvedValueOnce(null).mockResolvedValue({ views: [mine], activeId: 'mine' });
    mockGroveBench.getSidebarViewFolds.mockReset().mockResolvedValueOnce(null).mockResolvedValue({ mine: { working: true } });
    views.resetForTests();
    await views.load(0);
    expect(views.active.name).toBe('Mine');
    expect(views.readFailed).toBe(false);
    views.toggleFold('idle');
    expect(mockGroveBench.setSidebarViewFolds).toHaveBeenLastCalledWith({ mine: { working: true, idle: true } });
  });

  it('saves neither views nor folds over ones that stayed unreadable', async () => {
    mockGroveBench.getSidebarViews.mockResolvedValue(null);
    mockGroveBench.getSidebarViewFolds.mockResolvedValue(null);
    views.resetForTests();
    await views.load(0);
    expect(views.ready).toBe(true);
    views.create('Mine');
    views.toggleFold('idle');
    expect(views.isFolded('idle')).toBe(true);
    expect(mockGroveBench.setSidebarViews).not.toHaveBeenCalled();
    expect(mockGroveBench.setSidebarViewFolds).not.toHaveBeenCalled();
  });

  it('keeps the saved views when only the folded headings fail to load', async () => {
    const mine = { ...starterViews()[0], id: 'mine', name: 'Mine' };
    mockGroveBench.getSidebarViews.mockResolvedValue({ views: [mine], activeId: 'mine' });
    mockGroveBench.getSidebarViewFolds.mockRejectedValue(new Error('locked'));
    views.resetForTests();
    await views.load(0);
    expect(views.active.name).toBe('Mine');
    views.toggleFold('idle');
    expect(views.isFolded('idle')).toBe(true);
    expect(mockGroveBench.setSidebarViewFolds).not.toHaveBeenCalled();
    views.select('mine');
    views.create('Another');
    expect(mockGroveBench.setSidebarViews).toHaveBeenCalled();
  });
});

describe('changes', () => {
  it('keeps a change as a draft until saved', () => {
    views.edit((v) => { v.groupBy = 'agent'; });
    expect(views.active.groupBy).toBe('agent');
    expect(views.isChanged('open')).toBe(true);
    expect(views.views[0].groupBy).toBe('status');
    expect(mockGroveBench.setSidebarViews).not.toHaveBeenCalled();

    views.save();
    expect(views.isChanged('open')).toBe(false);
    expect(views.views[0].groupBy).toBe('agent');
    expect(lastSaved()?.activeId).toBe('open');
    expect(lastSaved()?.views[0]).toMatchObject({ id: 'open', groupBy: 'agent' });
  });

  it('drops the draft when a change puts the view back as saved', () => {
    views.edit((v) => { v.dir = 'asc'; });
    views.edit((v) => { v.dir = 'desc'; });
    expect(views.isChanged('open')).toBe(false);
  });

  it('clears the second level with the first, or when they are the same field', () => {
    views.edit((v) => { v.groupBy = 'project'; v.thenBy = 'status'; });
    views.edit((v) => { v.groupBy = null; });
    expect(views.active.thenBy).toBeNull();
    views.edit((v) => { v.groupBy = 'status'; v.thenBy = 'status'; });
    expect(views.active.thenBy).toBeNull();
  });

  it('reverts to the saved view', () => {
    views.edit((v) => { v.filters = []; });
    views.revert();
    expect(views.active.filters).toEqual([{ field: 'status', op: 'not', values: ['closed'] }]);
    expect(views.isChanged('open')).toBe(false);
  });

  it('keeps each view\'s draft when switching between them', () => {
    views.edit((v) => { v.order = 'name'; });
    views.select('projects');
    expect(views.active.id).toBe('projects');
    views.select('open');
    expect(views.active.order).toBe('name');
  });

  it('saves the changes as a new view, putting the old one back', () => {
    views.edit((v) => { v.groupBy = 'agent'; });
    views.saveAsNew('By agent');
    expect(views.active).toMatchObject({ name: 'By agent', groupBy: 'agent' });
    expect(views.active.id).not.toBe('open');
    expect(views.current('open')?.groupBy).toBe('status');
    expect(views.isChanged('open')).toBe(false);
    expect(lastSaved()?.views).toHaveLength(6);
  });
});

describe('managing views', () => {
  it('creates a view of the open threads and uses it', () => {
    views.create('  ');
    expect(views.active).toMatchObject({ name: 'New view', icon: 'star', filters: [{ field: 'status', op: 'not', values: ['closed'] }] });
    expect(lastSaved()?.activeId).toBe(views.active.id);
  });

  it('renames a view and its draft, ignoring a blank name', () => {
    views.edit((v) => { v.order = 'name'; });
    views.rename('open', 'Working set');
    views.rename('open', '   ');
    expect(views.active.name).toBe('Working set');
    views.save();
    expect(views.views[0].name).toBe('Working set');
  });

  it('deletes a view, moving to its neighbour, and keeps the last one', () => {
    views.select('groups');
    views.remove('groups');
    expect(views.views.map((v) => v.id)).toEqual(['open', 'projects', 'needs-me', 'pull-requests']);
    expect(views.activeId).toBe('needs-me');
    for (const id of ['open', 'projects', 'needs-me']) views.remove(id);
    views.remove('pull-requests');
    expect(views.views.map((v) => v.id)).toEqual(['pull-requests']);
  });

  it('puts the starter views back first, keeping your own', () => {
    views.create('Mine');
    views.remove('open');
    views.edit((v) => { v.order = 'name'; });
    views.select('projects');
    views.edit((v) => { v.groupBy = null; });
    views.resetStarters();
    expect(views.views.map((v) => v.name)).toEqual(['Open', 'Projects', 'Groups', 'Needs me', 'Pull requests', 'Mine']);
    expect(views.active.groupBy).toBe('project');
  });
});

describe('folds', () => {
  it('folds per view, without counting as a change', () => {
    views.toggleFold('C:/a');
    expect(views.isFolded('C:/a')).toBe(true);
    expect(views.isChanged('open')).toBe(false);
    views.select('projects');
    expect(views.isFolded('C:/a')).toBe(false);
    expect(mockGroveBench.setSidebarViewFolds).toHaveBeenLastCalledWith({ open: { 'C:/a': true } });
  });
});

describe('thread facts', () => {
  const base = { id: 's1', branch: 'feat', repoPath: '/a', status: 'running', agentType: 'gemini', createdAt: 5, lastActiveAt: 9 };

  it('reads status as the chips do, plus Error and Closed', () => {
    expect(viewStatus({ id: 'x', status: 'error' })).toBe('error');
    expect(viewStatus({ id: 'x', status: 'stopped' })).toBe('closed');
    // Its agent is up, but its last turn failed.
    messageStore.messagesBySession = { x: [{ kind: 'result', id: 'r', subtype: 'error_during_execution', isError: true }] } as never;
    expect(viewStatus({ id: 'x', status: 'running' })).toBe('error');
    messageStore.messagesBySession = {};
    store.deferredResume = { x: true };
    expect(viewStatus({ id: 'x', status: 'stopped' })).not.toBe('closed');
  });

  it('reads the PR, To do, group and kind', () => {
    store.sessions = [base, { ...base, id: 's2', noGit: true, branch: 'x' }, { ...base, id: 's3', direct: true }] as never;
    prStore.prsBySession = { s1: [{ number: 1, url: 'u', state: 'OPEN', isDraft: true, reviewDecision: 'CHANGES_REQUESTED' }] };
    todoStore.ids = ['s1'];
    groupStore.groups = [{ id: 'g', name: 'G', sessionIds: ['s1'] }] as never;
    const [a, b, c] = store.sessions.map(threadFacts);
    expect(a).toMatchObject({ pr: { state: 'draft', review: 'changes' }, todo: true, groupId: 'g', kind: 'worktree', agent: 'gemini', lastActiveAt: 9, createdAt: 5 });
    expect(b).toMatchObject({ kind: 'folder', branch: '', pr: null, todo: false, groupId: null });
    expect(c.kind).toBe('direct');
  });

  it('reads merged and closed PRs whatever their draft flag', () => {
    store.sessions = [base] as never;
    prStore.prsBySession = { s1: [{ number: 1, url: 'u', state: 'MERGED', isDraft: true, reviewDecision: 'APPROVED' }] };
    expect(threadFacts(store.sessions[0]).pr).toEqual({ state: 'merged', review: 'approved' });
  });

  it('lists projects in the sidebar\'s order with their names', () => {
    store.repos = ['C:/dev/b', 'C:/dev/a'];
    expect(viewContext(1).projects.map((p) => p.value)).toEqual(['C:/dev/b', 'C:/dev/a']);
  });
});

describe('the rail order a view stands for', () => {
  it('is the view\'s own where the rail has it, and none otherwise', () => {
    expect(sessionSortFor({ order: 'name', dir: 'desc' })).toEqual({ key: 'name', dir: 'desc' });
    expect(sessionSortFor({ order: 'lastActive', dir: 'asc' })).toEqual({ key: 'age', dir: 'asc' });
    expect(sessionSortFor({ order: 'created', dir: 'desc' })).toBeNull();
    expect(sessionSortFor({ order: 'status', dir: 'desc' })).toBeNull();
    expect(sessionSortFor({ order: 'project', dir: 'asc' })).toBeNull();
  });
});
