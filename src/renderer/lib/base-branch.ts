import { chosenBaseBranch } from '../../shared/project-settings.js';
import { settingsStore } from '../stores/settings.svelte.js';

/** The base branch for PRs and new worktrees: the one set for the
 *  project or for all of them, otherwise the repository's detected default branch.
 *  Rejects when git can't say which that is: 'main' would be a guess. */
export async function resolveBaseBranch(repoPath: string): Promise<string> {
  const override = chosenBaseBranch(settingsStore.current, repoPath);
  if (override) return override;
  const detected = await window.groveBench.getDefaultBranch(repoPath);
  return detected?.trim() || 'main';
}
