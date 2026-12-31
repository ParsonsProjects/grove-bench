/**
 * Adds up what folders take on disk. Kept apart from the measuring thread
 * (disk-usage-worker.ts) and what starts it (disk-usage.ts), so it is tested
 * without a thread. Only Node here: a worker thread has no Electron `app`.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface MeasureRequest {
  root: string;
  /** Folders in it to give apart, as paths from `root`. */
  folders: string[];
}

export interface Measured {
  /** Everything in `root`, `folders` included. */
  bytes: number;
  /** Each of `folders`, in their order. */
  folders: number[];
}

/** The bytes deleting `dir` would free, without the folders in `skip`. Links
 *  aren't followed, and a file with other hard links isn't counted: pnpm's
 *  packages are links into its store, so deleting one frees nothing. */
function sizeOf(dir: string, skip: ReadonlySet<string>): number {
  let bytes = 0;
  const left = [dir];
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(next, { withFileTypes: true });
    } catch {
      continue; // Gone meanwhile, or not ours to read.
    }
    for (const entry of entries) {
      const full = path.join(next, entry.name);
      if (entry.isDirectory()) {
        if (!skip.has(full)) left.push(full);
      } else if (entry.isFile()) {
        try {
          const stat = fs.lstatSync(full);
          if (stat.nlink <= 1) bytes += stat.size;
        } catch { /* gone meanwhile */ }
      }
    }
  }
  return bytes;
}

export function measure({ root, folders }: MeasureRequest): Measured {
  const full = folders.map((f) => path.join(root, f));
  const each = full.map((f) => sizeOf(f, new Set()));
  return { bytes: each.reduce((a, b) => a + b, sizeOf(root, new Set(full))), folders: each };
}
