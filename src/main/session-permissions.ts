/**
 * Questions a running agent puts to the user: tool permission prompts and
 * MCP elicitations. Each waits in the session's pending map until the user
 * answers, the turn stops, or it times out.
 */
import { randomUUID } from 'node:crypto';
import { DEFAULT_DENY_MESSAGE, PERMISSION_TIMEOUT_MINUTES } from '../shared/types.js';
import type { McpElicitationRequest, McpElicitationResponse, PermissionDecision, StoredFile, StoredImage } from '../shared/types.js';
import { attachedFilesNote } from './adapters/file-attachments.js';
import type { PermissionRequest, PermissionResponse } from './adapters/types.js';
import { imagePath, saveFiles, saveImages } from './attachments.js';
import { isReadOnlyToolCall } from './read-only-tools.js';
import type { Emit, ManagedSession } from './session-types.js';

const PERMISSION_TIMEOUT_MS = PERMISSION_TIMEOUT_MINUTES * 60 * 1000;
const ELICITATION_TIMEOUT_MS = 30 * 60 * 1000;

/** The counter starts again at 0 whenever the conversation's process does
 *  (app restart, wake from sleep), while its history keeps the old ids: the
 *  random part keeps a new id from matching an old question in the thread. */
function newRequestId(kind: 'perm' | 'elicit', session: ManagedSession): string {
  return `${kind}_${session.id}_${++session.permRequestCounter}_${randomUUID().slice(0, 8)}`;
}

/**
 * Decide a tool call the agent asks about. Read-safe mode lets read-only
 * calls scoped to the worktree (file reads, git reads) through, unless an
 * `ask` rule names them; anything else is put to the user, and denied if they
 * don't answer in time.
 */
export function requestPermission(session: ManagedSession, request: PermissionRequest, emit: Emit, signal?: AbortSignal): Promise<PermissionResponse> {
  // Mutating, out-of-worktree, or unrecognized calls fall through to the
  // prompt below. session.permissionMode is read live so mid-query mode
  // switches take effect immediately. (Native auto mode never reaches here
  // for classifier-approved calls; only its escalations do.)
  if (session.permissionMode === 'readSafe' && !request.mustAsk && isReadOnlyToolCall(request.toolName, request.toolInput, session.worktreePath, request.toolView, session.linked.map((l) => l.path))) {
    return Promise.resolve({ behavior: 'allow', updatedInput: request.toolInput });
  }
  const pendingPermissions = session.pendingPermissions;
  const requestId = newRequestId('perm', session);
  return new Promise<PermissionResponse>((resolve) => {
    // The agent stopped waiting (the subagent that asked was stopped): an
    // answer would go nowhere.
    const onAbort = () => {
      const pending = pendingPermissions.get(requestId);
      if (!pending) return;
      pendingPermissions.delete(requestId);
      emit({ type: 'permission_resolved', requestId, toolUseId: request.toolUseId, decision: 'deny' });
      pending.resolve({ behavior: 'deny', message: 'The agent stopped waiting for an answer, so the call did not run.' });
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      pendingPermissions.delete(requestId);
      emit({
        type: 'permission_resolved',
        requestId,
        toolUseId: request.toolUseId,
        decision: 'deny',
        reason: 'timeout',
      });
      resolve({
        behavior: 'deny',
        message: `Nobody answered this permission prompt within ${PERMISSION_TIMEOUT_MINUTES} minutes, so the call did not run. `
          + "The user may be away: don't retry the same call now. Carry on with work that needs no approval, "
          + 'or finish and say what is waiting for their approval.',
      });
    }, PERMISSION_TIMEOUT_MS);

    pendingPermissions.set(requestId, {
      requestId,
      toolName: request.toolName,
      toolUseId: request.toolUseId,
      toolInput: request.toolInput,
      toolCategory: request.toolCategory,
      resolve: (result) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      },
      stopTimeout: () => clearTimeout(timer),
    });
    emit({
      type: 'permission_request',
      toolName: request.toolName,
      toolInput: request.toolInput,
      toolUseId: request.toolUseId,
      requestId,
      decisionReason: request.decisionReason,
      suggestions: request.suggestions,
      isPlanExecution: request.isPlanExecution,
      toolCategory: request.toolCategory,
      ...(request.toolView ? { toolView: request.toolView } : {}),
      planText: request.planText,
    });
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Resolve a pending permission request with the user's answer.
 * Returns true if the permission was found and resolved, false if it was
 * already resolved or no longer exists (e.g. timed out). `attached`: what was
 * saved with a question's answer, and the answer as the agent gets it.
 */
export function respondToPermission(
  session: ManagedSession,
  decision: PermissionDecision,
  attached?: { answer: string; images: StoredImage[]; files: StoredFile[] },
): boolean {
  const pending = session.pendingPermissions.get(decision.requestId);
  if (!pending) return false;

  session.pendingPermissions.delete(decision.requestId);

  const resolvedDecision = (decision.behavior === 'allow' || decision.behavior === 'allowAlways') ? 'allow' : 'deny';

  if (resolvedDecision === 'allow') {
    // For an edit the window switches the thread to Edit mode, which covers
    // the worktree. The tool's name would cover every path: files outside it,
    // git's hooks, the agent's own settings.
    if (decision.behavior === 'allowAlways' && pending.toolCategory !== 'edit') {
      session.alwaysAllowedTools.add(pending.toolName);
    }
    const result: PermissionResponse = {
      behavior: 'allow',
      updatedInput: pending.toolInput,
      ...(decision.updatedPermissions ? { updatedPermissions: decision.updatedPermissions } : {}),
    };
    pending.resolve(result);
  } else {
    pending.resolve({
      behavior: 'deny',
      message: attached?.answer ?? (decision.message || DEFAULT_DENY_MESSAGE),
    });
  }

  // Notify renderer authoritatively. The deny message is the user's reply
  // to a question, so persist it with the event for history replay.
  session.emit?.({
    type: 'permission_resolved',
    requestId: decision.requestId,
    toolUseId: pending.toolUseId,
    decision: resolvedDecision,
    ...(resolvedDecision === 'deny' && decision.message ? { message: decision.message } : {}),
    ...(attached?.images.length ? { images: attached.images } : {}),
    ...(attached?.files.length ? { files: attached.files } : {}),
  });

  return true;
}

/**
 * Answer a question with files attached. An answer is only text, so the agent
 * gets the path of each saved copy, images too: its own tools open them, and
 * reading there doesn't ask (readsAttachedFiles). One that couldn't be saved
 * is said to both sides, as the answer may not make sense without it.
 */
export async function answerWithFiles(session: ManagedSession, decision: PermissionDecision): Promise<boolean> {
  const pending = session.pendingPermissions.get(decision.requestId);
  if (decision.behavior !== 'deny' || !pending) return false;
  pending.stopTimeout();
  const { images = [], files = [] } = decision;
  const [savedImages, savedFiles] = await Promise.all([
    // One by one, to know which of them was saved.
    Promise.all(images.map(async (img) => {
      const stored = (await saveImages(session.id, [img])).at(0);
      const saved = stored && imagePath(session.id, stored.file);
      return saved ? [{ stored, name: img.name, mediaType: img.mediaType, size: Buffer.byteLength(img.data, 'base64'), path: saved.path }] : [];
    })).then((all) => all.flat()),
    saveFiles(session.id, files),
  ]);
  const sent = [...savedImages, ...savedFiles.map(({ stored, path }) => ({ name: stored.name, mediaType: stored.mediaType, size: stored.size, path }))];
  const lost = images.length + files.length - sent.length;
  const left = lost === 1 ? 'An attached file' : `${lost} attached files`;
  const answered = respondToPermission(session, decision, {
    answer: [
      decision.message,
      sent.length > 0 && attachedFilesNote(sent, 'answer'),
      lost > 0 && `${left} could not be saved, so you don't have ${lost === 1 ? 'it' : 'them'}.`,
    ].filter(Boolean).join('\n\n'),
    images: savedImages.map((s) => s.stored),
    files: savedFiles.map((s) => s.stored),
  });
  if (answered && lost > 0) {
    session.emit?.({ type: 'status', level: 'warning', message: `${left} could not be saved, so ${lost === 1 ? 'it was' : 'they were'} left out of your answer. See the log for details.` });
  }
  return answered;
}

/** Deny every permission request still waiting on the user, e.g. when the
 *  turn stops, and tell the renderer each one is settled. `only`: just the
 *  ones for these tool calls. */
export function denyPendingPermissions(session: ManagedSession, message: string, emit: Emit | null, only?: ReadonlySet<string>): void {
  for (const [requestId, pending] of session.pendingPermissions) {
    if (only && !only.has(pending.toolUseId)) continue;
    session.pendingPermissions.delete(requestId);
    pending.resolve({ behavior: 'deny', message });
    emit?.({
      type: 'permission_resolved',
      requestId: pending.requestId,
      toolUseId: pending.toolUseId,
      decision: 'deny',
    });
  }
}

/** Keep only what an MCP elicitation result may carry: a known action and,
 *  when accepting, string, number, boolean or string-list values. Null when
 *  the action is unknown. */
export function sanitizeElicitationResponse(response: unknown): McpElicitationResponse | null {
  const r = response as Partial<McpElicitationResponse> | null;
  if (!r || (r.action !== 'accept' && r.action !== 'decline' && r.action !== 'cancel')) return null;
  if (r.action !== 'accept' || !r.content || typeof r.content !== 'object') return { action: r.action };
  const content: NonNullable<McpElicitationResponse['content']> = {};
  for (const [key, value] of Object.entries(r.content)) {
    const ok = typeof value === 'string' || typeof value === 'boolean'
      || (typeof value === 'number' && Number.isFinite(value))
      || (Array.isArray(value) && value.every((v) => typeof v === 'string'));
    if (ok) content[key] = value;
  }
  return { action: 'accept', content };
}

/** Hold an MCP elicitation until the user answers it in the conversation,
 *  the agent stops waiting (`signal`), or it times out. */
export function awaitElicitation(
  session: ManagedSession,
  request: McpElicitationRequest,
  signal: AbortSignal,
): Promise<McpElicitationResponse> {
  const requestId = newRequestId('elicit', session);
  return new Promise<McpElicitationResponse>((resolve) => {
    const onAbort = () => finish({ action: 'cancel' });
    const timer = setTimeout(onAbort, ELICITATION_TIMEOUT_MS);
    function finish(response: McpElicitationResponse) {
      if (!session.pendingElicitations.delete(requestId)) return;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      session.emit?.({ type: 'elicitation_resolved', requestId, action: response.action });
      resolve(response);
    }
    session.pendingElicitations.set(requestId, { requestId, resolve: finish });
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    session.emit?.({ type: 'elicitation_request', requestId, request });
  });
}

/** Answer a pending MCP elicitation. Returns false when it already
 *  resolved (answered, cancelled or timed out). */
export function respondToElicitation(session: ManagedSession, requestId: string, response: McpElicitationResponse): boolean {
  const pending = session.pendingElicitations.get(requestId);
  const clean = sanitizeElicitationResponse(response);
  if (!pending || !clean) return false;
  pending.resolve(clean);
  return true;
}

/** Cancel every elicitation waiting on the user, e.g. when the turn stops. */
export function cancelElicitations(session: ManagedSession): void {
  for (const pending of [...session.pendingElicitations.values()]) {
    pending.resolve({ action: 'cancel' });
  }
}
