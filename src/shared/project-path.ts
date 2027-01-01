/** A project's path however it's spelled: letter case and slashes. */
export const repoKey = (repoPath: string) => repoPath.toLowerCase().replace(/[\\/]+/g, '/').replace(/\/$/, '');

export const samePath = (a: string, b: string): boolean => repoKey(a) === repoKey(b);
