import { draftStore } from '../stores/draft.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { errorMessage } from '../../shared/error-message.js';
import type { SessionInfo } from '../../shared/types.js';

/** Add a project's threads that aren't listed yet. Returns their ids, and
 *  whether git couldn't be asked about some. */
async function listThreads(repo: string, open: ReadonlySet<string>, runningMap: ReadonlyMap<string, SessionInfo>): Promise<{ added: string[]; incomplete: boolean }> {
  const added: string[] = [];
  const worktrees = await window.groveBench.listWorktrees(repo);
  for (const wt of worktrees) {
    if (store.sessions.find((s) => s.id === wt.id)) continue;

    const runningSession = runningMap.get(wt.id);
    const isRunning = !!runningSession;
    if (!isRunning && open.has(wt.id)) store.deferResume(wt.id);
    store.addSession({
      id: wt.id,
      branch: wt.branch,
      repoPath: repo,
      status: runningSession?.settingUp || runningSession?.status === 'sleeping' ? runningSession.status : isRunning ? 'running' : 'stopped',
      direct: wt.direct,
      ...(wt.noGit ? { noGit: true } : {}),
      // The manifest records each conversation's agent, so stopped ones
      // show the right agent too.
      agentType: runningSession?.agentType ?? wt.agentType,
      // Prefer the running session's name; fall back to the persisted manifest
      // name so stopped sessions also restore their label after restart.
      displayName: runningSession?.displayName ?? wt.displayName ?? null,
      createdAt: wt.createdAt,
      lastActiveAt: wt.lastActiveAt,
      ...(wt.linked?.length ? { linkedRepos: wt.linked.map((l) => l.repoPath) } : {}),
    }, false);
    added.push(wt.id);

    if (runningSession) reattach(runningSession, repo);
  }
  // Their worktrees aren't there yet.
  for (const info of runningMap.values()) {
    if (!info.settingUp || info.repoPath !== repo || store.sessions.some((s) => s.id === info.id)) continue;
    const { id, branch, status, agentType, createdAt, direct } = info;
    store.addSession({
      id, branch, repoPath: repo, status, agentType, createdAt,
      ...(direct ? { direct, ...(store.isFolderProject(repo) ? { noGit: true } : {}) } : {}),
    }, false);
    added.push(id);
    reattach(info, repo);
  }
  return { added, incomplete: worktrees.some((wt) => wt.unchecked) };
}

/** Have main send this window a thread's events again. For one still being
 *  set up, main answers once its agent is there; one whose checks fail is
 *  refused, and its row goes. */
function reattach({ id, settingUp, direct }: SessionInfo, repo: string): void {
  const refused = settingUp ? draftStore.refusedSinceReload(id) : Promise.resolve(false);
  // Its status may have changed before its row was there to take it.
  const settle = (status: 'running' | 'error') => {
    const now = store.sessions.find((s) => s.id === id)?.status;
    if (settingUp && (now === 'starting' || now === 'installing')) store.updateStatus(id, status);
  };
  window.groveBench.resumeSession(id, repo).then(({ branch }) => {
    // Main reads the project folder's branch during the checks.
    if (direct) store.updateBranch(id, branch);
    settle('running');
  }, async (e: unknown) => {
    if (await refused) return;
    settle('error');
    store.setError(errorMessage(e));
  });
}

/**
 * List the threads of a project added while the app runs, as one removed
 * while its folder was gone still has: open or unread as they were, as a
 * restart would bring them back.
 */
export async function restoreAddedProject(repo: string): Promise<void> {
  const { added } = await listThreads(repo, new Set(store.awayOpen), new Map());
  for (const id of added) {
    const session = store.sessions.find((s) => s.id === id);
    if (session && store.awayUnread.includes(id) && store.isOpenTab(session)) store.markNeedsAttention(id);
  }
  store.awayOpen = store.awayOpen.filter((id) => !added.includes(id));
  store.awayUnread = store.awayUnread.filter((id) => !added.includes(id));
}

/**
 * Restore worktree sessions from disk on app startup.
 *
 * IMPORTANT: repos must NEVER be removed during restore. The user explicitly
 * added them — if validation fails (e.g. git not in PATH yet), just skip
 * restoring sessions for that repo. The repo stays in the sidebar so the
 * user can retry or remove it manually.
 *
 * Repos are restored in parallel: each one costs a couple of git subprocess
 * calls, and running them serially made startup scale with repo count.
 *
 * `open` has the threads that were open tabs, as far as they are known when a
 * project's threads are added. They are marked as they are added, so one never
 * looks closed while other projects still load.
 *
 * Returns the ids of the sessions it added that main held as it began. The UI
 * is usable while this runs, so others can be live by the end too: threads the
 * user started or opened meanwhile.
 */
export async function restoreWorktrees(open: ReadonlySet<string> = new Set()): Promise<Set<string>> {
  const live = new Set<string>();
  /** Projects whose threads git couldn't be asked about, and those whose
   *  threads couldn't be read at all. */
  const unchecked: string[] = [];
  const unread: string[] = [];
  const runningSessions = await window.groveBench.listSessions();
  // Sessions main still holds: running, or asleep (open, agent shut down).
  // Starting counts as running: a resumed agent reports in only with its
  // first prompt, and one shown stopped would keep running out of sight,
  // where idle sleep never reaches it.
  const runningMap = new Map(runningSessions
    .filter((s) => s.settingUp || s.status === 'running' || s.status === 'starting' || s.status === 'sleeping')
    .map((s) => [s.id, s]));

  await Promise.all([...store.repos].map(async (repo) => {
    try {
      // A folder project (not a git repository) restores like any other;
      // only a project whose folder is gone is skipped.
      const kind = await window.groveBench.repoKind(repo);
      store.setMissingProject(repo, kind === 'missing');
      if (kind === 'missing') {
        console.warn(`Project folder not found during restore, skipping: ${repo}`);
        return;
      }
      store.setFolderProject(repo, kind === 'folder');
      const { added, incomplete } = await listThreads(repo, open, runningMap);
      if (incomplete) unchecked.push(store.repoDisplayName(repo));
      for (const id of added) if (runningMap.has(id)) live.add(id);
    } catch (e) {
      console.error(`Failed to restore worktrees for ${repo}:`, e);
      unread.push(store.repoDisplayName(repo));
    }
  }));
  const problems = [
    ...(unchecked.length > 0 ? [`Git didn't answer for ${unchecked.join(', ')}, so the threads there are listed as they were last time.`] : []),
    ...(unread.length > 0 ? [`The threads in ${unread.join(', ')} couldn't be loaded. They are kept.`] : []),
  ];
  if (problems.length > 0) store.setError(`${problems.join(' ')} Restart Grove Bench to try again.`);
  return live;
}
