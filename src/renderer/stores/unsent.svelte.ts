import { isAttachedFile, type AttachedFile } from '../lib/file-attachments.js';

/** A message's text and files, not sent yet. */
export interface Unsent {
  text: string;
  attachments: AttachedFile[];
}

/** In place of a thread's id: the new thread's first message. */
export const NEW_THREAD = 'new-thread';
/** What the id starts with for one that couldn't start (draftStore). */
export const REFUSED_THREAD = 'refused-thread:';

/** Whether an id is a new thread's message, not that of a thread's box. */
export const isNewThread = (id: string): boolean => id === NEW_THREAD || id.startsWith(REFUSED_THREAD);

const TEXT_PREFIX = 'grove-bench:unsent:';
const FILES_PREFIX = 'grove-bench:unsent-files:';
const VERSION = 1;
/** The longest a change waits to be written. */
const WRITE_MS = 1000;
/** The most files saved over all messages, in characters. localStorage holds
 *  about 5 million for the whole app, and the queue and the messages put
 *  aside need room too. */
const MAX_FILES = 1_000_000;

const TOO_BIG = "Some files here are too big to save, so they won't be there if Grove Bench closes before you send this. The text will be.";
const NO_ROOM = "There isn't room to save this message, so it will be lost if Grove Bench closes before you send it.";

const isEmpty = (m: Unsent): boolean => !m.text.trim() && m.attachments.length === 0;

const keysWith = (prefix: string): string[] =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => !!k?.startsWith(prefix));

function put(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

const parse = (key: string): unknown => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
};

/**
 * What is typed and attached but not sent, kept in localStorage so that a
 * restart or a crash doesn't lose it: each thread's message box, and the new
 * thread's (NEW_THREAD). The files are apart from the text, which changes
 * with every key: they would be written again each time.
 */
class UnsentStore {
  /** What couldn't be saved, for that message box to say. Said once each,
   *  not for every message. */
  notice = $state.raw<{ id: string; text: string; isError: boolean } | null>(null);
  private said = new Set<string>();

  private waiting = new Map<string, () => Unsent>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The files last written (or found too big) for each message. */
  private filesDone = new Map<string, AttachedFile[]>();

  constructor() {
    // The window closes: a quit, an update, or a reload.
    globalThis.addEventListener?.('pagehide', () => this.flush());
  }

  /** Save a message soon. `read` gives it as it is by then, with anything
   *  else to keep with it. An empty one's copy goes at once, so that a crash
   *  can't bring back a message that was sent. */
  save(id: string, read: () => Unsent): void {
    this.waiting.set(id, read);
    this.timer ??= setTimeout(() => this.flush(), WRITE_MS);
    // Not before the box is done changing: saving a queued message's edit
    // empties it, then puts back what it held.
    queueMicrotask(() => {
      const last = this.waiting.get(id);
      if (last && isEmpty(last())) this.forget(id);
    });
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const waiting = [...this.waiting];
    this.waiting.clear();
    for (const [id, read] of waiting) {
      try {
        this.write(id, read());
      } catch (e) {
        console.warn(`[unsent] couldn't save the message for ${id}:`, e);
      }
    }
  }

  /** Drop a message's copy: it was sent, or its thread deleted. */
  forget(id: string): void {
    this.waiting.delete(id);
    this.filesDone.delete(id);
    try {
      localStorage.removeItem(TEXT_PREFIX + id);
      localStorage.removeItem(FILES_PREFIX + id);
    } catch { /* storage is turned off */ }
  }

  /** A saved message, with what was kept with it, or null. */
  load(id: string): (Unsent & Record<string, unknown>) | null {
    try {
      const saved = parse(TEXT_PREFIX + id);
      if (!saved || typeof saved !== 'object') return null;
      const { v, ...rest } = saved as Record<string, unknown>;
      if (v !== VERSION || typeof rest.text !== 'string') return null;
      const files = parse(FILES_PREFIX + id);
      const message = { ...rest, text: rest.text, attachments: Array.isArray(files) ? files.filter(isAttachedFile) : [] };
      return isEmpty(message) ? null : message;
    } catch {
      return null;
    }
  }

  /** Every thread's saved message, by thread. */
  loadThreads(): Record<string, Unsent> {
    const out: Record<string, Unsent> = {};
    try {
      for (const key of keysWith(TEXT_PREFIX)) {
        const id = key.slice(TEXT_PREFIX.length);
        const message = isNewThread(id) ? null : this.load(id);
        if (message) out[id] = { text: message.text, attachments: message.attachments };
      }
    } catch { /* storage is turned off */ }
    return out;
  }

  /** The ids of the saved messages whose thread couldn't start, oldest first. */
  refusedIds(): string[] {
    try {
      return keysWith(TEXT_PREFIX + REFUSED_THREAD).map((key) => key.slice(TEXT_PREFIX.length)).toSorted();
    } catch {
      return [];
    }
  }

  private write(id: string, message: Unsent): void {
    if (isEmpty(message)) {
      this.forget(id);
      return;
    }
    const { attachments, ...rest } = message;
    const key = TEXT_PREFIX + id;
    const json = JSON.stringify({ v: VERSION, ...rest });
    if (localStorage.getItem(key) !== json && !put(key, json)) {
      // Text matters more than files, whichever message they are with.
      for (const files of keysWith(FILES_PREFIX)) localStorage.removeItem(files);
      if (put(key, json)) this.say(id, TOO_BIG, false);
      else {
        // What was saved of it before stays: better than nothing.
        this.say(id, NO_ROOM, true);
        return;
      }
    }
    this.writeFiles(id, attachments);
  }

  /** Save its files: all of them, or if they are too big the text files. */
  private writeFiles(id: string, files: AttachedFile[]): void {
    if (this.filesDone.get(id) === files) return;
    this.filesDone.set(id, files);
    const key = FILES_PREFIX + id;
    // Out first: it would bring back files taken off since.
    localStorage.removeItem(key);
    if (files.length === 0) return;
    const room = MAX_FILES - keysWith(FILES_PREFIX).reduce((n, k) => n + (localStorage.getItem(k)?.length ?? 0), 0);
    const fits = (list: AttachedFile[]) =>
      list.reduce((n, f) => n + (f.type === 'text' ? f.content : f.dataUrl).length, 0) <= room && put(key, JSON.stringify(list));
    if (fits(files)) return;
    const texts = files.filter((f) => f.type === 'text');
    if (texts.length > 0) fits(texts);
    this.say(id, TOO_BIG, false);
  }

  private say(id: string, text: string, isError: boolean): void {
    if (this.said.has(text)) return;
    this.said.add(text);
    this.notice = { id, text, isError };
  }
}

export const unsentStore = new UnsentStore();
