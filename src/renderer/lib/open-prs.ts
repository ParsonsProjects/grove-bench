import { errorMessage } from '../../shared/error-message.js';
import type { OpenPrSummary } from '../../shared/types.js';

/** A project's open pull requests, or why they couldn't be read. */
export interface OpenPrs {
  prs: OpenPrSummary[];
  error: string | null;
}

/** Kept for a minute, so that every # typed doesn't ask GitHub again. */
const FRESH_MS = 60_000;
const cache = new Map<string, OpenPrs & { at: number }>();

/** What was last read for a project, however old, to show meanwhile. */
export function knownOpenPrs(repoPath: string): OpenPrs | null {
  return cache.get(repoPath) ?? null;
}

/** A project's open pull requests, read again when the last read is old. */
export async function openPrs(repoPath: string): Promise<OpenPrs> {
  const known = cache.get(repoPath);
  if (known && Date.now() - known.at < FRESH_MS) return known;
  const read = await window.groveBench.listOpenPrs(repoPath).then(
    (prs) => ({ prs, error: null }),
    (e: unknown) => ({ prs: [], error: errorMessage(e) }),
  );
  cache.set(repoPath, { ...read, at: Date.now() });
  return read;
}

export function clearOpenPrsForTests(): void {
  cache.clear();
}
