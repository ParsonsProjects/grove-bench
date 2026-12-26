/**
 * Sidebar views (docs/sidebar-views-plan.md): saved ways to filter, group
 * and order the sidebar's threads. A view is only a definition; the renderer
 * works out which threads it lists (renderer lib/thread-views.ts), and main
 * saves the list of views in app-state.json (sidebar-views-schema.ts).
 */

/** What a view can group by. Filters take all of them but `branch`. */
export const VIEW_FIELDS = [
  'status', 'project', 'group', 'branch', 'lastActive', 'created',
  'agent', 'pr', 'review', 'todo', 'kind', 'worksIn',
] as const;
export type ViewField = (typeof VIEW_FIELDS)[number];

/** Branches come and go with their threads, so a rule naming one would
 *  rarely match for long: they are for grouping only. */
export const FILTER_FIELDS = VIEW_FIELDS.filter((f): f is Exclude<ViewField, 'branch'> => f !== 'branch');
export type FilterField = (typeof FILTER_FIELDS)[number];

export const VIEW_ORDERS = ['lastActive', 'created', 'name', 'status', 'project'] as const;
export type ViewOrder = (typeof VIEW_ORDERS)[number];

/** What a row's second line can show, beside its name. */
export const ROW_DETAILS = ['project', 'group', 'agent', 'pr', 'age', 'changes', 'doing'] as const;
export type RowDetail = (typeof ROW_DETAILS)[number];

/** Icons a view can wear: lucide names, drawn by the renderer. */
export const VIEW_ICONS = ['inbox', 'folder', 'layers', 'bell', 'git-pull-request', 'star', 'list', 'clock', 'flag', 'bot'] as const;
export type ViewIcon = (typeof VIEW_ICONS)[number];

/** One rule: the thread's value for `field` is (or is not) one of `values`.
 *  A rule with no values yet is ignored, so a half-made one hides nothing. */
export interface ViewFilter {
  field: FilterField;
  op: 'is' | 'not';
  values: string[];
}

export interface SidebarView {
  id: string;
  name: string;
  icon: ViewIcon;
  filters: ViewFilter[];
  /** Whether a thread must pass every rule or just one. */
  match: 'all' | 'any';
  groupBy: ViewField | null;
  /** A second level of headings under each of groupBy's. Ignored without
   *  groupBy, or when it names the same field. */
  thenBy: ViewField | null;
  order: ViewOrder;
  dir: 'asc' | 'desc';
  /** List a heading that has no threads in the view (fixed values only:
   *  statuses, projects, groups, dates...). The Projects view needs it, so
   *  every project's + is there to start a thread. */
  showEmptyGroups: boolean;
  rows: Record<RowDetail, boolean>;
}

export interface SidebarViewsState {
  views: SidebarView[];
  activeId: string;
}

/** Headings folded in each view, by view id, then heading key (a second
 *  level's key is `${groupKey}\n${subKey}`). Not part of a view: folding a
 *  heading doesn't change the view. Absent keys use the heading's default. */
export type SidebarViewFolds = Record<string, Record<string, boolean>>;

export const DEFAULT_ROWS: Record<RowDetail, boolean> = {
  project: true, group: true, agent: false, pr: true, age: true, changes: true, doing: true,
};

/** The order today's Name / Age toggle stands for (SessionSortState). */
export interface StarterOrder {
  order: ViewOrder;
  dir: 'asc' | 'desc';
}

export const DEFAULT_VIEW_ID = 'open';

/** The Needs me starter view: answering a thread's prompt there opens the
 *  next thread in it (docs/inbox-plan.md). */
export const NEEDS_ME_VIEW_ID = 'needs-me';

/** The Group field's value for a thread in no group. */
export const NO_GROUP = '_none';

function view(v: Pick<SidebarView, 'id' | 'name' | 'icon'> & Partial<SidebarView>): SidebarView {
  return {
    filters: [], match: 'all', groupBy: null, thenBy: null, order: 'lastActive', dir: 'desc',
    showEmptyGroups: false, rows: { ...DEFAULT_ROWS }, ...v,
  };
}

/** The views a new install starts with, standing in for the sidebar's old
 *  sections (Threads, Projects, Groups) plus two new ones. `sort` carries
 *  today's Name / Age order over to the three old sections. Each call
 *  returns new objects. */
export function starterViews(sort: StarterOrder = { order: 'lastActive', dir: 'desc' }): SidebarView[] {
  return [
    view({ id: DEFAULT_VIEW_ID, name: 'Open', icon: 'inbox', ...sort, groupBy: 'status', filters: [{ field: 'status', op: 'not', values: ['closed'] }] }),
    view({ id: 'projects', name: 'Projects', icon: 'folder', ...sort, groupBy: 'project', thenBy: 'branch', showEmptyGroups: true }),
    view({ id: 'groups', name: 'Groups', icon: 'layers', ...sort, groupBy: 'group', filters: [{ field: 'group', op: 'not', values: [NO_GROUP] }] }),
    view({ id: NEEDS_ME_VIEW_ID, name: 'Needs me', icon: 'bell', groupBy: 'status', filters: [{ field: 'status', op: 'is', values: ['needs-you', 'unread', 'error'] }] }),
    view({ id: 'pull-requests', name: 'Pull requests', icon: 'git-pull-request', groupBy: 'review', filters: [{ field: 'pr', op: 'is', values: ['draft', 'open'] }] }),
  ];
}

/** The Needs me filter as the first build with views shipped it, before
 *  Error joined (a thread that failed needs you too). */
const NEEDS_ME_FILTER_BEFORE_ERROR = ['needs-you', 'unread'];

/**
 * Saved views brought up to date with changes to the starter views. Only a
 * starter view still exactly as it shipped is changed; one you edited is
 * left as you made it. Returns the same array when nothing changed.
 */
export function upgradeStarterViews(views: SidebarView[]): SidebarView[] {
  let changed = false;
  const upgraded = views.map((v) => {
    if (v.id !== NEEDS_ME_VIEW_ID || v.filters.length !== 1) return v;
    const [f] = v.filters;
    const asShipped = f.field === 'status' && f.op === 'is'
      && f.values.length === NEEDS_ME_FILTER_BEFORE_ERROR.length
      && NEEDS_ME_FILTER_BEFORE_ERROR.every((x) => f.values.includes(x));
    if (!asShipped) return v;
    changed = true;
    return { ...v, filters: [{ ...f, values: [...f.values, 'error'] }] };
  });
  return changed ? upgraded : views;
}

/**
 * The Open view as it shipped before it had status headings (a flat list),
 * given them. Run once, as an app-state migration, so taking the headings
 * off again later sticks. A view you had changed is left alone, but for its
 * order, which the old Name / Age toggle set.
 */
export function groupOpenView(views: unknown): unknown {
  if (!Array.isArray(views)) return views;
  const flat = { ...starterViews()[0], groupBy: null };
  const same = (v: object, key: keyof SidebarView) => JSON.stringify((v as SidebarView)[key]) === JSON.stringify(flat[key]);
  return views.map((v: unknown) => {
    if (typeof v !== 'object' || v === null || (v as SidebarView).id !== DEFAULT_VIEW_ID) return v;
    const keys: (keyof SidebarView)[] = ['name', 'icon', 'filters', 'match', 'groupBy', 'thenBy', 'showEmptyGroups'];
    const rows = (v as SidebarView).rows ?? {};
    const untouched = keys.every((k) => same(v, k)) && ROW_DETAILS.every((d) => rows[d] === DEFAULT_ROWS[d]);
    return untouched ? { ...v, groupBy: 'status' } : v;
  });
}
