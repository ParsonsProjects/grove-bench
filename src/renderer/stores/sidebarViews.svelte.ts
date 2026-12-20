import {
  DEFAULT_VIEW_ID, starterViews,
  type SidebarView, type SidebarViewFolds,
} from '../../shared/sidebar-views.js';
import type { PrInfo, SessionSortState, SessionStatus } from '../../shared/types.js';
import { triageForSprite } from '../lib/session-triage.js';
import { sessionSpriteState } from '../lib/session-sprite-state.js';
import { threadLabel } from '../lib/thread-label.js';
import type { PrStateValue, ReviewValue, ThreadFacts, ViewContext, ViewStatus } from '../lib/thread-views.js';
import { store as sessionStore } from './sessions.svelte.js';
import { groupStore } from './groups.svelte.js';
import { todoStore } from './todo.svelte.js';
import { prStore } from './pr.svelte.js';
import { agentsStore } from './agents.svelte.js';

/**
 * The sidebar's views (docs/sidebar-views-plan.md): the saved ones, the one
 * in use, and changes not saved yet. A change to a view's filters or display
 * is kept as a draft beside the saved view until Save, Save as new or
 * Revert; drafts last for this run only. Folded headings are kept apart
 * from the views, so folding never counts as a change.
 */

const clone = (v: SidebarView): SidebarView => structuredClone($state.snapshot<SidebarView>(v));
const same = (a: SidebarView, b: SidebarView) => JSON.stringify($state.snapshot(a)) === JSON.stringify($state.snapshot(b));

class SidebarViewsStore {
  views = $state<SidebarView[]>(starterViews());
  activeId = $state(DEFAULT_VIEW_ID);
  /** Unsaved changes, by view id. */
  drafts = $state<Record<string, SidebarView>>({});
  folds = $state<SidebarViewFolds>({});
  /** The saved views have been read. Until then nothing is saved, so a load
   *  that hasn't finished can't be written over. */
  ready = $state(false);

  /** The view in use, with its unsaved changes. */
  get active(): SidebarView {
    return this.drafts[this.activeId] ?? this.views.find((v) => v.id === this.activeId) ?? this.views[0];
  }

  /** A view as shown: with its unsaved changes. */
  current(id: string): SidebarView | null {
    return this.drafts[id] ?? this.views.find((v) => v.id === id) ?? null;
  }

  isChanged(id: string): boolean {
    return id in this.drafts;
  }

  async load(): Promise<void> {
    try {
      const [state, folds] = await Promise.all([
        window.groveBench.getSidebarViews(),
        window.groveBench.getSidebarViewFolds(),
      ]);
      if (state?.views.length) {
        this.views = state.views;
        this.activeId = state.views.some((v) => v.id === state.activeId) ? state.activeId : state.views[0].id;
      }
      this.folds = folds ?? {};
    } catch (e) {
      console.warn('[sidebar views] could not load the saved views:', e);
    }
    this.ready = true;
  }

  select(id: string): void {
    if (!this.views.some((v) => v.id === id) || id === this.activeId) return;
    this.activeId = id;
    this.persist();
  }

  /** Change the view in use. A change that puts it back as saved drops the
   *  draft, so "Changed" only shows while something differs. */
  edit(change: (view: SidebarView) => void): void {
    const id = this.active.id;
    const draft = clone(this.active);
    change(draft);
    if (draft.groupBy === null || draft.thenBy === draft.groupBy) draft.thenBy = null;
    const saved = this.views.find((v) => v.id === id);
    if (saved && same(draft, saved)) {
      const { [id]: _dropped, ...rest } = this.drafts;
      this.drafts = rest;
    } else {
      this.drafts = { ...this.drafts, [id]: draft };
    }
  }

  save(): void {
    const draft = this.drafts[this.activeId];
    if (!draft) return;
    this.views = this.views.map((v) => (v.id === draft.id ? clone(draft) : v));
    this.discardDraft(draft.id);
    this.persist();
  }

  revert(): void {
    this.discardDraft(this.activeId);
  }

  /** The view in use, changes and all, as a new view (which is then in use);
   *  the one it came from goes back to how it was saved. */
  saveAsNew(name: string): void {
    const from = this.active;
    const view = { ...clone(from), id: newViewId(), name: viewName(name, `${from.name} copy`) };
    this.discardDraft(from.id);
    this.views = [...this.views, view];
    this.activeId = view.id;
    this.persist();
  }

  /** A new view listing the open threads, which is then in use. */
  create(name: string): void {
    const view = { ...starterViews()[0], id: newViewId(), name: viewName(name, 'New view'), icon: 'star' as const };
    this.views = [...this.views, view];
    this.activeId = view.id;
    this.persist();
  }

  rename(id: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    this.views = this.views.map((v) => (v.id === id ? { ...v, name: viewName(trimmed, v.name) } : v));
    const draft = this.drafts[id];
    if (draft) this.drafts = { ...this.drafts, [id]: { ...draft, name: viewName(trimmed, draft.name) } };
    this.persist();
  }

  /** Delete a view. The last one stays: the sidebar always has a view. */
  remove(id: string): void {
    if (this.views.length <= 1 || !this.views.some((v) => v.id === id)) return;
    const index = this.views.findIndex((v) => v.id === id);
    this.views = this.views.filter((v) => v.id !== id);
    this.discardDraft(id);
    const { [id]: _folds, ...folds } = this.folds;
    this.folds = folds;
    if (this.activeId === id) this.activeId = this.views[Math.min(index, this.views.length - 1)].id;
    this.persist();
    this.persistFolds();
  }

  /** Put the starter views back as they came, first, keeping your own. */
  resetStarters(): void {
    const starters = starterViews();
    const ids = new Set(starters.map((v) => v.id));
    for (const id of ids) this.discardDraft(id);
    this.views = [...starters, ...this.views.filter((v) => !ids.has(v.id))];
    this.persist();
  }

  // ─── Folds ───

  /** Whether a heading in the view in use is folded. Headings start open. */
  isFolded(key: string): boolean {
    return this.folds[this.activeId]?.[key] ?? false;
  }

  toggleFold(key: string): void {
    const id = this.activeId;
    this.folds = { ...this.folds, [id]: { ...this.folds[id], [key]: !this.isFolded(key) } };
    this.persistFolds();
  }

  private discardDraft(id: string): void {
    if (!(id in this.drafts)) return;
    const { [id]: _dropped, ...rest } = this.drafts;
    this.drafts = rest;
  }

  private persist(): void {
    if (!this.ready) return;
    window.groveBench.setSidebarViews({ views: $state.snapshot<SidebarView[]>(this.views), activeId: this.activeId });
  }

  private persistFolds(): void {
    if (!this.ready) return;
    window.groveBench.setSidebarViewFolds($state.snapshot(this.folds));
  }

  /** Back to a fresh start, for tests. */
  resetForTests(): void {
    this.views = starterViews();
    this.activeId = DEFAULT_VIEW_ID;
    this.drafts = {};
    this.folds = {};
    this.ready = false;
  }
}

function newViewId(): string {
  return `view-${crypto.randomUUID()}`;
}

function viewName(name: string, fallback: string): string {
  return name.trim().slice(0, 80) || fallback;
}

export const sidebarViewsStore = new SidebarViewsStore();

// ─── What the views read about each thread ───

type Session = (typeof sessionStore.sessions)[number];

/** A thread's status for the views: the status chip it counts under, else
 *  Error or Closed. Closed is "not an open tab", as the old Threads list
 *  drew the line. */
export function viewStatus(session: { id: string; status: SessionStatus }): ViewStatus {
  if (session.status === 'error') return 'error';
  if (!sessionStore.isOpenTab(session)) return 'closed';
  const triage = triageForSprite(sessionSpriteState(session));
  return triage === 'none' ? 'closed' : triage;
}

const REVIEW: Record<string, ReviewValue> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes',
  REVIEW_REQUIRED: 'required',
};

function prFacts(pr: PrInfo | null): ThreadFacts['pr'] {
  if (!pr) return null;
  const state: PrStateValue = pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : pr.isDraft ? 'draft' : 'open';
  return { state, review: REVIEW[pr.reviewDecision ?? ''] ?? 'none' };
}

export function threadFacts(s: Session): ThreadFacts {
  return {
    id: s.id,
    name: threadLabel(s),
    branch: s.noGit ? '' : s.branch,
    repoPath: s.repoPath,
    linkedRepos: s.linkedRepos ?? [],
    status: viewStatus(s),
    groupId: groupStore.groupOf(s.id)?.id ?? null,
    lastActiveAt: s.lastActiveAt ?? s.createdAt ?? 0,
    createdAt: s.createdAt ?? s.lastActiveAt ?? 0,
    agent: s.agentType ?? agentsStore.defaultId ?? '',
    pr: prFacts(prStore.getPr(s.id)),
    todo: todoStore.has(s.id),
    kind: s.noGit ? 'folder' : s.direct ? 'direct' : 'worktree',
  };
}

/** The names and order the views list things in, as the sidebar has them. */
export function viewContext(now: number): ViewContext {
  return {
    now,
    projects: sessionStore.repos.map((r) => ({ value: r, label: sessionStore.repoDisplayName(r) })),
    groups: groupStore.groups.map((g) => ({ value: g.id, label: g.name })),
    agents: agentsStore.list.map((a) => ({ value: a.id, label: a.displayName })),
  };
}

/** The order the rail and the landing list open threads in (store.sessionSort),
 *  for a view: its own, where that order has one there (Name, Last active).
 *  Null for the orders it has none for (Created, Status, Project), which
 *  leave it as it was. */
export function sessionSortFor(view: Pick<SidebarView, 'order' | 'dir'>): SessionSortState | null {
  if (view.order === 'name') return { key: 'name', dir: view.dir };
  if (view.order === 'lastActive') return { key: 'age', dir: view.dir };
  return null;
}
