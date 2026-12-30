/**
 * Sidebar views, worked out (docs/sidebar-views-plan.md): which threads a
 * view lists, under which headings, in what order. Pure: the caller reads
 * the stores once into ThreadFacts and a ViewContext, so this needs no
 * stores and is cheap to test.
 */

import { NO_GROUP, type SidebarView, type ViewField, type ViewFilter } from '../../shared/sidebar-views.js';

/** A thread's status as a view sees it: the status chips' states, plus the
 *  two they leave out. */
export type ViewStatus = 'needs-you' | 'working' | 'unread' | 'idle' | 'error' | 'closed';

export type PrStateValue = 'draft' | 'open' | 'merged' | 'closed';
export type ReviewValue = 'changes' | 'required' | 'approved' | 'none';

/** What a view needs to know about one thread. */
export interface ThreadFacts {
  id: string;
  /** What the row shows: the display name, or the branch. */
  name: string;
  /** Empty in a plain folder (no git). */
  branch: string;
  repoPath: string;
  /** Other projects the thread works in (Works in). */
  linkedRepos: string[];
  status: ViewStatus;
  groupId: string | null;
  lastActiveAt: number;
  createdAt: number;
  agent: string;
  /** Its primary pull request, or null for none (or none known). */
  pr: { state: PrStateValue; review: ReviewValue } | null;
  todo: boolean;
  pinned: boolean;
  kind: 'worktree' | 'direct' | 'folder';
}

/** One value a field can take, and the words for it. */
export interface Choice {
  value: string;
  label: string;
}

/** What the views need from outside the threads: the time, and the names
 *  and order of the things a thread can belong to. */
export interface ViewContext {
  now: number;
  /** In the sidebar's order. */
  projects: Choice[];
  groups: Choice[];
  agents: Choice[];
}

export const STATUS_CHOICES: Choice[] = [
  { value: 'needs-you', label: 'Needs you' },
  { value: 'error', label: 'Error' },
  { value: 'working', label: 'Working' },
  { value: 'unread', label: 'Unread' },
  { value: 'idle', label: 'Idle' },
  { value: 'closed', label: 'Closed' },
];

export const DATE_CHOICES: Choice[] = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'week', label: 'Past 7 days' },
  { value: 'month', label: 'Past 30 days' },
  { value: 'older', label: 'Older' },
];

const PR_CHOICES: Choice[] = [
  { value: 'none', label: 'No PR' },
  { value: 'draft', label: 'Draft' },
  { value: 'open', label: 'Open' },
  { value: 'merged', label: 'Merged' },
  { value: 'closed', label: 'Closed' },
];

const REVIEW_CHOICES: Choice[] = [
  { value: 'changes', label: 'Changes requested' },
  { value: 'required', label: 'Review required' },
  { value: 'approved', label: 'Approved' },
  { value: 'none', label: 'No review' },
];

const TODO_CHOICES: Choice[] = [
  { value: 'yes', label: 'To do' },
  { value: 'no', label: 'Not flagged' },
];

const KIND_CHOICES: Choice[] = [
  { value: 'worktree', label: 'Worktree' },
  { value: 'direct', label: 'Direct' },
  { value: 'folder', label: 'Plain folder' },
];

/** The heading a thread with no branch goes under. */
export const NO_BRANCH = '(no branch)';

export const FIELD_LABELS: Record<ViewField, string> = {
  status: 'Status',
  project: 'Project',
  group: 'Group',
  branch: 'Branch',
  lastActive: 'Last active',
  created: 'Created',
  agent: 'Agent',
  pr: 'Pull request',
  review: 'Review',
  todo: 'To do',
  kind: 'Kind',
  worksIn: 'Works in',
};

/** Which date heading a time falls under, by the local calendar: Today is
 *  since midnight, Past 7 days is the five days before yesterday, and so on. */
export function dateBucket(ts: number, now: number): string {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const daysBack = (n: number) => {
    const d = new Date(midnight);
    d.setDate(d.getDate() - n);
    return d.getTime();
  };
  if (ts >= midnight.getTime()) return 'today';
  if (ts >= daysBack(1)) return 'yesterday';
  if (ts >= daysBack(6)) return 'week';
  if (ts >= daysBack(29)) return 'month';
  return 'older';
}

/** The thread's value(s) for a field. Only Works in has more than one. */
export function fieldValues(field: ViewField, t: ThreadFacts, ctx: Pick<ViewContext, 'now'>): string[] {
  switch (field) {
    case 'status': return [t.status];
    case 'project': return [t.repoPath];
    case 'group': return [t.groupId ?? NO_GROUP];
    case 'branch': return [t.branch || NO_BRANCH];
    case 'lastActive': return [dateBucket(t.lastActiveAt, ctx.now)];
    case 'created': return [dateBucket(t.createdAt, ctx.now)];
    case 'agent': return [t.agent];
    case 'pr': return [t.pr?.state ?? 'none'];
    case 'review': return [t.pr?.review ?? 'none'];
    case 'todo': return [t.todo ? 'yes' : 'no'];
    case 'kind': return [t.kind];
    case 'worksIn': return [t.repoPath, ...t.linkedRepos.filter((r) => r !== t.repoPath)];
  }
}

/** Whether a field's values are a list known up front (so an empty heading
 *  can be shown) or only what the threads have (branches). */
function fixedChoices(field: ViewField, ctx: ViewContext): Choice[] | null {
  switch (field) {
    case 'status': return STATUS_CHOICES;
    case 'project':
    case 'worksIn': return ctx.projects;
    case 'group': return [...ctx.groups, { value: NO_GROUP, label: 'No group' }];
    case 'branch': return null;
    case 'lastActive':
    case 'created': return DATE_CHOICES;
    case 'agent': return ctx.agents;
    case 'pr': return PR_CHOICES;
    case 'review': return REVIEW_CHOICES;
    case 'todo': return TODO_CHOICES;
    case 'kind': return KIND_CHOICES;
  }
}

/**
 * Every value a field can take, in heading order, for the Filter popover and
 * the headings: the field's fixed list, then any value the threads have that
 * isn't on it (an agent that was removed, a project no longer listed),
 * labelled with the value itself. Branches are in the order the threads
 * first reach them.
 */
export function fieldChoices(field: ViewField, threads: readonly ThreadFacts[], ctx: ViewContext): Choice[] {
  const choices = [...(fixedChoices(field, ctx) ?? [])];
  const known = new Set(choices.map((c) => c.value));
  for (const t of threads) {
    for (const value of fieldValues(field, t, ctx)) {
      if (!known.has(value)) {
        known.add(value);
        choices.push({ value, label: value });
      }
    }
  }
  return choices;
}

/** The words for a value, or null when it is no longer one the field has
 *  (a removed project, an ended group): the Filter chips mark it removed. */
export function choiceLabel(field: ViewField, value: string, threads: readonly ThreadFacts[], ctx: ViewContext): string | null {
  return fieldChoices(field, threads, ctx).find((c) => c.value === value)?.label ?? null;
}

function ruleMatches(rule: ViewFilter, t: ThreadFacts, ctx: ViewContext): boolean {
  const hit = fieldValues(rule.field, t, ctx).some((v) => rule.values.includes(v));
  return rule.op === 'is' ? hit : !hit;
}

/** Whether a view lists the thread. A rule with no values yet is ignored. */
export function matchesView(view: Pick<SidebarView, 'filters' | 'match'>, t: ThreadFacts, ctx: ViewContext): boolean {
  const rules = view.filters.filter((r) => r.values.length > 0);
  if (rules.length === 0) return true;
  return view.match === 'any'
    ? rules.some((r) => ruleMatches(r, t, ctx))
    : rules.every((r) => ruleMatches(r, t, ctx));
}

const STATUS_RANK = new Map(STATUS_CHOICES.map((c, i) => [c.value, i]));

/** The view's order, then the most recently active first, then by id, so
 *  ties never swap places between renders. Non-mutating. */
export function orderThreads(view: Pick<SidebarView, 'order' | 'dir'>, threads: readonly ThreadFacts[], ctx: ViewContext): ThreadFacts[] {
  const sign = view.dir === 'asc' ? 1 : -1;
  const projectRank = new Map(ctx.projects.map((p, i) => [p.value, i]));
  const compare = (a: ThreadFacts, b: ThreadFacts): number => {
    switch (view.order) {
      case 'lastActive': return a.lastActiveAt - b.lastActiveAt;
      case 'created': return a.createdAt - b.createdAt;
      case 'name': return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      case 'status': return (STATUS_RANK.get(a.status) ?? 99) - (STATUS_RANK.get(b.status) ?? 99);
      case 'project': return (projectRank.get(a.repoPath) ?? Infinity) - (projectRank.get(b.repoPath) ?? Infinity) || a.repoPath.localeCompare(b.repoPath);
    }
  };
  return [...threads].sort((a, b) =>
    compare(a, b) * sign || b.lastActiveAt - a.lastActiveAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** What a heading is for: a value of a field, or the pinned threads. */
export type HeadingField = ViewField | 'pinned';

const PINNED_KEY = '_pinned';

export interface ViewGroup {
  field: HeadingField;
  /** Stable for folds: the value, and for a second level `${parent}\n${value}`. */
  key: string;
  value: string;
  label: string;
  threads: ThreadFacts[];
  /** The second level, when the view has one. */
  subgroups?: ViewGroup[];
  /** False for a second-level branch with one thread: as in the old
   *  Projects tree, a branch only gets a heading when threads share it. */
  showHeading: boolean;
}

export type ViewLayout =
  | { kind: 'flat'; threads: ThreadFacts[]; total: number }
  | { kind: 'grouped'; groups: ViewGroup[]; total: number };

function bucket(field: ViewField, threads: ThreadFacts[], ctx: ViewContext, showEmpty: boolean, parentKey: string | null, level: 1 | 2): ViewGroup[] {
  const choices = fieldChoices(field, threads, ctx);
  const byValue = new Map<string, ThreadFacts[]>(choices.map((c) => [c.value, []]));
  for (const t of threads) {
    for (const value of new Set(fieldValues(field, t, ctx))) byValue.get(value)?.push(t);
  }
  return choices
    .filter((c) => showEmpty || (byValue.get(c.value)?.length ?? 0) > 0)
    .map((c) => ({
      field,
      key: parentKey === null ? c.value : `${parentKey}\n${c.value}`,
      value: c.value,
      label: c.label,
      threads: byValue.get(c.value) ?? [],
      showHeading: !(level === 2 && field === 'branch' && (byValue.get(c.value)?.length ?? 0) < 2),
    }));
}

/**
 * The view's list: its threads in order, flat or under headings. Threads
 * keep the view's order inside each heading. Headings for fields with a
 * fixed list follow it (statuses by urgency, projects as in the sidebar,
 * dates newest first); branches follow their first thread. Empty headings
 * are listed only with showEmptyGroups, and never on the second level.
 * Pinned threads go first, under a heading of their own when there are
 * headings, and not under the others.
 * `keep` names a thread listed whatever the filters say (the one open).
 */
export function layoutView(view: SidebarView, threads: readonly ThreadFacts[], ctx: ViewContext, keep: string | null = null): ViewLayout {
  const listed = orderThreads(view, threads.filter((t) => t.id === keep || matchesView(view, t, ctx)), ctx);
  const pinned = listed.filter((t) => t.pinned);
  const rest = listed.filter((t) => !t.pinned);
  if (!view.groupBy) return { kind: 'flat', threads: [...pinned, ...rest], total: listed.length };
  const groups = bucket(view.groupBy, rest, ctx, view.showEmptyGroups, null, 1);
  const thenBy = view.thenBy && view.thenBy !== view.groupBy ? view.thenBy : null;
  if (thenBy) {
    for (const g of groups) g.subgroups = bucket(thenBy, g.threads, ctx, false, g.key, 2);
  }
  if (pinned.length > 0) {
    groups.unshift({ field: 'pinned', key: PINNED_KEY, value: '', label: 'Pinned', threads: pinned, showHeading: true });
  }
  return { kind: 'grouped', groups, total: listed.length };
}

/** How many threads a view lists (each once, even under two headings). */
export function countView(view: Pick<SidebarView, 'filters' | 'match'>, threads: readonly ThreadFacts[], ctx: ViewContext): number {
  return threads.filter((t) => matchesView(view, t, ctx)).length;
}
