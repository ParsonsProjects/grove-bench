import { describe, it, expect } from 'vitest';
import { NO_GROUP, starterViews, type SidebarView } from '../../shared/sidebar-views.js';
import {
  choiceLabel, countView, dateBucket, DATE_CHOICES, FIELD_LABELS, fieldChoices, fieldValues, layoutView,
  matchesView, NO_BRANCH, orderThreads, STATUS_CHOICES, type ThreadFacts, type ViewContext, type ViewGroup,
} from './thread-views.js';

// 18 Dec 2026, 15:00 local time.
const NOW = new Date(2026, 11, 18, 15, 0).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).getTime();

const ctx: ViewContext = {
  now: NOW,
  projects: [{ value: 'C:/gb', label: 'grove-bench' }, { value: 'C:/api', label: 'api-service' }, { value: 'C:/web', label: 'web-app' }],
  groups: [{ value: 'g1', label: 'OAuth refresh' }],
  agents: [{ value: 'claude-code', label: 'Claude Code' }, { value: 'gemini', label: 'Gemini CLI' }],
};

let n = 0;
function thread(o: Partial<ThreadFacts> = {}): ThreadFacts {
  n++;
  return {
    id: `t${n}`, name: `Thread ${n}`, branch: `claude/b${n}`, repoPath: 'C:/gb', linkedRepos: [],
    status: 'idle', groupId: null, lastActiveAt: NOW - n * MIN, createdAt: NOW - n * HOUR,
    agent: 'claude-code', pr: null, todo: false, pinned: false, kind: 'worktree', ...o,
  };
}

function view(o: Partial<SidebarView> = {}): SidebarView {
  return { ...starterViews()[0], filters: [], ...o };
}

const names = (ts: ThreadFacts[]) => ts.map((t) => t.name);
const headings = (gs: ViewGroup[]) => gs.map((g) => `${g.label} ${g.threads.length}`);
function grouped(v: SidebarView, ts: ThreadFacts[]): ViewGroup[] {
  const l = layoutView(v, ts, ctx);
  if (l.kind !== 'grouped') throw new Error('expected headings');
  return l.groups;
}

describe('dateBucket', () => {
  it('goes by the local calendar, not 24-hour steps', () => {
    expect(dateBucket(at(2026, 11, 18, 0), NOW)).toBe('today');
    expect(dateBucket(at(2026, 11, 17, 23), NOW)).toBe('yesterday');
    expect(dateBucket(at(2026, 11, 17, 0), NOW)).toBe('yesterday');
    expect(dateBucket(at(2026, 11, 16, 23), NOW)).toBe('week');
    expect(dateBucket(at(2026, 11, 12, 0), NOW)).toBe('week');
    expect(dateBucket(at(2026, 11, 11, 23), NOW)).toBe('month');
    expect(dateBucket(at(2026, 10, 19, 0), NOW)).toBe('month');
    expect(dateBucket(at(2026, 10, 18, 23), NOW)).toBe('older');
  });

  it('has a heading for each bucket it returns', () => {
    expect(DATE_CHOICES.map((c) => c.value)).toEqual(['today', 'yesterday', 'week', 'month', 'older']);
  });
});

describe('fieldValues', () => {
  const t = thread({
    status: 'needs-you', repoPath: 'C:/api', linkedRepos: ['C:/web', 'C:/api'], groupId: 'g1',
    branch: '', agent: 'gemini', pr: { state: 'open', review: 'changes' }, todo: true, kind: 'direct',
    lastActiveAt: at(2026, 11, 18), createdAt: at(2026, 11, 1),
  });

  it.each([
    ['status', ['needs-you']],
    ['project', ['C:/api']],
    ['group', ['g1']],
    ['branch', [NO_BRANCH]],
    ['lastActive', ['today']],
    ['created', ['month']],
    ['agent', ['gemini']],
    ['pr', ['open']],
    ['review', ['changes']],
    ['todo', ['yes']],
    ['kind', ['direct']],
    ['worksIn', ['C:/api', 'C:/web']],
  ] as const)('%s', (field, expected) => {
    expect(fieldValues(field, t, ctx)).toEqual(expected);
  });

  it('reads no group, no PR and no flag as values of their own', () => {
    const plain = thread();
    expect(fieldValues('group', plain, ctx)).toEqual([NO_GROUP]);
    expect(fieldValues('pr', plain, ctx)).toEqual(['none']);
    expect(fieldValues('review', plain, ctx)).toEqual(['none']);
    expect(fieldValues('todo', plain, ctx)).toEqual(['no']);
  });

  it('has a label for every field', () => {
    expect(Object.keys(FIELD_LABELS)).toHaveLength(12);
  });
});

describe('fieldChoices and choiceLabel', () => {
  it('lists the fixed values, then ones only the threads have', () => {
    const ts = [thread({ agent: 'removed-agent' }), thread({ agent: 'gemini' })];
    expect(fieldChoices('agent', ts, ctx)).toEqual([
      { value: 'claude-code', label: 'Claude Code' },
      { value: 'gemini', label: 'Gemini CLI' },
      { value: 'removed-agent', label: 'removed-agent' },
    ]);
  });

  it('lists branches in the order threads reach them', () => {
    const ts = [thread({ branch: 'b' }), thread({ branch: 'a' }), thread({ branch: 'b' })];
    expect(fieldChoices('branch', ts, ctx).map((c) => c.value)).toEqual(['b', 'a']);
  });

  it('adds No group after the groups', () => {
    expect(fieldChoices('group', [], ctx).map((c) => c.label)).toEqual(['OAuth refresh', 'No group']);
  });

  it('returns null for a value the field no longer has', () => {
    expect(choiceLabel('project', 'C:/api', [], ctx)).toBe('api-service');
    expect(choiceLabel('project', 'C:/gone', [], ctx)).toBeNull();
    expect(choiceLabel('group', 'ended-group', [], ctx)).toBeNull();
  });
});

describe('matchesView', () => {
  const needs = thread({ status: 'needs-you', agent: 'gemini' });
  const idle = thread({ status: 'idle' });

  it('lists everything with no rules', () => {
    expect(matchesView(view(), needs, ctx)).toBe(true);
  });

  it('is: any of the values; is not: none of them', () => {
    const is = view({ filters: [{ field: 'status', op: 'is', values: ['needs-you', 'unread'] }] });
    const not = view({ filters: [{ field: 'status', op: 'not', values: ['needs-you', 'unread'] }] });
    expect([matchesView(is, needs, ctx), matchesView(is, idle, ctx)]).toEqual([true, false]);
    expect([matchesView(not, needs, ctx), matchesView(not, idle, ctx)]).toEqual([false, true]);
  });

  it('ignores a rule with no values yet', () => {
    const half = view({ filters: [{ field: 'status', op: 'is', values: [] }] });
    expect(matchesView(half, idle, ctx)).toBe(true);
  });

  it('all needs every rule, any needs one', () => {
    const filters = [
      { field: 'status', op: 'is', values: ['needs-you'] },
      { field: 'agent', op: 'is', values: ['claude-code'] },
    ] as const satisfies SidebarView['filters'];
    const all = view({ filters: [...filters], match: 'all' });
    const any = view({ filters: [...filters], match: 'any' });
    expect([matchesView(all, needs, ctx), matchesView(all, idle, ctx)]).toEqual([false, false]);
    expect([matchesView(any, needs, ctx), matchesView(any, idle, ctx)]).toEqual([true, true]);
  });

  it('matches Works in on the project or any linked one', () => {
    const linked = thread({ repoPath: 'C:/gb', linkedRepos: ['C:/api'] });
    const v = view({ filters: [{ field: 'worksIn', op: 'is', values: ['C:/api'] }] });
    const not = view({ filters: [{ field: 'worksIn', op: 'not', values: ['C:/api'] }] });
    expect(matchesView(v, linked, ctx)).toBe(true);
    expect(matchesView(not, linked, ctx)).toBe(false);
  });

  it('a removed value matches nothing, and hides nothing', () => {
    const is = view({ filters: [{ field: 'project', op: 'is', values: ['C:/gone'] }] });
    const not = view({ filters: [{ field: 'project', op: 'not', values: ['C:/gone'] }] });
    expect(matchesView(is, idle, ctx)).toBe(false);
    expect(matchesView(not, idle, ctx)).toBe(true);
  });
});

describe('orderThreads', () => {
  const a = thread({ name: 'beta', lastActiveAt: 3, createdAt: 30, status: 'idle', repoPath: 'C:/web' });
  const b = thread({ name: 'Alpha', lastActiveAt: 2, createdAt: 10, status: 'needs-you', repoPath: 'C:/gb' });
  const c = thread({ name: 'gamma', lastActiveAt: 1, createdAt: 20, status: 'working', repoPath: 'C:/api' });
  const ts = [a, b, c];

  it.each([
    ['lastActive', 'desc', ['beta', 'Alpha', 'gamma']],
    ['lastActive', 'asc', ['gamma', 'Alpha', 'beta']],
    ['created', 'desc', ['beta', 'gamma', 'Alpha']],
    ['name', 'asc', ['Alpha', 'beta', 'gamma']],
    ['status', 'asc', ['Alpha', 'gamma', 'beta']],
    ['project', 'asc', ['Alpha', 'gamma', 'beta']],
  ] as const)('%s %s', (order, dir, expected) => {
    expect(names(orderThreads({ order, dir }, ts, ctx))).toEqual(expected);
  });

  it('breaks ties by last active, then id, and leaves the input alone', () => {
    const x = thread({ name: 'same', status: 'idle', lastActiveAt: 5 });
    const y = thread({ name: 'same', status: 'idle', lastActiveAt: 9 });
    const input = [x, y];
    expect(orderThreads({ order: 'status', dir: 'asc' }, input, ctx)).toEqual([y, x]);
    expect(input).toEqual([x, y]);
  });
});

describe('layoutView', () => {
  it('is flat without a group by, in the view order', () => {
    const ts = [thread({ lastActiveAt: 1 }), thread({ lastActiveAt: 2 })];
    const l = layoutView(view({ groupBy: null }), ts, ctx);
    expect(l.kind).toBe('flat');
    expect(l.kind === 'flat' && l.threads.map((t) => t.lastActiveAt)).toEqual([2, 1]);
    expect(l.total).toBe(2);
  });

  it('lists the thread it is told to keep, whatever the filters say', () => {
    const open = thread({ id: 'open', status: 'idle' });
    const ts = [thread({ status: 'needs-you' }), open, thread({ status: 'idle' })];
    const v = view({ groupBy: 'status', filters: [{ field: 'status', op: 'is', values: ['needs-you'] }] });
    expect(headings(grouped(v, ts))).toEqual(['Needs you 1']);
    const kept = layoutView(v, ts, ctx, 'open');
    expect(kept.kind === 'grouped' && kept.groups.map((g) => [g.label, g.threads.map((t) => t.id)])).toEqual([['Needs you', [ts[0].id]], ['Idle', ['open']]]);
  });

  it('puts pinned threads first, under a heading of their own and no other', () => {
    const a = thread({ id: 'a', repoPath: 'C:/api', lastActiveAt: 1, pinned: true });
    const b = thread({ id: 'b', repoPath: 'C:/api', lastActiveAt: 2 });
    const flat = layoutView(view({ groupBy: null }), [b, a], ctx);
    expect(flat.kind === 'flat' && flat.threads.map((t) => t.id)).toEqual(['a', 'b']);

    const v = view({ groupBy: 'project' });
    expect(headings(grouped(v, [b, a]))).toEqual(['Pinned 1', 'api-service 1']);
    expect(layoutView(v, [b, a], ctx).total).toBe(2);
    // Every one pinned: no empty heading after it.
    expect(headings(grouped(v, [a]))).toEqual(['Pinned 1']);
  });

  it('leaves out a pinned thread that the filters do', () => {
    const v = view({ groupBy: 'status', filters: [{ field: 'status', op: 'is', values: ['idle'] }] });
    expect(headings(grouped(v, [thread({ status: 'closed', pinned: true }), thread({ status: 'idle' })]))).toEqual(['Idle 1']);
  });

  it('puts status headings in urgency order and skips empty ones', () => {
    const ts = [thread({ status: 'idle' }), thread({ status: 'needs-you' }), thread({ status: 'idle' })];
    expect(headings(grouped(view({ groupBy: 'status' }), ts))).toEqual(['Needs you 1', 'Idle 2']);
  });

  it('lists empty headings with showEmptyGroups', () => {
    const ts = [thread({ repoPath: 'C:/api' })];
    expect(headings(grouped(view({ groupBy: 'project', showEmptyGroups: true }), ts)))
      .toEqual(['grove-bench 0', 'api-service 1', 'web-app 0']);
    expect(STATUS_CHOICES).toHaveLength(6);
  });

  it('lists a Works in thread under each project, counting it once', () => {
    const t = thread({ repoPath: 'C:/gb', linkedRepos: ['C:/web'] });
    const v = view({ groupBy: 'worksIn' });
    expect(headings(grouped(v, [t]))).toEqual(['grove-bench 1', 'web-app 1']);
    expect(layoutView(v, [t], ctx).total).toBe(1);
    expect(countView(v, [t], ctx)).toBe(1);
  });

  it('adds a second level, with fold keys under the first', () => {
    const ts = [
      thread({ repoPath: 'C:/gb', status: 'idle' }),
      thread({ repoPath: 'C:/gb', status: 'needs-you' }),
      thread({ repoPath: 'C:/api', status: 'idle' }),
    ];
    const gs = grouped(view({ groupBy: 'project', thenBy: 'status' }), ts);
    expect(gs.map((g) => [g.key, headings(g.subgroups ?? [])])).toEqual([
      ['C:/gb', ['Needs you 1', 'Idle 1']],
      ['C:/api', ['Idle 1']],
    ]);
    expect(gs[0].subgroups?.[0].key).toBe('C:/gb\nneeds-you');
  });

  it('never lists empty second-level headings', () => {
    const ts = [thread({ status: 'idle' })];
    const gs = grouped(view({ groupBy: 'project', thenBy: 'status', showEmptyGroups: true }), ts);
    expect(gs.map((g) => (g.subgroups ?? []).length)).toEqual([1, 0, 0]);
  });

  it('ignores a second level on the same field', () => {
    const gs = grouped(view({ groupBy: 'status', thenBy: 'status' }), [thread()]);
    expect(gs[0].subgroups).toBeUndefined();
  });

  it('only heads a second-level branch that two threads share', () => {
    const ts = [
      thread({ branch: 'shared' }), thread({ branch: 'shared' }), thread({ branch: 'solo' }),
    ];
    const subs = grouped(view({ groupBy: 'project', thenBy: 'branch' }), ts)[0].subgroups ?? [];
    expect(subs.map((s) => [s.value, s.showHeading])).toEqual([['shared', true], ['solo', false]]);
  });

  it('keeps branch headings at the first level', () => {
    const gs = grouped(view({ groupBy: 'branch' }), [thread({ branch: 'solo' })]);
    expect(gs[0].showHeading).toBe(true);
  });
});

describe('starter views', () => {
  const [open, projects, groups, needsMe, prs] = starterViews();
  const live = thread({ status: 'working', groupId: 'g1', repoPath: 'C:/api' });
  const closed = thread({ status: 'closed', pr: { state: 'merged', review: 'approved' } });
  const waiting = thread({ status: 'needs-you', pr: { state: 'draft', review: 'none' } });
  const ts = [live, closed, waiting];

  it('Open lists every thread but closed ones, what needs you first', () => {
    const groups = grouped(open, ts);
    expect(groups.flatMap((g) => g.threads).map((t) => t.id).sort()).toEqual([live.id, waiting.id].sort());
    expect(groups[0].label).toBe('Needs you');
  });

  it('Projects lists every project, with closed threads', () => {
    expect(headings(grouped(projects, ts))).toEqual(['grove-bench 2', 'api-service 1', 'web-app 0']);
  });

  it('Groups lists only grouped threads, by group', () => {
    expect(headings(grouped(groups, ts))).toEqual(['OAuth refresh 1']);
  });

  it('Needs me lists threads waiting on you or unread', () => {
    expect(headings(grouped(needsMe, ts))).toEqual(['Needs you 1']);
  });

  it('Pull requests lists open and draft PRs by review', () => {
    expect(headings(grouped(prs, ts))).toEqual(['No review 1']);
  });

  it('returns new objects each call', () => {
    const [a] = starterViews();
    a.filters[0].values.push('idle');
    a.rows.agent = true;
    expect(starterViews()[0].filters[0].values).toEqual(['closed']);
    expect(starterViews()[0].rows.agent).toBe(false);
  });
});
