/**
 * Where a project's folder really is. A folder can be a link (a symlink, or
 * a junction on Windows), and Git makes the ones a repository has: so the
 * folders Grove writes in (skills, .claude, the files copied into a new
 * worktree) are followed first. A project's that leads out of the project
 * isn't written in, and two skills folders that are one need no Grove link
 * between them.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Links followed for one path: more than this is a circle. */
const MAX_LINKS = 40;

/** Where a path leads, following every link on the way, also when nothing is
 *  there yet: writing to a link to a missing file makes that file. */
export function realPath(file: string): string {
  let at = path.resolve(file);
  let rest = '';
  for (let links = 0; links <= MAX_LINKS;) {
    try {
      return path.join(fs.realpathSync.native(at), rest);
    } catch { /* it, or what it leads to, isn't there */ }
    let target: string | null = null;
    try {
      target = fs.readlinkSync(at);
    } catch { /* not a link */ }
    const parent = path.dirname(at);
    if (target !== null) {
      links++;
      // From the folder the link is really in, which its `..` start from.
      at = path.resolve(realPath(parent), target);
    } else if (parent === at) {
      break; // a drive that isn't there
    } else {
      rest = path.join(path.basename(at), rest);
      at = parent;
    }
  }
  return path.join(at, rest);
}

/** Whether two paths are one folder, whatever links lead there. */
export function sameFolder(a: string, b: string): boolean {
  return path.relative(realPath(a), realPath(b)) === '';
}

/** Whether a path in `folder` leads out of it through a link. */
export function leadsOutOf(folder: string, file: string): boolean {
  const rel = path.relative(realPath(folder), realPath(file));
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

/** The nearest thing on the way to `dir` that is there and isn't a folder:
 *  a link git checked out as a text file, say. Null when nothing is. */
export function fileInTheWay(dir: string): string | null {
  let at = path.resolve(dir);
  for (;;) {
    try {
      return fs.statSync(at).isDirectory() ? null : at;
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return null;
      at = parent;
    }
  }
}

/** A name to compare one from git with one on disk by: Windows finds a file
 *  whatever the case, and git keeps the case it was committed in. */
export function sameCase(name: string): string {
  return process.platform === 'win32' ? name.toLowerCase() : name;
}
