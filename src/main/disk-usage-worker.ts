/**
 * The measuring thread: adds up one worktree and ends (disk-usage.ts). A
 * worktree with a node_modules holds 100,000 files or more, which would hold
 * up the main process. Asar support is off, as in remove-tree-worker.ts:
 * Electron's fs would walk into every .asar file as if it were a folder.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { measure, type MeasureRequest } from './disk-usage-walk.js';

(process as { noAsar?: boolean }).noAsar = true;

parentPort?.postMessage(measure(workerData as MeasureRequest));
