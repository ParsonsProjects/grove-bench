/**
 * The board (alpha, the `boardView` setting): the open threads as cards in
 * columns by stage, optionally split into lanes by a field (the Board view
 * in use: shared/board-views.ts).
 *
 * A thread's live state picks its column first and its pull request second:
 * one that is working, or waiting on you, sits in that column whatever its
 * PR says. A quiet one is in Review until its PR is merged or closed.
 */

import { BOARD_SORTS, type BoardSort, type PrInfo } from '../../shared/types.js';
import { byFollowUpPriority, isFollowUpOpen, type FollowUp } from '../../shared/follow-ups.js';
import { NO_GROUP } from '../../shared/sidebar-views.js';
import type { BoardLaneField, BoardView } from '../../shared/board-views.js';
import type { AgentSpriteState } from './agent-sprite.js';
import { unseenBlock } from './ship-track.js';
import { NO_BRANCH, fieldChoices, fieldValues, type ThreadFacts, type ViewContext } from './thread-views.js';

export { BOARD_SORTS };
export type { BoardSort };

export type BoardStage = 'working' | 'needs-you' | 'review' | 'done';

export const BOARD_STAGES: readonly BoardStage[] = ['working', 'needs-you', 'review', 'done'];

const BOARD_STAGE_LABELS: Record<BoardStage, string> = {
  working: 'Working',
  'needs-you': 'Needs you',
  review: 'Review',
  done: 'Done',
};

/** The line under a column's heading, saying what lands there. */
const BOARD_STAGE_HINTS: Record<BoardStage, string> = {
  working: 'The agent is working.',
  'needs-you': 'Waiting for you, or failed.',
  review: 'Finished, not merged yet.',
  done: 'PR merged or closed.',
};

/** The board's columns: work not started yet (follow-ups, shared/follow-ups.ts),
 *  then the threads' stages. */
export type BoardColumn = 'follow-ups' | BoardStage;

export const BOARD_COLUMNS: readonly BoardColumn[] = ['follow-ups', ...BOARD_STAGES];

export const BOARD_COLUMN_LABELS: Record<BoardColumn, string> = {
  'follow-ups': 'Follow-ups',
  ...BOARD_STAGE_LABELS,
};

export const BOARD_COLUMN_HINTS: Record<BoardColumn, string> = {
  'follow-ups': 'Work for a later thread.',
  ...BOARD_STAGE_HINTS,
};

/** The follow-ups the board's first column shows: open ones in a project
 *  still in Grove Bench, unless a thread started from one is open (that
 *  thread's card stands for it). One whose thread was closed before the work
 *  was done comes back, `startedBefore`. Highest priority first, then oldest
 *  first, as in the drawer. */
export function boardFollowUps(
  list: readonly FollowUp[],
  repos: readonly string[],
  isOpenThread: (sessionId: string) => boolean,
): { followUp: FollowUp; startedBefore: boolean }[] {
  const known = new Set(repos);
  return byFollowUpPriority(list).flatMap((f) => {
    if (!isFollowUpOpen(f) || !known.has(f.repoPath)) return [];
    const started = f.startedSessionIds ?? [];
    if (started.some(isOpenThread)) return [];
    return [{ followUp: f, startedBefore: started.length > 0 }];
  });
}

/** The column a thread's card is in, from its status (the colour its
 *  character or square wears) and its primary PR: done once that ended,
 *  unless its branch has work from since (`more`). Null for a thread being
 *  removed: it has no card. */
export function boardStage(state: AgentSpriteState, pr: Pick<PrInfo, 'state'> | null, more = false): BoardStage | null {
  switch (state) {
    case 'removing':
      return null;
    case 'working':
    case 'starting':
    case 'installing':
      return 'working';
    case 'permission':
    case 'asking':
    case 'error':
      return 'needs-you';
    default:
      return (pr?.state === 'MERGED' || pr?.state === 'CLOSED') && !more ? 'done' : 'review';
  }
}

export const BOARD_SORT_LABELS: Record<BoardSort, string> = {
  'unread-first': 'Unread first',
  'last-active': 'Last active',
};

export const BOARD_SORT_HINTS: Record<BoardSort, string> = {
  'unread-first': 'Threads with something new since you last looked first, then ones whose pull request needs you, each most recently active first',
  'last-active': 'Most recently active thread first',
};

/** What sorting a thread's card needs: whether it is unread (finished a turn
 *  you haven't looked at), whether its pull request needs you (prNeedsYou),
 *  and when it was last active. */
export interface BoardSortable {
  unread: boolean;
  prNeedsYou: boolean;
  lastActiveAt: number;
}

/** Thread cards in the board's order, without changing `cards`. Cards that
 *  tie keep the order they came in. */
export function sortBoardThreads<T extends BoardSortable>(cards: readonly T[], sort: BoardSort): T[] {
  const rank = (c: T) => (sort === 'last-active' ? 0 : c.unread ? 0 : c.prNeedsYou ? 1 : 2);
  return [...cards].sort((a, b) => rank(a) - rank(b) || b.lastActiveAt - a.lastActiveAt);
}

/** For the board's controls, whose values arrive as strings, and the saved layout. */
export function isBoardSort(value: unknown): value is BoardSort {
  return typeof value === 'string' && (BOARD_SORTS as readonly string[]).includes(value);
}

export interface BoardLane<T> {
  /** Stable key: 'all' with lanes off, else the field's value. */
  key: string;
  /** The lane's heading. Null for the single lane with lanes off. */
  label: string | null;
  /** The projects whose colour squares the heading shows: a project lane's
   *  own, or a group's members' projects. */
  repoPaths: string[];
  /** A lane for no value (no group, no branch) or the follow-ups' own:
   *  its heading is drawn quieter. */
  quiet: boolean;
  cards: T[];
}

/** The lane follow-ups go in when lanes go by a field a follow-up has no
 *  value for (only its project counts). Last. */
export const FOLLOW_UPS_LANE = '_follow-ups';

export interface LaneCard {
  id: string;
  kind: 'thread' | 'follow-up';
  repoPath: string;
}

export interface LaneSource {
  /** What the views know of each thread on the board, by id. */
  facts: ReadonlyMap<string, ThreadFacts>;
  ctx: ViewContext;
}

/** A follow-up's lane: its project for Project and Works in, No group for
 *  Group, else the follow-ups' own lane. */
function followUpLane(field: BoardLaneField, repoPath: string): string {
  if (field === 'project' || field === 'worksIn') return repoPath;
  if (field === 'group') return NO_GROUP;
  return FOLLOW_UPS_LANE;
}

/** The lanes to draw for these cards, keeping the cards' order inside each.
 *  Lanes follow the field's order, as the sidebar's headings do (projects
 *  as listed, dates newest first); a lane with no card is left out, so the
 *  board doesn't fill with empty rows. A thread with more than one value
 *  (Works in) is in each of their lanes. */
export function boardLanes<T extends LaneCard>(cards: readonly T[], field: BoardLaneField | null, src: LaneSource): BoardLane<T>[] {
  if (!field) return [{ key: 'all', label: null, repoPaths: [], quiet: false, cards: [...cards] }];

  const byLane = new Map<string, T[]>();
  const threads: ThreadFacts[] = [];
  for (const card of cards) {
    const facts = card.kind === 'thread' ? src.facts.get(card.id) : undefined;
    if (facts) threads.push(facts);
    const values = card.kind === 'thread'
      ? (facts ? new Set(fieldValues(field, facts, src.ctx)) : [])
      : [followUpLane(field, card.repoPath)];
    for (const value of values) {
      const lane = byLane.get(value);
      if (lane) lane.push(card); else byLane.set(value, [card]);
    }
  }

  const labels = new Map(fieldChoices(field, threads, src.ctx).map((c) => [c.value, c.label]));
  // The field's order, then values it doesn't list (a follow-up's project
  // the sidebar no longer has), then the follow-ups' own lane.
  const order = [...new Set([...labels.keys(), ...byLane.keys()])]
    .sort((a, b) => Number(a === FOLLOW_UPS_LANE) - Number(b === FOLLOW_UPS_LANE));
  return order.flatMap((value) => {
    const inLane = byLane.get(value);
    if (!inLane) return [];
    const repoPaths = field === 'project' || field === 'worksIn' ? [value]
      : field === 'group' && value !== NO_GROUP ? [...new Set(inLane.map((c) => c.repoPath))]
        : [];
    return [{
      key: value,
      label: value === FOLLOW_UPS_LANE ? 'Follow-ups' : labels.get(value) ?? value,
      repoPaths,
      quiet: value === FOLLOW_UPS_LANE || value === NO_GROUP || value === NO_BRANCH,
      cards: inLane,
    }];
  });
}

/** Whether a Board view shows follow-ups at all. A follow-up has a project
 *  and nothing else a filter can match, so only a view whose filters are
 *  all on Project does; any other filter hides them, and the column says
 *  why. Filters with no values yet hide nothing, as elsewhere. */
export function viewShowsFollowUps(view: Pick<BoardView, 'filters'>): boolean {
  return view.filters.every((r) => r.values.length === 0 || r.field === 'project');
}

/** Whether a follow-up in this project passes a view's Project filters
 *  (with viewShowsFollowUps, those are the only ones). */
export function followUpMatchesView(view: Pick<BoardView, 'filters' | 'match'>, repoPath: string): boolean {
  const rules = view.filters.filter((r) => r.values.length > 0 && r.field === 'project');
  if (rules.length === 0) return true;
  const passes = (r: (typeof rules)[number]) => r.values.includes(repoPath) === (r.op === 'is');
  return view.match === 'any' ? rules.some(passes) : rules.every(passes);
}

export type PrBadgeTone = 'neutral' | 'muted' | 'info' | 'success' | 'warning' | 'danger' | 'accent';

type PrStanding = Pick<PrInfo, 'state' | 'isDraft' | 'reviewDecision' | 'checks' | 'mergeState'>;

/** A card's pull request in one word or two, most telling first: how it
 *  ended, then what stops it (a draft, changes asked for, failing checks,
 *  conflicts), then how it stands. Purple is merged, as elsewhere in the app. */
export function prSummary(pr: PrStanding): { label: string; tone: PrBadgeTone } {
  if (pr.state === 'MERGED') return { label: 'Merged', tone: 'accent' };
  if (pr.state === 'CLOSED') return { label: 'Closed', tone: 'muted' };
  if (pr.isDraft) return { label: 'Draft', tone: 'muted' };
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return { label: 'Changes requested', tone: 'warning' };
  if (pr.checks && pr.checks.failed > 0) return { label: 'Checks failing', tone: 'danger' };
  if (pr.mergeState === 'dirty') return { label: 'Conflicts', tone: 'warning' };
  if (unseenBlock(pr)) return { label: 'Blocked', tone: 'neutral' };
  if (pr.reviewDecision === 'APPROVED') return { label: 'Approved', tone: 'success' };
  if (pr.checks && pr.checks.pending > 0) return { label: 'Checks running', tone: 'info' };
  if (pr.checks && pr.checks.total > 0) return { label: 'Checks passing', tone: 'success' };
  return { label: 'Open', tone: 'neutral' };
}

/** Whether an open pull request has something only you can sort out:
 *  changes asked for, failing checks, or conflicts with its base. A draft
 *  doesn't count: it isn't ready for review yet (as the status bar says).
 *  prSummary names the reason in the same words. */
export function prNeedsYou(pr: PrStanding | null): boolean {
  if (!pr || pr.state === 'MERGED' || pr.state === 'CLOSED' || pr.isDraft) return false;
  return pr.reviewDecision === 'CHANGES_REQUESTED' || (!!pr.checks && pr.checks.failed > 0) || pr.mergeState === 'dirty';
}

/** Whether a card matches the board's filter: every word of the query
 *  appears in one of its fields, ignoring case. An empty query matches all. */
export function matchesBoardQuery(query: string, fields: readonly (string | null | undefined)[]): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = fields.filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
}
