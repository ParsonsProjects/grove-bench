/**
 * How the messages that haven't gone share localStorage: queues, new threads'
 * first messages, messages put aside and what the message boxes hold. It has
 * about 5 million characters for the whole app, and text matters more than
 * files, whichever message they are with. So files are only saved while room
 * is left for text, and the message boxes' files go when text still finds
 * none.
 */
const CAPACITY = 5 * 1024 * 1024;
const TEXT_ROOM = 1_000_000;

let dropBoxFiles = (): boolean => false;

/** `drop` takes one message box's saved files out (unsentStore). False when
 *  there are none left. */
export function onRoomNeeded(drop: () => boolean): void {
  dropBoxFiles = drop;
}

function put(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Save something without files, making room for it. False if it can't be:
 *  what was saved under `key` before is still there. */
export function saveText(key: string, value: string): boolean {
  while (!put(key, value)) {
    if (!dropBoxFiles()) return false;
  }
  return true;
}

/** The characters something with files may take under `key`. */
export function roomForFiles(key: string): number {
  let used = key.length;
  for (let i = 0; i < localStorage.length; i++) {
    const other = localStorage.key(i);
    if (other !== null && other !== key) used += other.length + (localStorage.getItem(other)?.length ?? 0);
  }
  return CAPACITY - TEXT_ROOM - used;
}

/** Save something with files in it, if there is room. False if not: what was
 *  saved under `key` before is still there. */
export function saveFiles(key: string, value: string): boolean {
  return value.length <= roomForFiles(key) && put(key, value);
}
