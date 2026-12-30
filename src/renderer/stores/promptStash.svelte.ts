import type { AttachedFile } from '../lib/file-attachments.js';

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
/** The most saved for one thread, in characters. localStorage holds about
 *  5 million for the whole app, and the queue and settings need it too. */
const MAX_SAVED = 2_000_000;

/** Whether a change will outlast a restart: all of it, all but the images and
 *  other files, or none. */
export type Saved = 'all' | 'text' | 'none';

const isEmpty = (p: { text: string; attachments: readonly AttachedFile[] }) => !p.text.trim() && p.attachments.length === 0;

function isStashed(value: unknown): value is StashedPrompt {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return typeof p.id === 'string' && typeof p.text === 'string' && Array.isArray(p.attachments);
}

function load(sessionId: string): StashedPrompt[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_PREFIX + sessionId) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isStashed) : [];
  } catch {
    return [];
  }
}

function persist(sessionId: string, items: StashedPrompt[]): Saved {
  const key = STORAGE_PREFIX + sessionId;
  const write = (list: StashedPrompt[]): boolean => {
    try {
      const json = JSON.stringify(list);
      if (json.length > MAX_SAVED) return false;
      if (list.length === 0) localStorage.removeItem(key);
      else localStorage.setItem(key, json);
      return true;
    } catch {
      return false;
    }
  };
  if (write(items)) return 'all';
  const textOnly = items
    .map((p) => ({ ...p, attachments: p.attachments.filter((a) => a.type === 'text') }))
    .filter((p) => !isEmpty(p));
  if (write(textOnly)) return 'text';
  // The copy saved before would bring back what has been sent since.
  try { localStorage.removeItem(key); } catch { /* nothing more to do */ }
  return 'none';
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
    this.loaded.delete(sessionId);
    const { [sessionId]: _gone, ...rest } = this.bySession;
    this.bySession = rest;
    try {
      localStorage.removeItem(STORAGE_PREFIX + sessionId);
    } catch { /* ignore */ }
  }
}

export const promptStash = new PromptStashStore();
