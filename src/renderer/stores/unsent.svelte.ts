import { isAttachedFile, type AttachedFile } from '../lib/file-attachments.js';
import { onRoomNeeded, saveFiles, saveText } from '../lib/saved-messages.js';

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
const LET_GO = "There isn't room any more to save the files here, so they won't be there if Grove Bench closes before you send this. The text will be.";
const NO_ROOM = "There isn't room to save this message, so it will be lost if Grove Bench closes before you send it.";

const isEmpty = (m: Unsent): boolean => !m.text.trim() && m.attachments.length === 0;

const keysWith = (prefix: string): string[] =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => !!k?.startsWith(prefix));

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
  /** What couldn't be saved, by message, for its box to say once it shows
   *  (takeNotice). Said once each, not for every message typed there. */
  notices = $state.raw<Readonly<Record<string, { text: string; isError: boolean }>>>({});
  private said = new Map<string, Set<string>>();

  private waiting = new Map<string, () => Unsent>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The files last written for each message, and whether that was all of
   *  them. If not, all are tried again with the next save. */
  private filesDone = new Map<string, { files: AttachedFile[]; all: boolean }>();

  constructor() {
    // The window closes: a quit, an update, or a reload.
    globalThis.addEventListener?.('pagehide', () => this.flush());
    onRoomNeeded(() => this.dropFiles());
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
    if (localStorage.getItem(key) !== json && !saveText(key, json)) {
      // What was saved of it before stays: better than nothing.
      this.say(id, NO_ROOM, true);
      return;
    }
    this.writeFiles(id, attachments);
  }

  /** Save its files: all of them, or if they are too big the text files. */
  private writeFiles(id: string, files: AttachedFile[]): void {
    const done = this.filesDone.get(id);
    const again = done?.files === files;
    if (again && done.all) return;
    const key = FILES_PREFIX + id;
    // Out first: it would bring back files taken off since.
    if (!again) localStorage.removeItem(key);
    const room = MAX_FILES - keysWith(FILES_PREFIX).reduce((n, k) => n + (k === key ? 0 : localStorage.getItem(k)?.length ?? 0), 0);
    const fits = (list: AttachedFile[]) =>
      list.reduce((n, f) => n + (f.type === 'text' ? f.content : f.dataUrl).length, 0) <= room && saveFiles(key, JSON.stringify(list));
    const all = files.length === 0 || fits(files);
    this.filesDone.set(id, { files, all });
    if (all) {
      // Whatever there was to say no longer holds, and is news if it does again.
      if (files.length > 0) this.said.delete(id);
      this.takeNotice(id);
      return;
    }
    const texts = files.filter((f) => f.type === 'text');
    if (!again && texts.length > 0) fits(texts);
    this.say(id, TOO_BIG, false);
  }

  /** Text needs the room (saved-messages.ts): take out the largest files
   *  saved. They are tried again when their message is next saved. */
  private dropFiles(): boolean {
    try {
      const size = (key: string) => localStorage.getItem(key)?.length ?? 0;
      const [largest] = keysWith(FILES_PREFIX).toSorted((a, b) => size(b) - size(a));
      if (!largest) return false;
      localStorage.removeItem(largest);
      const id = largest.slice(FILES_PREFIX.length);
      this.filesDone.delete(id);
      this.say(id, LET_GO, false);
      return true;
    } catch {
      return false;
    }
  }

  /** What there is to say in a message's box, once. */
  takeNotice(id: string): { text: string; isError: boolean } | undefined {
    const { [id]: notice, ...rest } = this.notices;
    if (notice) this.notices = rest;
    return notice;
  }

  /** Have a message's box say something, once, or each time (`again`). */
  say(id: string, text: string, isError: boolean, again = false): void {
    const said = this.said.get(id) ?? new Set();
    if (said.has(text) && !again) return;
    this.said.set(id, said.add(text));
    this.notices = { ...this.notices, [id]: { text, isError } };
  }
}

export const unsentStore = new UnsentStore();
