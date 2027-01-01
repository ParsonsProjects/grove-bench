/**
 * Publishing a project to GitHub: the repository's name, checked the same way
 * in the dialog and in main.
 */

/** What the dialog starts from. */
export interface PublishChoices {
  /** The gh account first, then the organizations it may make one in. */
  accounts: string[];
  /** The branch pushed, which pull requests go into. */
  base: string;
}

export interface PublishOpts {
  /** One of the accounts. */
  owner: string;
  name: string;
  private: boolean;
  description?: string;
}

/** The repository was made. `pushError` is why its first branch isn't there
 *  yet, which can be tried again. */
export interface PublishResult {
  url: string;
  pushError?: string;
}

/** What GitHub allows in a repository's name, and its longest. */
const MAX_REPO_NAME = 100;
const REPO_NAME = /^[A-Za-z0-9._-]+$/;

/** GitHub's longest description. */
export const MAX_DESCRIPTION = 350;

/** A project folder's name as GitHub would have it: it takes anything else
 *  than letters, digits and . _ - as a dash. */
export function repoNameFor(folder: string): string {
  return folder.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').replace(/\.git$/i, '').slice(0, MAX_REPO_NAME);
}

/** Why a repository can't have this name, or null when it can. */
export function repoNameProblem(name: string): string | null {
  if (!name) return 'Give the repository a name.';
  if (!REPO_NAME.test(name)) return 'A repository name can only have letters, digits, and the characters . _ -';
  if (name === '.' || name === '..' || /\.git$/i.test(name)) return `GitHub doesn't allow the name "${name}".`;
  return name.length > MAX_REPO_NAME ? `A repository name can be at most ${MAX_REPO_NAME} characters.` : null;
}
