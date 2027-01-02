import type { LinkedProjectStatus } from '../../shared/types.js';
import { store } from './sessions.svelte.js';

/** How often a watched thread's linked projects are read again, as PR
 *  status is (pr.svelte.ts). */
const POLL_MS = 60_000;

/** Whether the checks before deleting couldn't tell what a linked worktree
 *  holds. One that was deleted holds nothing. */
export const linkUnread = (l: LinkedProjectStatus): boolean =>
  (!l.missing || l.away === true) && (l.uncommitted === null || l.loose === null || l.submoduleCommits === null);

/** Nor whether its branch has commits that would go with it. Main keeps the
 *  branch of a deleted one unless it is merged. */
export const linkBranchUnread = (l: LinkedProjectStatus): boolean => (!l.missing || l.away === true) && l.unmerged === null;

/**
 * The state of each thread's linked projects (git:linkedStatus,
 * docs/linked-projects-plan.md), for the header's list of the thread's
 * projects (ThreadProjects), and which of them Changes and the PR tab show.
 * Their pull requests are prStore's, under a checkout id. Read while the
 * thread's header is up: at once, then every minute, at the end of each
 * turn and when the window comes back into focus.
 */
class LinkedStore {
  private bySession = $state<Record<string, LinkedProjectStatus[]>>({});
  /** Reads under way, so a burst of triggers runs one. */
  private inFlight = new Map<string, Promise<boolean>>();
  /** Reads to start once those end. */
  private next = new Map<string, Promise<boolean>>();

  get(sessionId: string): LinkedProjectStatus[] {
    return this.bySession[sessionId] ?? [];
  }

  /** Files not committed in the thread's linked projects, which the counts
   *  on Changes add to its own. */
  uncommitted(sessionId: string): number {
    return this.get(sessionId).reduce((sum, l) => sum + (l.uncommitted ?? 0), 0);
  }

  /** Bumped when a thread's links change (link, unlink): a read that
   *  started before says nothing about them now. */
  private epochs = new Map<string, number>();

  /** Read the thread's linked projects again. A read that fails keeps what was shown,
   *  and settles with false. One under way may have looked before what this
   *  is asked for changed (a commit, a pull), so another follows it. */
  refresh(sessionId: string): Promise<boolean> {
    const running = this.inFlight.get(sessionId);
    if (!running) return this.read(sessionId);
    let next = this.next.get(sessionId);
    if (!next) {
      next = running.then(() => {
        this.next.delete(sessionId);
        return this.read(sessionId);
      });
      this.next.set(sessionId, next);
    }
    return next;
  }

  /** The read under way, or a new one: for those that only look from time
   *  to time. */
  private read(sessionId: string): Promise<boolean> {
    const running = this.inFlight.get(sessionId);
    if (running) return running;
    const epoch = this.epochs.get(sessionId) ?? 0;
    // Its own entry: a newer read may have taken the slot by the time it ends.
    const mine: { read?: Promise<boolean> } = {};
    const read = mine.read = (async () => {
      try {
        const statuses = await window.groveBench.getLinkedStatus(sessionId);
        if ((this.epochs.get(sessionId) ?? 0) !== epoch) return false;
        this.bySession[sessionId] = statuses;
        this.reconcile(sessionId, statuses);
        return true;
      } catch {
        // Kept: the next poll tries again.
        return false;
      } finally {
        if (this.inFlight.get(sessionId) === mine.read) this.inFlight.delete(sessionId);
      }
    })();
    this.inFlight.set(sessionId, read);
    return read;
  }

  /** The thread's links changed: reads under way are dropped, and the next
   *  starts afresh. */
  private changed(sessionId: string): void {
    this.epochs.set(sessionId, (this.epochs.get(sessionId) ?? 0) + 1);
    this.inFlight.delete(sessionId);
  }

  /**
   * Main's links are what the thread has: one that couldn't be made when it
   * started, or that the sweep dropped, leaves its row (so it can be linked
   * again, and its project removed). Only once the thread is set up and its
   * agent started, as the links made at the start exist by then.
   */
  private reconcile(sessionId: string, statuses: readonly LinkedProjectStatus[]): void {
    const thread = store.sessions.find((s) => s.id === sessionId);
    if (!thread || (thread.status !== 'running' && thread.status !== 'sleeping')) return;
    const now = statuses.map((l) => l.repoPath);
    const had = thread.linkedRepos ?? [];
    if (now.length !== had.length || now.some((r) => !had.includes(r))) store.setLinkedRepos(sessionId, now);
  }

  /** Keep a thread's linked projects read while something shows them.
   *  Returns the stop, for an $effect. */
  watch(sessionId: string): () => void {
    void this.read(sessionId);
    const timer = setInterval(() => void this.read(sessionId), POLL_MS);
    const onFocus = () => void this.read(sessionId);
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }

  /** Drop a deleted thread's state. */
  forget(sessionId: string): void {
    delete this.bySession[sessionId];
    delete this.picked[sessionId];
    if (this.linkDialogFor === sessionId) this.linkDialogFor = null;
  }

  // ── The project on show in Changes and the PR tab ──

  private picked = $state<Record<string, string | null>>({});

  /** The linked project a thread's Changes and PR tabs show, or null for its
   *  own. One choice for both, as going from one to the other is usually
   *  about the same project. */
  shown(sessionId: string): string | null {
    const repo = this.picked[sessionId] ?? null;
    return repo !== null && store.sessions.find((s) => s.id === sessionId)?.linkedRepos?.includes(repo) ? repo : null;
  }

  show(sessionId: string, repo: string | null): void {
    this.picked[sessionId] = repo;
  }

  // ── Linking and unlinking part way through ──

  /** The thread the Add a project dialog is open for
   *  (LinkProjectDialog, mounted in App). */
  linkDialogFor = $state<string | null>(null);

  openLinkDialog(sessionId: string): void {
    this.linkDialogFor = sessionId;
  }

  /** The git projects a thread could also work in: not its own, and not
   *  one it works in already. */
  linkableFor(sessionId: string): string[] {
    const thread = store.sessions.find((s) => s.id === sessionId);
    if (!thread) return [];
    const linked = new Set(thread.linkedRepos ?? []);
    return store.repos.filter((r) => r !== thread.repoPath && !linked.has(r) && !store.isFolderProject(r));
  }

  /** Whether a thread can have a project added now. */
  canLink(sessionId: string): boolean {
    return this.linkableFor(sessionId).length > 0 && this.whyNotLink(sessionId) === null;
  }

  /** Why a thread can't have a project added, or null: it needs a live agent
   *  to tell and a worktree of its own (main refuses the rest too). */
  whyNotLink(sessionId: string): string | null {
    const thread = store.sessions.find((s) => s.id === sessionId);
    if (!thread) return null;
    if (thread.noGit) return "This thread's folder isn't a git repository, so it can't work in other projects";
    if (thread.direct) return "This thread works in its project's own folder. Only one with its own worktree can work in other projects";
    if (thread.status === 'stopped' || thread.status === 'error') return 'Open the thread first';
    return null;
  }

  /** The project being added to each thread, by hand. Setting it up can take
   *  minutes, so the dialog can be closed meanwhile. */
  private linking = $state<Record<string, string>>({});

  linkingIn(sessionId: string): string | null {
    return this.linking[sessionId] ?? null;
  }

  /** Main linked a project to a thread itself: its agent asked. */
  linksChanged(sessionId: string, repos: string[]): void {
    this.changed(sessionId);
    store.setLinkedRepos(sessionId, repos);
    void this.refresh(sessionId);
  }

  /** Have the thread also work in `repoPath` (main makes the worktree and
   *  restarts the agent). Returns main's warning, if any; throws its
   *  refusal. */
  async link(sessionId: string, repoPath: string): Promise<string | undefined> {
    this.linking[sessionId] = repoPath;
    try {
      const { warning } = await window.groveBench.linkProject(sessionId, repoPath);
      const thread = store.sessions.find((s) => s.id === sessionId);
      this.linksChanged(sessionId, [...(thread?.linkedRepos ?? []).filter((r) => r !== repoPath), repoPath]);
      return warning;
    } finally {
      delete this.linking[sessionId];
    }
  }

  /** Stop the thread working in `repoPath`: its worktree goes. Throws
   *  main's refusal, keeping the link. */
  async unlink(sessionId: string, repoPath: string, deleteBranch: boolean): Promise<void> {
    await window.groveBench.unlinkProject(sessionId, repoPath, deleteBranch);
    this.changed(sessionId);
    const thread = store.sessions.find((s) => s.id === sessionId);
    store.setLinkedRepos(sessionId, (thread?.linkedRepos ?? []).filter((r) => r !== repoPath));
    this.bySession[sessionId] = this.get(sessionId).filter((l) => l.repoPath !== repoPath);
    void this.refresh(sessionId);
  }
}

export const linkedStore = new LinkedStore();
