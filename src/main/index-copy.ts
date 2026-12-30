import * as fs from 'node:fs';

/** Copy a git index, to read or change what is staged without touching the
 *  real one. Throws ENOENT when there is none.
 *
 *  The copy keeps the index's time, a second early so rounding can only make
 *  git check more files. Git re-reads a file changed in the same second as
 *  its index was written ("racily clean") rather than trust its size and
 *  time; timed now, as copyFile leaves it on Linux, the copy hid those, and
 *  an edit of the same size made in the second of a commit was taken for the
 *  committed file. */
export async function copyIndex(from: string, to: string): Promise<void> {
  const { mtimeMs } = await fs.promises.stat(from);
  await fs.promises.copyFile(from, to);
  const earlier = new Date(mtimeMs - 1000);
  await fs.promises.utimes(to, earlier, earlier);
}
