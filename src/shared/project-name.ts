/**
 * A project's name where it stands beside others: its folder's name, as
 * anywhere, and its parent folder's with it when another one there has the
 * same (work/api and play/api). With that the same too, its whole path.
 */
const parts = (p: string): string[] => p.split(/[/\\]/).filter(Boolean);
/** The last `n` folders of a path, by which two are told apart: in any
 *  letter case, as Windows has them, and so the eye can. */
const end = (p: string, n: number): string => parts(p).slice(-n).join('/');
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** `among`: the paths of the projects listed with it, itself or not. */
export function projectName(repoPath: string, among: readonly string[] = []): string {
  const whole = end(repoPath, Infinity);
  const others = among.filter((p) => !same(end(p, Infinity), whole));
  for (const n of [1, 2]) {
    const name = end(repoPath, n);
    if (name && !others.some((p) => same(end(p, n), name))) return name;
  }
  return repoPath;
}
