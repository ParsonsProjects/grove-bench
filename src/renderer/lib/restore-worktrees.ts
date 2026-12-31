import { store } from '../stores/sessions.svelte.js';
import { errorMessage } from '../../shared/error-message.js';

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
    .filter((s) => s.status === 'running' || s.status === 'starting' || s.status === 'sleeping')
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
      const worktrees = await window.groveBench.listWorktrees(repo);
      if (worktrees.some((wt) => wt.unchecked)) unchecked.push(store.repoDisplayName(repo));
      for (const wt of worktrees) {
        if (store.sessions.find((s) => s.id === wt.id)) continue;

        const runningSession = runningMap.get(wt.id);
        const isRunning = !!runningSession;
        if (!isRunning && open.has(wt.id)) store.deferResume(wt.id);
        store.addSession({
          id: wt.id,
          branch: wt.branch,
          repoPath: repo,
          status: runningSession?.status === 'sleeping' ? 'sleeping' : isRunning ? 'running' : 'stopped',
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

        if (isRunning) {
          live.add(wt.id);
          window.groveBench.resumeSession(wt.id, repo).catch((e: unknown) => {
            store.setError(errorMessage(e));
          });
        }
      }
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
