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
 * Returns the ids of the sessions it added. The UI is usable while this runs,
 * so the store can also hold threads the user started meanwhile.
 */
export async function restoreWorktrees(): Promise<Set<string>> {
  const restored = new Set<string>();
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
      for (const wt of worktrees) {
        if (store.sessions.find((s) => s.id === wt.id)) continue;

        const runningSession = runningMap.get(wt.id);
        const isRunning = !!runningSession;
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
        restored.add(wt.id);

        if (isRunning) {
          window.groveBench.resumeSession(wt.id, repo).catch((e: unknown) => {
            store.setError(errorMessage(e));
          });
        }
      }
    } catch (e) {
      console.error(`Failed to restore worktrees for ${repo}:`, e);
    }
  }));
  return restored;
}
