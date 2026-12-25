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
import { ViewsStore } from './views.svelte.js';

/**
 * The sidebar's views (docs/sidebar-views-plan.md), on the shared views
 * store (views.svelte.ts). Folded headings are kept apart from the views,
 * so folding never counts as a change.
 */
class SidebarViewsStore extends ViewsStore<SidebarView> {
  folds = $state<SidebarViewFolds>({});
  /** Reading the folded headings failed: they aren't saved this run, so
   *  the saved ones aren't written over. */
  private foldsReadFailed = false;

  constructor() {
    super({
      label: 'sidebar views',
      starters: () => starterViews(),
      defaultId: DEFAULT_VIEW_ID,
      // A new view lists the open threads.
      blank: () => ({ ...starterViews()[0], icon: 'star' }),
      read: () => window.groveBench.getSidebarViews(),
      write: (state) => window.groveBench.setSidebarViews(state),
      tidy: (draft) => {
        if (draft.groupBy === null || draft.thenBy === draft.groupBy) draft.thenBy = null;
      },
    });
  }

  protected override async loadMore(): Promise<void> {
    try {
      this.folds = (await window.groveBench.getSidebarViewFolds()) ?? {};
    } catch (e) {
      this.foldsReadFailed = true;
      console.warn('[sidebar views] could not load the folded headings; they won\'t be saved until Grove Bench restarts:', e);
    }
  }

  protected override forget(id: string): (() => void) | undefined {
    const { [id]: gone, ...folds } = this.folds;
    if (!gone) return undefined;
    this.folds = folds;
    this.persistFolds();
    return () => {
      this.folds = { ...this.folds, [id]: gone };
      this.persistFolds();
    };
  }

  /** Whether a heading in the view in use is folded. Headings start open. */
  isFolded(key: string): boolean {
    return this.folds[this.activeId]?.[key] ?? false;
  }

  toggleFold(key: string): void {
    if (!this.ready) return;
    const id = this.activeId;
    this.folds = { ...this.folds, [id]: { ...this.folds[id], [key]: !this.isFolded(key) } };
    this.persistFolds();
  }

  private persistFolds(): void {
    if (!this.ready || this.foldsReadFailed) return;
    window.groveBench.setSidebarViewFolds($state.snapshot(this.folds));
  }

  override resetForTests(): void {
    super.resetForTests();
    this.folds = {};
    this.foldsReadFailed = false;
  }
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
  const state = sessionSpriteState(session);
  // Its last turn failed, though its agent is up.
  if (state === 'error') return 'error';
  const triage = triageForSprite(state);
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
