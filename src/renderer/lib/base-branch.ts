import { chosenBaseBranch } from '../../shared/project-settings.js';
import { settingsStore } from '../stores/settings.svelte.js';

/** The base branch for PRs and new worktrees: the one set for the
 *  project or for all of them, otherwise the repository's detected default branch. */
export async function resolveBaseBranch(repoPath: string): Promise<string> {
  const override = chosenBaseBranch(settingsStore.current, repoPath);
  if (override) return override;
  try {
    const detected = await window.groveBench.getDefaultBranch(repoPath);
    return detected?.trim() || 'main';
  } catch {
    return 'main';
  }
}
