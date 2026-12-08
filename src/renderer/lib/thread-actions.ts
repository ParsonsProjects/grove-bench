/**
 * What the window does when a thread's agent asks to change a thread
 * (shared/managed-threads.ts): start one, send it a message, stop its turn,
 * close it, put it to sleep or delete it. Each goes through the code the UI
 * uses for the same thing (startThreadFor, the composer's send, Stop, the
 * sidebar's ✕ and Delete), so the thread shows it as if you had done it.
 * Main has checked who may do what; the checks here are about what the
 * window can see that main can't, such as a message already queued.
 */
import { CONTROL_IDS } from '../../shared/types.js';
import type { ThreadAction, ThreadActionResult } from '../../shared/managed-threads.js';
import { errorMessage } from '../../shared/error-message.js';
import { draftStore } from '../stores/draft.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { agentsStore } from '../stores/agents.svelte.js';
import { interruptTurn } from './interrupt-turn.js';
import { closeThread, deleteThread } from './thread-lifecycle.js';
import { unsavedFileCount } from './unsaved-files.js';
import { stripIpcErrorPrefix } from './mcp-errors.js';

/** How long the delete checks may take, as the Delete dialog's. */
const CHECK_TIMEOUT_MS = 15_000;

type Start = Extract<ThreadAction, { kind: 'start' }>;

function failed(error: string): ThreadActionResult {
  return { ok: false, error };
}

/** The thread's row, while it is open (not closed or deleted). */
function openRow(id: string) {
  const row = store.sessions.find((s) => s.id === id);
  return row && row.status !== 'stopped' ? row : null;
}

async function start(a: Start): Promise<ThreadActionResult> {
  const result = await draftStore.startThreadFor({
    repoPath: a.repoPath,
    text: a.text,
    ...(a.agentId ? { agentId: a.agentId } : {}),
    ...(a.model ? { model: a.model } : {}),
    start: a.start.kind === 'folder' ? { kind: 'folder' } : { kind: 'new', branchName: a.start.branchName ?? '', baseBranch: '' },
    ...(a.mode ? { controls: { [CONTROL_IDS.permissionMode]: a.mode } } : {}),
    // It doesn't take the screen from whatever you are reading.
    focus: false,
    strictAgent: !!a.agentId,
    quiet: true,
    startedBy: a.managerId,
  });
  return 'id' in result ? { ok: true, id: result.id } : failed(`It didn't start: ${result.error}.`);
}

function message(id: string, text: string): ThreadActionResult {
  if (!openRow(id)) return failed(`Thread ${id} isn't open.`);
  // Busy here, or with messages queued: it would wait in the queue, out
  // of order with the ones there, so it isn't sent.
  if (!messageStore.canSendNow(id)) return failed(`Thread ${id} is busy, or has messages waiting to go. Wait for it (thread_wait) and send again.`);
  messageStore.submitMessage(id, { displayText: text, outgoing: text });
  return { ok: true };
}

function stop(id: string): ThreadActionResult {
  if (!openRow(id)) return failed(`Thread ${id} isn't open.`);
  interruptTurn(id);
  return { ok: true };
}

async function sleep(id: string): Promise<ThreadActionResult> {
  if (!openRow(id)) return failed(`Thread ${id} isn't open.`);
  return (await window.groveBench.sleepSession(id))
    ? { ok: true }
    : failed(`Thread ${id} can't sleep now: it is running a turn or a background task, or waiting on the user.`);
}

/** Delete it, keeping its branch, unless its worktree (or a linked
 *  project's) has uncommitted changes, or can't be checked. */
async function remove(id: string): Promise<ThreadActionResult> {
  const row = store.sessions.find((s) => s.id === id);
  if (!row) return failed(`Thread ${id} isn't in the Threads list.`);
  if (!row.direct) {
    const status = await window.groveBench.getGitStatus(id, { timeout: CHECK_TIMEOUT_MS });
    if (status.error) return failed(`Its worktree couldn't be checked for uncommitted changes, so it wasn't deleted: ${status.error}`);
    const unsaved = unsavedFileCount(status.entries, agentsStore.generatedFiles());
    if (unsaved > 0) {
      return failed(`Its worktree has ${unsaved} uncommitted ${unsaved === 1 ? 'file' : 'files'}, which deleting would lose, so it wasn't deleted. `
        + 'Have it commit them, or leave the thread for the user to delete.');
    }
    if (row.linkedRepos?.length) {
      const linked = await window.groveBench.getLinkedStatus(id, { timeout: CHECK_TIMEOUT_MS });
      if (linked.some((l) => !l.missing && (l.uncommitted === null || l.uncommitted > 0))) {
        return failed('A linked project\'s worktree has uncommitted changes, or couldn\'t be checked, so it wasn\'t deleted.');
      }
    }
  }
  await deleteThread(id, false);
  return { ok: true };
}

/** Do what main asks, and say what happened. Never throws. */
export async function runThreadAction(action: ThreadAction): Promise<ThreadActionResult> {
  try {
    switch (action.kind) {
      case 'start': return await start(action);
      case 'message': return message(action.id, action.text);
      case 'stop': return stop(action.id);
      case 'close':
        if (!openRow(action.id)) return failed(`Thread ${action.id} isn't open.`);
        await closeThread(action.id);
        return { ok: true };
      case 'sleep': return await sleep(action.id);
      case 'delete': return await remove(action.id);
    }
  } catch (e) {
    return failed(stripIpcErrorPrefix(errorMessage(e)));
  }
}

let listening = false;

/** Answer main's thread actions, once (App.svelte). */
export function listenForThreadActions(): void {
  if (listening) return;
  listening = true;
  window.groveBench.onThreadAction((requestId, action) => {
    void runThreadAction(action).then((result) => window.groveBench.threadActionDone(requestId, result));
  });
}
