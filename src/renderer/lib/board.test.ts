import { describe, it, expect } from 'vitest';
import {
  boardStage, boardLanes, boardFollowUps, followUpMatchesView, matchesBoardQuery, prSummary, prNeedsYou, sortBoardThreads,
  viewShowsFollowUps, BOARD_STAGES, type LaneSource,
} from './board.js';
import type { ThreadFacts } from './thread-views.js';
import type { BoardView } from '../../shared/board-views.js';
import type { FollowUp } from '../../shared/follow-ups.js';
import { AGENT_SPRITES, type AgentSpriteState } from './agent-sprite.js';

describe('boardStage', () => {
  it('puts a thread that is working, or starting up, in Working whatever its PR', () => {
    for (const state of ['working', 'starting', 'installing'] as const) {
      expect(boardStage(state, null)).toBe('working');
      expect(boardStage(state, { state: 'MERGED' })).toBe('working');
    }
  });

  it('puts one waiting on you, or stopped by an error, in Needs you', () => {
    expect(boardStage('permission', null)).toBe('needs-you');
    expect(boardStage('asking', null)).toBe('needs-you');
    expect(boardStage('error', { state: 'MERGED' })).toBe('needs-you');
  });

  it('puts a quiet thread in Review until its PR is merged or closed', () => {
    for (const state of ['unread', 'ready', 'sleeping', 'stopped'] as const) {
      expect(boardStage(state, null)).toBe('review');
      expect(boardStage(state, { state: 'OPEN' })).toBe('review');
      expect(boardStage(state, { state: 'MERGED' })).toBe('done');
      expect(boardStage(state, { state: 'CLOSED' })).toBe('done');
      // More work on the branch since.
      expect(boardStage(state, { state: 'MERGED' }, true)).toBe('review');
    }
  });

  it('gives a thread being removed no card', () => {
    expect(boardStage('removing', null)).toBeNull();
  });

  it('places every status the sidebar can show', () => {
    const states = Object.keys(AGENT_SPRITES) as AgentSpriteState[];
    for (const state of states.filter((s) => s !== 'removing')) {
      expect(BOARD_STAGES).toContain(boardStage(state, null));
    }
  });
});

describe('boardLanes', () => {
  const now = new Date(2026, 5, 10, 12).getTime();
  const fact = (id: string, repoPath: string, more: Partial<ThreadFacts> = {}): ThreadFacts => ({
    id, name: id, branch: `b-${id}`, repoPath, linkedRepos: [], status: 'idle', groupId: null,
    lastActiveAt: now, createdAt: now, agent: 'claude', pr: null, todo: false, pinned: false, kind: 'worktree', ...more,
  });
  const facts = [
    fact('a', '/web', { groupId: 'g2' }),
    fact('b', '/api', { agent: 'gemini' }),
    fact('c', '/web', { linkedRepos: ['/api'] }),
    fact('d', '/api', { groupId: 'g2' }),
  ];
  const thread = (f: ThreadFacts) => ({ id: f.id, kind: 'thread' as const, repoPath: f.repoPath });
  const cards = facts.map(thread);
  const followUp = { id: 'follow-up:1', kind: 'follow-up' as const, repoPath: '/infra' };
  const src: LaneSource = {
    facts: new Map(facts.map((f) => [f.id, f])),
    ctx: {
      now,
      projects: [{ value: '/api', label: 'api' }, { value: '/web', label: 'web' }, { value: '/infra', label: 'infra' }],
      groups: [{ value: 'g1', label: 'Empty here' }, { value: 'g2', label: 'Billing' }],
      agents: [{ value: 'claude', label: 'Claude Code' }, { value: 'gemini', label: 'Gemini CLI' }],
    },
  };

  it('keeps every card in one unnamed lane with lanes off', () => {
    expect(boardLanes(cards, null, src)).toEqual([{ key: 'all', label: null, repoPaths: [], quiet: false, cards }]);
  });

  it('makes a lane per project in the sidebar order, leaving out projects with no card', () => {
    const lanes = boardLanes(cards, 'project', src);
    expect(lanes.map((l) => l.label)).toEqual(['api', 'web']);
    expect(lanes[0].cards.map((c) => c.id)).toEqual(['b', 'd']);
    expect(lanes[1].repoPaths).toEqual(['/web']);
  });

  it('puts a follow-up in its project\'s lane, and a project the sidebar does not list after the rest', () => {
    const lanes = boardLanes([...cards, followUp, { id: 'follow-up:2', kind: 'follow-up', repoPath: '/new' }], 'project', src);
    expect(lanes.map((l) => l.key)).toEqual(['/api', '/web', '/infra', '/new']);
    expect(lanes[3].label).toBe('/new');
  });

  it('makes a lane per group in the groups\' order, then No group, with follow-ups there', () => {
    const lanes = boardLanes([...cards, followUp], 'group', src);
    expect(lanes.map((l) => l.label)).toEqual(['Billing', 'No group']);
    expect(lanes[0].cards.map((c) => c.id)).toEqual(['a', 'd']);
    expect(lanes[0].repoPaths).toEqual(['/web', '/api']);
    expect(lanes[1].cards.map((c) => c.id)).toEqual(['b', 'c', 'follow-up:1']);
    expect(lanes[1]).toMatchObject({ quiet: true, repoPaths: [] });
  });

  it('goes by any other field, with follow-ups in their own lane at the end', () => {
    const lanes = boardLanes([followUp, ...cards], 'agent', src);
    expect(lanes.map((l) => [l.label, l.cards.map((c) => c.id)])).toEqual([
      ['Claude Code', ['a', 'c', 'd']],
      ['Gemini CLI', ['b']],
      ['Follow-ups', ['follow-up:1']],
    ]);
    expect(lanes[2].quiet).toBe(true);
  });

  it('puts a thread that works in two projects in both their lanes', () => {
    const lanes = boardLanes(cards, 'worksIn', src);
    expect(lanes.map((l) => [l.key, l.cards.map((c) => c.id)])).toEqual([['/api', ['b', 'c', 'd']], ['/web', ['a', 'c']]]);
  });
});

describe('Board views and follow-ups', () => {
  const view = (filters: BoardView['filters'], match: BoardView['match'] = 'all') => ({ filters, match });

  it('shows follow-ups with no filters, or only Project ones, or rules with no values yet', () => {
    expect(viewShowsFollowUps(view([]))).toBe(true);
    expect(viewShowsFollowUps(view([{ field: 'project', op: 'is', values: ['/api'] }, { field: 'agent', op: 'is', values: [] }]))).toBe(true);
    expect(viewShowsFollowUps(view([{ field: 'agent', op: 'is', values: ['gemini'] }]))).toBe(false);
  });

  it('applies Project rules to a follow-up\'s project, all or any', () => {
    const is = { field: 'project' as const, op: 'is' as const, values: ['/api', '/web'] };
    const not = { field: 'project' as const, op: 'not' as const, values: ['/web'] };
    expect(followUpMatchesView(view([is]), '/api')).toBe(true);
    expect(followUpMatchesView(view([is]), '/infra')).toBe(false);
    expect(followUpMatchesView(view([is, not]), '/web')).toBe(false);
    expect(followUpMatchesView(view([is, not], 'any'), '/web')).toBe(true);
    expect(followUpMatchesView(view([]), '/anything')).toBe(true);
  });
});

describe('prSummary', () => {
  const checks = (failed: number, pending: number, total = 3) => ({ total, passed: total - failed - pending, failed, pending });

  it('says how a pull request ended before anything else', () => {
    expect(prSummary({ state: 'MERGED', checks: checks(1, 0) })).toEqual({ label: 'Merged', tone: 'accent' });
    expect(prSummary({ state: 'CLOSED', isDraft: true })).toEqual({ label: 'Closed', tone: 'muted' });
  });

  it('then what stops an open one, then how it stands', () => {
    expect(prSummary({ state: 'OPEN', isDraft: true, checks: checks(1, 0) }).label).toBe('Draft');
    expect(prSummary({ state: 'OPEN', reviewDecision: 'CHANGES_REQUESTED', checks: checks(1, 0) }).label).toBe('Changes requested');
    expect(prSummary({ state: 'OPEN', reviewDecision: 'APPROVED', checks: checks(1, 0) }).label).toBe('Checks failing');
    expect(prSummary({ state: 'OPEN', reviewDecision: 'APPROVED', checks: checks(0, 1) }).label).toBe('Approved');
    expect(prSummary({ state: 'OPEN', checks: checks(0, 1) }).label).toBe('Checks running');
    expect(prSummary({ state: 'OPEN', checks: checks(0, 0) }).label).toBe('Checks passing');
    expect(prSummary({ state: 'OPEN', checks: null })).toEqual({ label: 'Open', tone: 'neutral' });
    expect(prSummary({ state: 'OPEN', checks: checks(0, 0, 0) }).label).toBe('Open');
  });

  it("doesn't say one GitHub blocks passes, when nothing it lists is why", () => {
    expect(prSummary({ state: 'OPEN', mergeState: 'blocked', reviewDecision: 'APPROVED', checks: checks(0, 0) })).toEqual({ label: 'Blocked', tone: 'neutral' });
    expect(prSummary({ state: 'OPEN', mergeState: 'blocked', reviewDecision: 'REVIEW_REQUIRED', checks: checks(0, 0) }).label).toBe('Checks passing');
    expect(prSummary({ state: 'OPEN', mergeState: 'blocked', checks: checks(0, 1) }).label).toBe('Checks running');
  });

  it('names conflicts after failing checks, ahead of how it stands', () => {
    expect(prSummary({ state: 'OPEN', mergeState: 'dirty', checks: checks(1, 0) }).label).toBe('Checks failing');
    expect(prSummary({ state: 'OPEN', mergeState: 'dirty', reviewDecision: 'APPROVED' })).toEqual({ label: 'Conflicts', tone: 'warning' });
    expect(prSummary({ state: 'OPEN', mergeState: 'behind', reviewDecision: 'APPROVED' }).label).toBe('Approved');
  });
});

describe('prNeedsYou', () => {
  const failing = { total: 2, passed: 1, failed: 1, pending: 0 };

  it('is true for an open one with changes asked for, failing checks or conflicts', () => {
    expect(prNeedsYou({ state: 'OPEN', reviewDecision: 'CHANGES_REQUESTED' })).toBe(true);
    expect(prNeedsYou({ state: 'OPEN', checks: failing })).toBe(true);
    expect(prNeedsYou({ mergeState: 'dirty' })).toBe(true);
  });

  it('is false for none, one that ended, a draft, or one with nothing in its way', () => {
    expect(prNeedsYou(null)).toBe(false);
    expect(prNeedsYou({ state: 'MERGED', checks: failing })).toBe(false);
    expect(prNeedsYou({ state: 'CLOSED', mergeState: 'dirty' })).toBe(false);
    expect(prNeedsYou({ state: 'OPEN', isDraft: true, checks: failing })).toBe(false);
    expect(prNeedsYou({ state: 'OPEN', reviewDecision: 'APPROVED', mergeState: 'behind', checks: { total: 2, passed: 1, failed: 0, pending: 1 } })).toBe(false);
  });
});

describe('sortBoardThreads', () => {
  const card = (id: string, lastActiveAt: number, extra: { unread?: boolean; prNeedsYou?: boolean } = {}) =>
    ({ id, lastActiveAt, unread: false, prNeedsYou: false, ...extra });
  const cards = [
    card('old-pr', 1, { prNeedsYou: true }),
    card('recent', 9),
    card('old-unread', 2, { unread: true }),
    card('new-unread-pr', 5, { unread: true, prNeedsYou: true }),
    card('mid', 4),
  ];

  it('puts unread first, then a pull request that needs you, most recently active first inside each', () => {
    expect(sortBoardThreads(cards, 'unread-first').map((c) => c.id)).toEqual(['new-unread-pr', 'old-unread', 'old-pr', 'recent', 'mid']);
  });

  it('goes by last active alone when asked, and leaves the list it was given as it was', () => {
    expect(sortBoardThreads(cards, 'last-active').map((c) => c.id)).toEqual(['recent', 'new-unread-pr', 'mid', 'old-unread', 'old-pr']);
    expect(cards[0]?.id).toBe('old-pr');
  });

  it('keeps the order cards came in when they tie', () => {
    expect(sortBoardThreads([card('a', 3), card('b', 3)], 'last-active').map((c) => c.id)).toEqual(['a', 'b']);
  });
});

describe('matchesBoardQuery', () => {
  const fields = ['Fix flaky test', 'grove-bench', 'fix/remove-tree-flake', null];

  it('matches everything with an empty query', () => {
    expect(matchesBoardQuery('', fields)).toBe(true);
    expect(matchesBoardQuery('   ', fields)).toBe(true);
  });

  it('needs every word somewhere, ignoring case', () => {
    expect(matchesBoardQuery('FLAKY grove', fields)).toBe(true);
    expect(matchesBoardQuery('remove-tree', fields)).toBe(true);
    expect(matchesBoardQuery('flaky landing', fields)).toBe(false);
  });
});

describe('boardFollowUps', () => {
  const f = (id: string, extra: Partial<FollowUp> = {}): FollowUp => ({ id, repoPath: '/web', title: id, details: '', createdAt: 0, ...extra });
  const open = new Set(['running-thread']);

  it('keeps open follow-ups in known projects, oldest first', () => {
    const list = [f('a'), f('b', { doneAt: 1 }), f('e', { closedAt: 1 }), f('c', { repoPath: '/removed' }), f('d')];
    expect(boardFollowUps(list, ['/web'], (id) => open.has(id)).map((x) => x.followUp.id)).toEqual(['a', 'd']);
  });

  it('puts high priority first and low last, oldest first inside each', () => {
    const list = [f('low', { priority: 'low' }), f('old'), f('high', { priority: 'high' }), f('new', { priority: 'normal' })];
    expect(boardFollowUps(list, ['/web'], () => false).map((x) => x.followUp.id)).toEqual(['high', 'old', 'new', 'low']);
  });

  it('leaves out one whose thread is open, and brings back one whose thread closed', () => {
    const list = [f('a', { startedSessionIds: ['running-thread'] }), f('b', { startedSessionIds: ['closed-thread'] })];
    expect(boardFollowUps(list, ['/web'], (id) => open.has(id))).toEqual([{ followUp: list[1], startedBefore: true }]);
  });
});
