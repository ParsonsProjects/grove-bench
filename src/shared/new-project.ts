/**
 * Adding a project that isn't on this computer yet: the address to clone and
 * the folder's name, checked the same way in the dialog and in main.
 */
import { DEVICE_NAME, FORBIDDEN } from './memory-file.js';

/** Why a new project got no first commit. The dialog shows how to set them. */
export const NO_GIT_IDENTITY = 'Git needs your name and email to make the first commit.';

/** What to clone, and what its folder is called unless the user says. */
export interface CloneAddress {
  url: string;
  name: string;
}

/** GitHub's short form, owner/repo. */
const GITHUB_SHORT = /^[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9_.-]+$/;
/** ssh's short form, git@host:path. The host has two characters or more, so
 *  C:\code isn't one, and doesn't start with a dash, which ssh would read as
 *  an option. */
const SCP = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9.-]+:(?!\/\/)[^\s:]+$/;
/** What a pasted address can be. Not git's `ext::`, which runs a command. */
const SCHEMES = new Set(['https:', 'http:', 'ssh:', 'git:', 'file:']);

/**
 * Read what the user pasted: an address git takes, owner/repo for GitHub, a
 * GitHub or GitLab page of the repository, or a whole `git clone` line.
 * Null when it is none of those.
 */
export function cloneAddress(text: string): CloneAddress | null {
  const given = text.trim().replace(/^git\s+clone\s+/i, '').replace(/^(["'])(.*)\1$/, '$2');
  if (!given || /\s/.test(given)) return null;
  if (GITHUB_SHORT.test(given)) return named(`https://github.com/${withoutGit(given)}.git`);
  // An address copied without its https://
  if (/^(?:www\.)?(?:github|gitlab)\.com\//i.test(given)) return cloneAddress(`https://${given}`);
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(given)) return fromUrl(given);
  return SCP.test(given) ? named(given) : null;
}

function fromUrl(given: string): CloneAddress | null {
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    return null;
  }
  if (!SCHEMES.has(url.protocol) || (url.protocol !== 'file:' && !/^[A-Za-z0-9[]/.test(url.hostname))) return null;
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return named(given);
  // A page of the repository: github.com/owner/repo/pull/12, and on GitLab,
  // where a project can be in groups in groups, …/project/-/issues.
  let path = url.pathname.replace(/\/-\/.*$/, '');
  if (/^(?:www\.)?github\.com$/i.test(url.hostname)) path = path.split('/').slice(0, 3).join('/');
  path = path.replace(/\/+$/, '');
  if (!path) return null;
  const signIn = url.username ? `${url.username}${url.password ? `:${url.password}` : ''}@` : '';
  return named(`${url.protocol}//${signIn}${url.host}${path}`);
}

const withoutGit = (path: string) => path.replace(/\.git$/i, '');

function named(url: string): CloneAddress | null {
  const last = withoutGit(url.replace(/[?#].*$/, '').replace(/\/+$/, '')).split(/[/:\\]/).pop() ?? '';
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch { /* not encoded */ }
  return name ? { url, name } : null;
}

/** Longest name for a project's folder: a path on Windows has 260 characters
 *  in all, and the project's own files need most of them. */
const MAX_NAME_CHARS = 100;

/** Why a new project's folder can't have this name, or null when it can. */
export function folderNameProblem(name: string): string | null {
  if (!name) return 'Give the folder a name.';
  if (/[\\/]/.test(name) || FORBIDDEN.test(name)) return 'A folder name can\'t contain < > : " / \\ | ? * or control characters.';
  if (/[. ]$|^ /.test(name)) return "A folder name can't start with a space, or end with a dot or a space.";
  if (DEVICE_NAME.test(name)) return `Windows doesn't allow the name "${name}".`;
  return name.length > MAX_NAME_CHARS ? `A folder name can be at most ${MAX_NAME_CHARS} characters.` : null;
}

/** How far a clone is, in git's words: "Receiving objects: 45%, 1.20 MiB". */
export interface CloneProgress {
  text: string;
  percent: number;
}

/** The last progress in what git wrote, or null: it rewrites one line in
 *  place, "Receiving objects:  45% (450/1000), 1.20 MiB | 3.00 MiB/s". */
export function cloneProgress(output: string): CloneProgress | null {
  for (const line of output.split(/[\r\n]+/).reverse()) {
    const m = /^(?:remote: )?([^:]+): +(\d{1,3})% \(\d+\/\d+\)(?:, ([\d.]+ [KMGT]?i?B)(?: \| ([\d.]+ [KMGT]?i?B\/s))?)?/.exec(line);
    if (m) return { text: `${m[1]}: ${[`${m[2]}%`, m[3], m[4]].filter(Boolean).join(', ')}`, percent: Number(m[2]) };
  }
  return null;
}
