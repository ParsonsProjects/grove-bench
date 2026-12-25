import type { ViewFilter, ViewIcon } from '../../shared/sidebar-views.js';

/**
 * Saved views, the one in use, and changes not saved yet, for any list
 * that has them: the sidebar (sidebarViews.svelte.ts) and the Board
 * (board.svelte.ts), each with its own views. A change to a view is kept as
 * a draft beside the saved view until Save, Save as new or Revert; drafts
 * last for this run only.
 */

/** What every kind of view has. */
export interface BaseView {
  id: string;
  name: string;
  icon: ViewIcon;
  filters: ViewFilter[];
  match: 'all' | 'any';
}

export interface ViewsState<V> {
  views: V[];
  activeId: string;
}

export interface ViewsStoreOptions<V extends BaseView> {
  /** For warnings: "sidebar views". */
  label: string;
  /** The starter views, as new objects each call. */
  starters(): V[];
  defaultId: string;
  /** What New view starts from. */
  blank(): V;
  read(): Promise<ViewsState<V> | null | undefined>;
  write(state: ViewsState<V>): void;
  /** Settles a draft after each change (a Then by that matches Group by goes). */
  tidy?(draft: V): void;
}

export class ViewsStore<V extends BaseView> {
  views = $state<V[]>([]);
  activeId = $state('');
  /** Unsaved changes, by view id. */
  drafts = $state<Record<string, V>>({});
  /** The view just deleted, offered back for a moment (ViewBar). */
  removed = $state.raw<{ view: V; index: number; draft?: V; active: boolean; restoreMore?: () => void } | null>(null);
  /** The saved views have been read, or reading them failed. Until then
   *  nothing can be changed, so a choice made while they load can't be lost
   *  under them, or saved over them. */
  ready = $state(false);
  /** Reading the saved views failed: they may still be on disk, so nothing
   *  is saved this run, or the starter views would be written over them. */
  readFailed = $state(false);

  protected readonly opts: ViewsStoreOptions<V>;

  constructor(opts: ViewsStoreOptions<V>) {
    this.opts = opts;
    this.views = opts.starters();
    this.activeId = opts.defaultId;
  }

  /** The view in use, with its unsaved changes. */
  get active(): V {
    return this.drafts[this.activeId] ?? this.views.find((v) => v.id === this.activeId) ?? this.views[0];
  }

  /** A view as shown: with its unsaved changes. */
  current(id: string): V | null {
    return this.drafts[id] ?? this.views.find((v) => v.id === id) ?? null;
  }

  isChanged(id: string): boolean {
    return id in this.drafts;
  }

  /** The starter views' names, for Reset starter views' hint. */
  get starterNames(): string[] {
    return this.opts.starters().map((v) => v.name);
  }

  async load(): Promise<void> {
    const [read] = await Promise.allSettled([this.opts.read(), this.loadMore()]);
    if (read.status === 'fulfilled') {
      const state = read.value;
      if (state?.views.length) {
        this.views = state.views;
        this.activeId = state.views.some((v) => v.id === state.activeId) ? state.activeId : state.views[0].id;
      }
    } else {
      this.readFailed = true;
      console.warn(`[${this.opts.label}] could not load the saved views; changes won't be saved until Grove Bench restarts:`, read.reason);
    }
    this.ready = true;
  }

  /** Anything else to read with the views. Its own failure is its own:
   *  the views still load. */
  protected async loadMore(): Promise<void> {}

  select(id: string): void {
    if (!this.ready) return;
    if (!this.views.some((v) => v.id === id) || id === this.activeId) return;
    this.activeId = id;
    this.persist();
  }

  /** Change the view in use. A change that puts it back as saved drops the
   *  draft, so "Changed" only shows while something differs. */
  edit(change: (view: V) => void): void {
    if (!this.ready) return;
    const id = this.active.id;
    const draft = this.clone(this.active);
    change(draft);
    this.opts.tidy?.(draft);
    const saved = this.views.find((v) => v.id === id);
    if (saved && same(draft, saved)) {
      this.discardDraft(id);
    } else {
      this.drafts = { ...this.drafts, [id]: draft };
    }
  }

  save(): void {
    if (!this.ready) return;
    const draft = this.drafts[this.activeId];
    if (!draft) return;
    this.views = this.views.map((v) => (v.id === draft.id ? this.clone(draft) : v));
    this.discardDraft(draft.id);
    this.persist();
  }

  revert(): void {
    this.discardDraft(this.activeId);
  }

  /** The view in use, changes and all, as a new view (which is then in use);
   *  the one it came from goes back to how it was saved. */
  saveAsNew(name: string): void {
    if (!this.ready) return;
    const from = this.active;
    const view = { ...this.clone(from), id: newViewId(), name: viewName(name, `${from.name} copy`) };
    this.discardDraft(from.id);
    this.views = [...this.views, view];
    this.activeId = view.id;
    this.persist();
  }

  /** A new view from the blank one, which is then in use. */
  create(name: string): void {
    if (!this.ready) return;
    const view = { ...this.opts.blank(), id: newViewId(), name: viewName(name, 'New view') };
    this.views = [...this.views, view];
    this.activeId = view.id;
    this.persist();
  }

  rename(id: string, name: string): void {
    if (!this.ready) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    this.views = this.views.map((v) => (v.id === id ? { ...v, name: viewName(trimmed, v.name) } : v));
    const draft = this.drafts[id];
    if (draft) this.drafts = { ...this.drafts, [id]: { ...draft, name: viewName(trimmed, draft.name) } };
    this.persist();
  }

  /** Delete a view. The last one stays: there is always a view. */
  remove(id: string): void {
    if (!this.ready) return;
    if (this.views.length <= 1 || !this.views.some((v) => v.id === id)) return;
    const index = this.views.findIndex((v) => v.id === id);
    const before = { view: this.views[index], index, draft: this.drafts[id], active: this.activeId === id };
    this.views = this.views.filter((v) => v.id !== id);
    this.discardDraft(id);
    if (this.activeId === id) this.activeId = this.views[Math.min(index, this.views.length - 1)].id;
    this.persist();
    this.removed = { ...before, restoreMore: this.forget(id) };
  }

  /** The view just deleted goes back where it was, unsaved changes and all. */
  undoRemove(): void {
    const gone = this.removed;
    if (!gone || !this.ready) return;
    this.removed = null;
    if (this.views.some((v) => v.id === gone.view.id)) return;
    this.views = [...this.views.slice(0, gone.index), gone.view, ...this.views.slice(gone.index)];
    if (gone.draft) this.drafts = { ...this.drafts, [gone.view.id]: gone.draft };
    if (gone.active) this.activeId = gone.view.id;
    this.persist();
    gone.restoreMore?.();
  }

  /** Anything else kept for a view, dropped when it is deleted. Returns how
   *  to put it back. */
  protected forget(_id: string): (() => void) | undefined {
    return undefined;
  }

  /** Put the starter views back as they came, first, keeping your own. */
  resetStarters(): void {
    if (!this.ready) return;
    const starters = this.opts.starters();
    const ids = new Set(starters.map((v) => v.id));
    for (const id of ids) this.discardDraft(id);
    this.views = [...starters, ...this.views.filter((v) => !ids.has(v.id))];
    this.persist();
  }

  protected discardDraft(id: string): void {
    if (!(id in this.drafts)) return;
    const { [id]: _dropped, ...rest } = this.drafts;
    this.drafts = rest;
  }

  protected persist(): void {
    if (!this.ready || this.readFailed) return;
    this.opts.write({ views: plain(this.views), activeId: this.activeId });
  }

  private clone(v: V): V {
    return structuredClone(plain(v));
  }

  /** Back to a fresh start, for tests. */
  resetForTests(): void {
    this.views = this.opts.starters();
    this.activeId = this.opts.defaultId;
    this.drafts = {};
    this.removed = null;
    this.ready = false;
    this.readFailed = false;
  }
}

/** A plain copy of state. Snapshot<T> is T for these plain objects, but
 *  TypeScript can't see that for a type parameter. */
function plain<T>(value: T): T {
  const copy: unknown = $state.snapshot(value);
  return copy as T;
}

const same = (a: object, b: object) => JSON.stringify($state.snapshot(a)) === JSON.stringify($state.snapshot(b));

function newViewId(): string {
  return `view-${crypto.randomUUID()}`;
}

function viewName(name: string, fallback: string): string {
  return name.trim().slice(0, 80) || fallback;
}
