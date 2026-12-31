import { isAttachedFile, type AttachedFile } from '../lib/file-attachments.js';
import { saveFiles, saveText } from '../lib/saved-messages.js';

/**
 * Messages put aside in a thread (Alt+S in the message box), to bring back
 * later. Newest first. Kept in localStorage, so a restart doesn't lose them.
 */
export interface StashedPrompt {
  id: string;
  text: string;
  attachments: AttachedFile[];
}

const STORAGE_PREFIX = 'grove-bench:prompt-stash:';
/** In place of a thread's id: what was written in a thread that didn't
 *  start, for the next one the user starts (draftStore). */
export const NEXT_THREAD = 'next-thread';
/** The most saved over all threads, in characters: with images and files,
 *  and with only the text. localStorage holds about 5 million for the whole
 *  app, and a full one loses other things, such as the saved queue. */
const MAX_WITH_FILES = 2_000_000;
const MAX_TEXT = 3_000_000;

/** Whether a thread's list will outlast a restart: all of it, all but some of
 *  its files, or only part of its messages. */
export type Saved = 'all' | 'text' | 'part';

/** What the message box's note button is called, with `count` put aside. */
export function putAsideLabel(count: number): string {
  if (count === 0) return 'Put aside';
  return count === 1 ? '1 message put aside' : `${count} messages put aside`;
}

const isEmpty = (p: { text: string; attachments: readonly AttachedFile[] }) => !p.text.trim() && p.attachments.length === 0;

function isStashed(value: unknown): value is StashedPrompt {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return typeof p.id === 'string' && typeof p.text === 'string' && Array.isArray(p.attachments);
}

function load(sessionId: string): StashedPrompt[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_PREFIX + sessionId) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStashed).map((p) => ({ ...p, attachments: p.attachments.filter(isAttachedFile) }));
  } catch {
    return [];
  }
}

/** How much the other threads' lists take up. */
function savedElsewhere(key: string): number {
  let size = 0;
  for (let i = 0; i < localStorage.length; i++) {
    const other = localStorage.key(i);
    if (other?.startsWith(STORAGE_PREFIX) && other !== key) size += localStorage.getItem(other)?.length ?? 0;
  }
  return size;
}

/** Save a thread's list, leaving out as little as will fit: images and files
 *  first, then text files, then the longest messages. */
function persist(sessionId: string, items: StashedPrompt[]): Saved {
  const key = STORAGE_PREFIX + sessionId;
  try {
    // Out first: it would bring back what has been sent since.
    localStorage.removeItem(key);
    if (items.length === 0) return 'all';
    const elsewhere = savedElsewhere(key);
    const write = (list: StashedPrompt[], max: number): boolean => {
      const json = JSON.stringify(list);
      if (elsewhere + json.length > max) return false;
      return list.some((p) => p.attachments.length > 0) ? saveFiles(key, json) : saveText(key, json);
    };
    const keeping = (keep: (a: AttachedFile) => boolean) => items
      .map((p) => ({ ...p, attachments: p.attachments.filter(keep) }))
      .filter((p) => !isEmpty(p));

    if (write(items, MAX_WITH_FILES)) return 'all';
    if (write(keeping((a) => a.type === 'text'), MAX_TEXT)) return 'text';
    let left = keeping(() => false);
    if (write(left, MAX_TEXT)) return 'text';
    while (left.length > 1) {
      const longest = left.reduce((a, b) => (b.text.length > a.text.length ? b : a));
      left = left.filter((p) => p !== longest);
      if (write(left, MAX_TEXT)) break;
    }
  } catch { /* storage is turned off */ }
  return 'part';
}

let nextId = 1;

class PromptStashStore {
  bySession = $state.raw<Record<string, StashedPrompt[]>>({});
  /** Threads read from storage and not changed yet. Outside the reactive
   *  record, so a read inside a $derived changes no state. */
  private loaded = new Map<string, StashedPrompt[]>();

  list(sessionId: string): StashedPrompt[] {
    const live = this.bySession[sessionId];
    if (live) return live;
    let items = this.loaded.get(sessionId);
    if (!items) {
      items = load(sessionId);
      this.loaded.set(sessionId, items);
    }
    return items;
  }

  private set(sessionId: string, items: StashedPrompt[]): Saved {
    this.bySession = { ...this.bySession, [sessionId]: items };
    return persist(sessionId, items);
  }

  add(sessionId: string, text: string, attachments: AttachedFile[]): Saved {
    return this.set(sessionId, [{ id: `ps-${Date.now()}-${nextId++}`, text, attachments }, ...this.list(sessionId)]);
  }

  /** Take one out to put in the message box. What the box held, if anything,
   *  takes its place. */
  swap(sessionId: string, id: string, box: { text: string; attachments: AttachedFile[] }): { item: StashedPrompt; saved: Saved } | null {
    const items = this.list(sessionId);
    const item = items.find((p) => p.id === id);
    if (!item) return null;
    const held = isEmpty(box) ? [] : [{ ...box, id: `ps-${Date.now()}-${nextId++}` }];
    return { item, saved: this.set(sessionId, items.flatMap((p) => (p.id === id ? held : [p]))) };
  }

  /** What a thread that hasn't started yet took over, by id. */
  private adopted = new Map<string, ReadonlySet<string>>();

  /** Give a new thread what waits for the next one (NEXT_THREAD). It goes
   *  back if the thread is deleted before it has started (settle). */
  adoptNext(sessionId: string): void {
    const items = this.list(NEXT_THREAD);
    if (items.length === 0) return;
    // Out first: the two together may not fit.
    this.clear(NEXT_THREAD);
    this.set(sessionId, items);
    this.adopted.set(sessionId, new Set(items.map((p) => p.id)));
  }

  /** The thread has started: what it took over is its own now. */
  settle(sessionId: string): void {
    this.adopted.delete(sessionId);
  }

  remove(sessionId: string, id: string): void {
    this.set(sessionId, this.list(sessionId).filter((p) => p.id !== id));
  }

  /** Undo a remove: back where it was. */
  restore(sessionId: string, item: StashedPrompt, at: number): void {
    const items = this.list(sessionId);
    if (!items.some((p) => p.id === item.id)) this.set(sessionId, items.toSpliced(at, 0, item));
  }

  /** Forget a deleted thread's, in storage too. */
  clear(sessionId: string): void {
    const adopted = this.adopted.get(sessionId);
    const back = adopted ? this.list(sessionId).filter((p) => adopted.has(p.id)) : [];
    this.adopted.delete(sessionId);
    this.loaded.delete(sessionId);
    const { [sessionId]: _gone, ...rest } = this.bySession;
    this.bySession = rest;
    try {
      localStorage.removeItem(STORAGE_PREFIX + sessionId);
    } catch { /* ignore */ }
    if (back.length > 0) this.set(NEXT_THREAD, [...back, ...this.list(NEXT_THREAD)]);
  }
}

export const promptStash = new PromptStashStore();
