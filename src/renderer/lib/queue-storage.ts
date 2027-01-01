/**
 * Queued messages kept in localStorage, one entry per thread, so a reload,
 * a crash or a restart doesn't lose what the user lined up. A queue that
 * comes back starts paused (see messages.svelte.ts): it waits for Resume
 * rather than firing at a thread the user hasn't looked at yet.
 *
 * Attachments are kept once: a message's images and files are made from its
 * typed attachments (as the message box made them), so only those are
 * saved. Attachments there isn't room for (saved-messages.ts) are left out,
 * and named in `lost`, which the queue shows after a restart. If even the
 * text doesn't fit, the saved copy is removed, so a restart can't bring back
 * messages sent since.
 *
 * A steer in its hold is saved ahead of the queue, and comes back in it.
 *
 * A new thread's first message is kept too, apart until main says the thread
 * is made, and then with the queue until it is in the thread's history:
 * setting the thread up can take minutes, and Grove Bench may close
 * meanwhile. It then comes back first in the thread's queue. What the thread
 * was to be started with is saved along with it while it is apart
 * (draftStore.recoverUnstarted).
 */
import type { QueuedMessage } from '../stores/messages.svelte.js';
import { attachmentPayload, type AttachedFile } from './file-attachments.js';
import { roomForFiles, saveFiles, saveText } from './saved-messages.js';

const PREFIX = 'grove-bench:queue:';
const FIRST_PREFIX = 'grove-bench:first-message:';
const VERSION = 1;

interface SavedQueue {
  v: number;
  items: QueuedMessage[];
  /** With a first message: the rest of the draft it was sent from. */
  setup?: object;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Access can throw where storage is turned off.
    return null;
  }
}

/** Whether a message's images and files come from its typed attachments. */
function madeFromTyped(item: QueuedMessage): boolean {
  return item.typed?.attachments.some((a) => a.type !== 'text') ?? false;
}

/** The message as saved: without the images and files its typed
 *  attachments make. */
function forSaving(item: QueuedMessage): QueuedMessage {
  if (!madeFromTyped(item)) return item;
  const { images: _images, files: _files, ...rest } = item;
  return rest;
}

/** A message without some of its attachments, which it names in `lost`. */
function without(item: QueuedMessage, out: ReadonlySet<AttachedFile>): QueuedMessage {
  const gone = item.typed?.attachments.filter((a) => out.has(a)) ?? [];
  if (gone.length === 0) return item;
  const { images: _images, files: _files, ...rest } = item;
  return {
    ...rest,
    // What is sent leads with the text files.
    outgoing: attachmentPayload(gone).tags.reduce((sent, tag) => sent.replace(tag, () => ''), item.outgoing).trim(),
    typed: { ...item.typed!, attachments: item.typed!.attachments.filter((a) => !out.has(a)) },
    lost: [...(item.lost ?? []), ...gone.map((a) => a.name)],
  };
}

/** A saved message as the queue holds it, its images and files made again. */
function fromSaved({ lost, ...item }: QueuedMessage): QueuedMessage {
  const names = Array.isArray(lost) ? lost.filter((n) => typeof n === 'string') : [];
  return { ...withPayload(item), ...(names.length > 0 ? { lost: names } : {}) };
}

function withPayload(item: QueuedMessage): QueuedMessage {
  if (item.images || item.files || !madeFromTyped(item)) return item;
  const { images, files } = attachmentPayload(item.typed!.attachments);
  return { ...item, ...(images.length > 0 ? { images } : {}), ...(files.length > 0 ? { files } : {}) };
}

/** Whether what waits in a queue will outlast a restart: all of it, all but
 *  some attachments, or nothing. */
export type QueueSaved = 'all' | 'text' | 'none';

/** Save a thread's queue, or forget it when it is empty. */
export function saveQueue(sessionId: string, items: QueuedMessage[]): QueueSaved {
  return save(PREFIX + sessionId, items);
}

/** Keep a new thread's first message, and what the thread starts with, until
 *  main says it is made (forgetFirstMessage). */
export function saveFirstMessage(sessionId: string, item: Omit<QueuedMessage, 'id' | 'first'>, setup?: object): QueueSaved {
  return save(FIRST_PREFIX + sessionId, [{ ...item, id: `first-${sessionId}`, first: true }], setup);
}

/** What saveFirstMessage was given as `setup`. Older versions saved none. */
export function loadFirstSetup(sessionId: string): Record<string, unknown> {
  try {
    const { setup } = JSON.parse(storage()?.getItem(FIRST_PREFIX + sessionId) ?? '{}') as Partial<SavedQueue>;
    return setup && typeof setup === 'object' ? { ...setup } : {};
  } catch {
    return {};
  }
}

/** The thread is made, and in its group: its first message stays. */
export function forgetFirstSetup(sessionId: string): void {
  try {
    const key = FIRST_PREFIX + sessionId;
    const { setup, ...rest } = JSON.parse(storage()?.getItem(key) ?? '{}') as Partial<SavedQueue>;
    if (setup) localStorage.setItem(key, JSON.stringify(rest));
  } catch {
    // It stays, and is looked at again at the next start.
  }
}

function save(key: string, items: QueuedMessage[], setup?: object): QueueSaved {
  if (items.length === 0) {
    forget(key);
    return 'all';
  }
  const store = storage();
  if (!store) return 'none';
  const json = (list: QueuedMessage[]) => JSON.stringify({ v: VERSION, items: list.map(forSaving), setup } satisfies SavedQueue);
  try {
    const attached = items.flatMap((m) => m.typed?.attachments ?? []);
    if (attached.length === 0) {
      if (saveText(key, json(items))) return 'all';
    } else {
      if (saveFiles(key, json(items))) return 'all';
      // Without the largest, then the next, until the rest fits.
      const size = (a: AttachedFile) => (a.type === 'text' ? a.content : a.dataUrl).length;
      let left = attached.reduce((n, a) => n + size(a), 0);
      const room = roomForFiles(key);
      const out = new Set<AttachedFile>();
      for (const a of attached.toSorted((x, y) => size(y) - size(x))) {
        out.add(a);
        left -= size(a);
        const last = out.size === attached.length;
        if (!last && left > room) continue;
        if ((last ? saveText : saveFiles)(key, json(items.map((m) => without(m, out))))) return 'text';
      }
    }
    console.warn(`[queue] no room to save ${key}, so it is kept in memory only`);
  } catch (e) {
    console.warn(`[queue] couldn't save ${key}, so it is kept in memory only:`, e);
  }
  // The copy saved before would come back after a restart, holding messages
  // sent since: better none.
  forget(key);
  return 'none';
}

export function forgetQueue(sessionId: string): void {
  forget(PREFIX + sessionId);
  forgetFirstMessage(sessionId);
}

export function forgetFirstMessage(sessionId: string): void {
  forget(FIRST_PREFIX + sessionId);
}

function forget(key: string): void {
  try {
    storage()?.removeItem(key);
  } catch {
    // Nothing to forget.
  }
}

function isQueuedMessage(value: unknown): value is QueuedMessage {
  if (!value || typeof value !== 'object') return false;
  const m = value as Record<string, unknown>;
  return typeof m.id === 'string' && typeof m.displayText === 'string' && typeof m.outgoing === 'string';
}

/** Every saved queue, by thread, a first message main never had ahead of the
 *  rest. Entries that don't parse are dropped. */
export function loadQueues(): Record<string, QueuedMessage[]> {
  const store = storage();
  const out: Record<string, QueuedMessage[]> = {};
  if (!store) return out;
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    const prefix = [PREFIX, FIRST_PREFIX].find((p) => key?.startsWith(p));
    if (!key || !prefix) continue;
    try {
      const saved = JSON.parse(store.getItem(key) ?? '') as Partial<SavedQueue>;
      if (saved.v !== VERSION || !Array.isArray(saved.items)) continue;
      const items = saved.items.filter(isQueuedMessage).map(fromSaved);
      const id = key.slice(prefix.length);
      if (items.length > 0) out[id] = prefix === FIRST_PREFIX ? [...items, ...(out[id] ?? [])] : [...(out[id] ?? []), ...items];
    } catch {
      // A damaged entry is skipped; the next save replaces it.
    }
  }
  return out;
}
