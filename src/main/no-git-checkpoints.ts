import type { CheckpointManager } from './checkpoints.js';

/** The checkpoint operations a conversation uses. */
export type Checkpoints = Pick<CheckpointManager,
  | 'capture' | 'captureBaseline' | 'markCleared' | 'resume' | 'cleanup' | 'pruneAfter' | 'checkRestore' | 'restore' | 'restoreKept' | 'restoreNoted' | 'unfinishedRestore'
  | 'list' | 'history' | 'diff' | 'files' | 'fileDiff' | 'fileLines'>;

const NO_GIT = 'This project isn\'t a git repository, so there are no checkpoints: files the agent changed can\'t be restored.';

/**
 * Checkpoints for a conversation in a folder that isn't a git repository.
 * Checkpoints are git commits under refs/grove, so there are none: captures
 * do nothing, lists are empty, and restoring files says why it can't.
 */
export const noGitCheckpoints: Checkpoints = {
  capture: async () => false,
  captureBaseline: async () => false,
  markCleared: async () => {},
  resume: async () => {},
  cleanup: async () => {},
  pruneAfter: async () => {},
  checkRestore: async () => { throw new Error(NO_GIT); },
  restore: async () => { throw new Error(NO_GIT); },
  restoreKept: async () => { throw new Error(NO_GIT); },
  restoreNoted: async () => {},
  unfinishedRestore: async () => null,
  list: async () => [],
  history: async () => ({ entries: [], total: { filesChanged: 0, additions: 0, deletions: 0 } }),
  diff: async () => '',
  files: async () => ({ entries: [] }),
  fileDiff: async () => { throw new Error(NO_GIT); },
  fileLines: async () => null,
};
