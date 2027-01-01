/**
 * Images shown in the Activity thread: ones the user attached to a message,
 * ones a tool returned (a preview screenshot, an image file the agent read),
 * and copies of ones the agent made in a turn (turn-files.ts). Each conversation keeps its images in its own folder, named by
 * content hash so an image read twice is stored once. Events refer to them by
 * file name (StoredImage) so the event log stays small, and the app window
 * loads them over the grove-attachment scheme.
 *
 * Other files attached to a message (PDFs, audio, anything else) are saved in
 * the same folder the same way (StoredFile), so an agent can be given the
 * path of the saved copy.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, protocol, shell } from 'electron';
import type { AgentEvent, FileAttachment, ImageMediaType, ImageSource, MadeFile, StoredFile, StoredImage } from '../shared/types.js';
import { ATTACHMENT_SCHEME, knownMediaType, worktreeImageType } from '../shared/attachments.js';
import type { AdapterEvent } from './adapters/types.js';
import type { FoundFile } from './turn-files.js';
import { safeFileName, withLockRetry } from './fs-utils.js';
import { logger } from './logger.js';
import { isThreadId } from './session-event-store.js';
import { resolveWorktreeFile, worktreeImageResponse } from './worktree-files.js';

const EXT_BY_TYPE: Record<ImageMediaType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

const TYPE_BY_EXT: Record<string, ImageMediaType> = Object.fromEntries(
  Object.entries(EXT_BY_TYPE).map(([type, ext]) => [ext, type as ImageMediaType]),
);

/** A stored image name: a content hash and a known image extension. Anything
 *  else is refused, so a name from a URL can't reach outside the folder. */
const FILE_RE = /^[0-9a-f]{32}\.(png|jpg|gif|webp)$/;
/** Any stored name, images included: a content hash and the extension the
 *  attached file had, when it had a plain one. */
const STORED_RE = /^[0-9a-f]{32}(?:\.[a-z0-9]{1,10})?$/;
/** A conversation folder being deleted is renamed to this prefix, which no
 *  conversation id can start with. */
const DELETED_PREFIX = '.deleted-';

/** Not under the worktrees folder: its sweep removes folders it doesn't know. */
export const getAttachmentsDir = () => path.join(app.getPath('userData'), 'attachments');

/** A conversation's attachments folder (which may not exist yet), or null
 *  for an id that could be a path. */
export function attachmentsFolder(sessionId: string): string | null {
  return isThreadId(sessionId) ? path.join(getAttachmentsDir(), sessionId) : null;
}

/** The conversation's attachments folder, created if missing. Null if it can't be. */
async function ensureFolder(sessionId: string): Promise<string | null> {
  const folder = attachmentsFolder(sessionId);
  if (!folder) return null;
  try {
    await fs.promises.mkdir(folder, { recursive: true });
    return folder;
  } catch (err) {
    logger.warn(`[attachments] could not create ${folder}:`, err);
    return null;
  }
}

/** Where a stored image is on disk and its type, or null if a name isn't valid. */
export function imagePath(sessionId: string, file: string): { path: string; mediaType: ImageMediaType } | null {
  const folder = attachmentsFolder(sessionId);
  const match = FILE_RE.exec(file);
  if (!folder || !match) return null;
  return { path: path.join(folder, file), mediaType: TYPE_BY_EXT[match[1]] };
}

type ImageInput = { data: string; mediaType: ImageMediaType; name?: string };

/** The content-hash part of an image's stored name (images are small). */
function contentHash(base64: string): string {
  return crypto.createHash('sha256').update(base64).digest('hex').slice(0, 32);
}

/** The content-hash part of a file's stored name. Files can be large, so
 *  this uses SubtleCrypto, which Node runs off the main thread. */
async function fileHash(data: Buffer): Promise<string> {
  const digest = await crypto.webcrypto.subtle.digest('SHA-256', data);
  return Buffer.from(digest).toString('hex').slice(0, 32);
}

/** Whether `file` holds exactly `data`. */
async function sameContent(file: string, data: Buffer): Promise<boolean> {
  try {
    if ((await fs.promises.stat(file)).size !== data.length) return false;
    return (await fs.promises.readFile(file)).equals(data);
  } catch {
    return false;
  }
}

/** Write `data` to `<folder>/<file>` unless the same content is already
 *  there. A copy that changed (the agent edited it) is written over, so a
 *  reattached file is never the edited one. */
async function writeOnce(folder: string, file: string, data: Buffer): Promise<void> {
  const dest = path.join(folder, file);
  if (await sameContent(dest, data)) {
    // Reused: it counts as just saved, so a prune running now keeps it.
    const now = new Date();
    await fs.promises.utimes(dest, now, now).catch(() => {});
    return;
  }
  // Write then rename, so a crash mid-write can't leave a truncated file
  // that every later copy of this content would be skipped in favour of.
  const tmp = `${dest}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(tmp, data);
    // Retries: on Windows a copy open in another app can't be replaced.
    await withLockRetry(() => fs.promises.rename(tmp, dest));
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    // A concurrent save of the same content may have won the rename. A copy
    // that still differs is an error, not a save.
    if (!(await sameContent(dest, data))) throw err;
  }
}

async function saveImage(sessionId: string, folder: string, img: ImageInput): Promise<StoredImage | null> {
  try {
    if (!Object.hasOwn(EXT_BY_TYPE, img.mediaType)) return null;
    const file = `${contentHash(img.data)}.${EXT_BY_TYPE[img.mediaType]}`;
    await writeOnce(folder, file, Buffer.from(img.data, 'base64'));
    return img.name ? { file, name: img.name } : { file };
  } catch (err) {
    logger.warn(`[attachments] could not save image for ${sessionId}:`, err);
    return null;
  }
}

/**
 * Save base64 images to a conversation's attachments folder. An image that
 * can't be saved is logged and left out: the message or tool result still
 * goes through, it just shows without that image.
 */
export async function saveImages(sessionId: string, images: ImageInput[]): Promise<StoredImage[]> {
  const folder = images.length > 0 ? await ensureFolder(sessionId) : null;
  if (!folder) return [];
  const saved = await Promise.all(images.map((img) => saveImage(sessionId, folder, img)));
  return saved.filter((s): s is StoredImage => s !== null);
}

/** The extension a saved file keeps, so the agent's tools (and Explorer) can
 *  tell what it is: the attached name's, when it's plain letters and digits. */
function storedExt(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return /^[a-z0-9]{1,10}$/.test(ext) ? `.${ext}` : '';
}

/** A file attachment as saved: what the event records, where it is, and
 *  its content for agents that take it inline. */
export interface SavedFile {
  stored: StoredFile;
  /** Absolute path of the saved copy. */
  path: string;
  /** base64-encoded content, as attached. */
  data: string;
}

/**
 * Save files attached to a message to the conversation's attachments folder,
 * in order. One that can't be saved is logged and left out, as with images.
 */
export async function saveFiles(sessionId: string, files: FileAttachment[]): Promise<SavedFile[]> {
  const folder = files.length > 0 ? await ensureFolder(sessionId) : null;
  if (!folder) return [];
  const saved = await Promise.all(files.map(async (f): Promise<SavedFile | null> => {
    try {
      if (typeof f.data !== 'string') return null;
      const data = Buffer.from(f.data, 'base64');
      const file = `${await fileHash(data)}${storedExt(f.name)}`;
      await writeOnce(folder, file, data);
      return {
        stored: { file, name: f.name, mediaType: f.mediaType, size: data.length },
        path: path.join(folder, file),
        data: f.data,
      };
    } catch (err) {
      logger.warn(`[attachments] could not save ${f.name} for ${sessionId}:`, err);
      return null;
    }
  }));
  return saved.filter((s): s is SavedFile => s !== null);
}

/** Where a saved attachment is, or null when the name isn't a stored one or
 *  the file is gone. */
function savedFile(sessionId: string, file: string): string | null {
  const folder = attachmentsFolder(sessionId);
  if (!folder || !STORED_RE.test(file)) return null;
  const filePath = path.join(folder, file);
  return fs.existsSync(filePath) ? filePath : null;
}

/** Open a saved file attachment in its default app when it's a PDF or audio,
 *  which open in a viewer. Anything else (an .exe, a script) is only shown in
 *  its folder, so a click in the thread never runs it. False when it isn't there. */
export async function openAttachedFile(sessionId: string, file: string): Promise<boolean> {
  const filePath = savedFile(sessionId, file);
  if (!filePath) return false;
  if (knownMediaType(file) && (await shell.openPath(filePath)) === '') return true;
  shell.showItemInFolder(filePath);
  return true;
}

/** Show a saved file attachment in its folder. False when it isn't there. */
export function showAttachedFileInFolder(sessionId: string, file: string): boolean {
  const filePath = savedFile(sessionId, file);
  if (!filePath) return false;
  shell.showItemInFolder(filePath);
  return true;
}

/** A saved attachment's content, base64-encoded, to attach again (a rewind
 *  puts the message's attachments back in the prompt box). Null when the
 *  name isn't a stored one or the file is gone. */
export async function readAttachedFile(sessionId: string, file: string): Promise<string | null> {
  const folder = attachmentsFolder(sessionId);
  if (!folder || !STORED_RE.test(file)) return null;
  try {
    return (await fs.promises.readFile(path.join(folder, file))).toString('base64');
  } catch {
    return null;
  }
}

/** Save the images a tool returned and pass the tool result on with
 *  references in place of the image data. */
export async function storeToolImages(
  sessionId: string,
  event: Extract<AdapterEvent, { type: 'tool_result' }>,
): Promise<Extract<AgentEvent, { type: 'tool_result' }>> {
  const { imageData, ...rest } = event;
  const images = imageData?.length ? await saveImages(sessionId, imageData) : [];
  return images.length > 0 ? { ...rest, images } : rest;
}

/** The folder of a conversation's checkouts to look for a file in
 *  (folderHolding), if it has one. */
export type WorktreeLookup = (sessionId: string, filePath: string) => string | undefined;

/** How many of a turn's images are copied, and how large each may be. The
 *  rest load from the worktree, as they are now. */
const MADE_IMAGE_COPIES = 12;
const MADE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** The stored-image extension for a file a turn made, when its type is one
 *  the attachments folder keeps (PNG, JPEG, GIF, WebP), else ''. */
function copyableExt(filePath: string): string {
  const mediaType = worktreeImageType(filePath);
  return Object.hasOwn(EXT_BY_TYPE, mediaType) ? EXT_BY_TYPE[mediaType as ImageMediaType] : '';
}

/**
 * The files a turn made, as the files_made event records them: images of a
 * type the attachments folder keeps are copied there, so the thread shows
 * them as they were that turn even once the agent writes them again or the
 * worktree is gone. The copy is named by a hash of its bytes, taken off the
 * main thread (fileHash), so a turn's screenshots don't hold the window up.
 * One that can't be copied is listed without a copy.
 */
export async function storeMadeFiles(sessionId: string, found: readonly FoundFile[]): Promise<MadeFile[]> {
  const toCopy = new Set(found.filter((f) => copyableExt(f.path) && f.size <= MADE_IMAGE_MAX_BYTES).slice(0, MADE_IMAGE_COPIES));
  const folder = toCopy.size > 0 ? await ensureFolder(sessionId) : null;
  return Promise.all(found.map(async (f): Promise<MadeFile> => {
    const made: MadeFile = { path: f.path, kind: f.kind, size: f.size };
    if (!folder || !toCopy.has(f)) return made;
    try {
      const data = await fs.promises.readFile(f.absPath);
      const file = `${await fileHash(data)}.${copyableExt(f.path)}`;
      await writeOnce(folder, file, data);
      return { ...made, image: { file } };
    } catch (err) {
      logger.debug(`[attachments] could not copy ${f.path} for ${sessionId}:`, err);
      return made;
    }
  }));
}

/** The response for a grove-attachment://image/<id>/<file> request, or a
 *  grove-attachment://worktree/<id>/<path> one (an image in the worktree). */
export async function attachmentResponse(url: string, worktreeOf?: WorktreeLookup): Promise<Response> {
  let found: ReturnType<typeof imagePath> = null;
  try {
    const { host, pathname } = new URL(url);
    const [, id, file, ...rest] = pathname.split('/');
    if (host === 'image' && id && file && rest.length === 0) {
      found = imagePath(decodeURIComponent(id), decodeURIComponent(file));
    } else if (host === 'worktree' && id && file && rest.length === 0 && worktreeOf) {
      const filePath = decodeURIComponent(file);
      const worktree = worktreeOf(decodeURIComponent(id), filePath);
      if (worktree) return await worktreeImageResponse(worktree, filePath);
    }
  } catch { /* malformed URL */ }
  if (!found) return new Response(null, { status: 404 });
  try {
    const data = await fs.promises.readFile(found.path);
    // Named by content hash, so a URL's image never changes.
    return new Response(data, {
      headers: { 'Content-Type': found.mediaType, 'Cache-Control': 'max-age=31536000, immutable' },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}

// ─── Download, and Open file location ───

/** An ImageSource as the renderer sent it, checked, or null. The names and
 *  paths in it are checked again where they're used. */
export function parseImageSource(value: unknown): ImageSource | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.kind === 'stored' && typeof v.file === 'string') {
    return typeof v.path === 'string' ? { kind: 'stored', file: v.file, path: v.path } : { kind: 'stored', file: v.file };
  }
  if (v.kind === 'worktree' && typeof v.path === 'string') return { kind: 'worktree', path: v.path };
  if (v.kind === 'inline' && typeof v.data === 'string' && typeof v.mediaType === 'string') {
    return { kind: 'inline', data: v.data, mediaType: v.mediaType };
  }
  return null;
}

/** `file` when it is a file that's there, else null. */
async function existingFile(file: string | null | undefined): Promise<string | null> {
  if (!file) return null;
  try {
    return (await fs.promises.stat(file)).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** The real path of an image in the worktree (as the agent named it), when
 *  it is one, inside the worktree. The real path's type must match, as when
 *  it's served: a link named .png can't reach a .env. */
async function worktreeImage(worktree: string | undefined, filePath: string): Promise<string | null> {
  const type = worktreeImageType(filePath);
  const real = type && worktree ? await resolveWorktreeFile(worktree, filePath) : null;
  return real && worktreeImageType(real) === type ? existingFile(real) : null;
}

/** Where the saved copy of an image just sent is: it was named by its
 *  content (contentHash, a hash of the base64 text). Hashed here with
 *  fileHash, off the main thread, since this one may be a large image. */
async function inlineCopy(sessionId: string, data: string, mediaType: string): Promise<string | null> {
  if (!Object.hasOwn(EXT_BY_TYPE, mediaType)) return null;
  const hash = await fileHash(Buffer.from(data, 'utf8'));
  return imagePath(sessionId, `${hash}.${EXT_BY_TYPE[mediaType as ImageMediaType]}`)?.path ?? null;
}

/**
 * The image's file on disk, or null when it's gone. `prefer` says which to
 * try first for one the agent made, which has both: the saved copy (what the
 * thread shows, so what Download saves) or the agent's own file in the
 * worktree (what Open file location shows, since that's the one to work on).
 */
async function imageFile(
  sessionId: string,
  source: ImageSource,
  worktreeOf: WorktreeLookup,
  prefer: 'copy' | 'original',
): Promise<string | null> {
  switch (source.kind) {
    case 'inline':
      return existingFile(await inlineCopy(sessionId, source.data, source.mediaType));
    case 'worktree':
      return worktreeImage(worktreeOf(sessionId, source.path), source.path);
    case 'stored': {
      const copy = () => existingFile(imagePath(sessionId, source.file)?.path);
      const original = () => (source.path ? worktreeImage(worktreeOf(sessionId, source.path), source.path) : Promise.resolve(null));
      return prefer === 'copy' ? (await copy()) ?? original() : (await original()) ?? copy();
    }
  }
}

/**
 * The file name to save an image under: the last part of `name` (a path, or
 * the name it was attached under), made safe for Windows (safeFileName),
 * ending in `ext`, the image's real type. A name that already ends in one for
 * that type (shot.jpeg for a .jpg) keeps it. With no name left, `fallback`,
 * made safe the same way.
 */
export function downloadName(name: string | undefined, ext: string, fallback: string): string {
  const given = name ?? '';
  let base = given.slice(Math.max(given.lastIndexOf('/'), given.lastIndexOf('\\')) + 1);
  const type = worktreeImageType(`image.${ext}`);
  if (type && worktreeImageType(base) === type) {
    const dot = base.lastIndexOf('.');
    ext = base.slice(dot + 1);
    base = base.slice(0, dot);
  }
  const stem = safeFileName(base, 120, '_') || safeFileName(fallback, 120, '_') || 'image';
  return `${stem}.${ext}`;
}

/** Write a new file in `dir` named `fileName`, or `name (1).png` and so on
 *  when that's taken (as a browser's downloads do). `write` must fail with
 *  EEXIST rather than replace a file. Its full path. */
async function writeNew(dir: string, fileName: string, write: (dest: string) => Promise<void>): Promise<string> {
  const ext = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  for (let n = 0; ; n++) {
    const dest = path.join(dir, n === 0 ? fileName : `${stem} (${n})${ext}`);
    try {
      await write(dest);
      return dest;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 999) throw err;
    }
  }
}

/**
 * Save a copy of an image in the thread to the Downloads folder: the one the
 * thread shows (for one the agent made, the copy taken that turn, else its
 * file as it is now). Named after `name` when there is one. The name it was
 * saved under, or null when the image is gone. Throws when it can't be
 * written (no room, no permission).
 */
export async function downloadImage(
  sessionId: string,
  source: ImageSource,
  name: string | undefined,
  worktreeOf: WorktreeLookup,
): Promise<string | null> {
  let fileName: string;
  let write: (dest: string) => Promise<void>;
  if (source.kind === 'inline') {
    // Just sent: the data is here, whether or not main has saved its copy yet.
    if (!Object.hasOwn(EXT_BY_TYPE, source.mediaType)) return null;
    const data = Buffer.from(source.data, 'base64');
    if (data.length === 0) return null;
    fileName = downloadName(name, EXT_BY_TYPE[source.mediaType as ImageMediaType], 'image');
    write = (dest) => fs.promises.writeFile(dest, data, { flag: 'wx' });
  } else {
    const file = await imageFile(sessionId, source, worktreeOf, 'copy');
    if (!file) return null;
    // With no name (a tool's image), named after the file found, never the
    // name the renderer sent: a saved copy by its hash, else its own name.
    const ext = path.extname(file);
    const own = path.basename(file, ext);
    const fallback = FILE_RE.test(path.basename(file)) ? `image-${own.slice(0, 8)}` : own;
    fileName = downloadName(name, ext.slice(1).toLowerCase(), fallback);
    write = (dest) => fs.promises.copyFile(file, dest, fs.constants.COPYFILE_EXCL);
  }
  const dir = app.getPath('downloads');
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    const saved = await writeNew(dir, fileName, write);
    logger.info(`[attachments] saved an image from ${sessionId} to Downloads`);
    return path.basename(saved);
  } catch (err) {
    logger.warn(`[attachments] could not save an image from ${sessionId} to Downloads:`, err);
    throw err;
  }
}

/** Show an image in the thread in its folder (for one the agent made, its
 *  file in the worktree while it's there). False when it's gone. */
export async function showImageInFolder(sessionId: string, source: ImageSource, worktreeOf: WorktreeLookup): Promise<boolean> {
  const file = await imageFile(sessionId, source, worktreeOf, 'original');
  if (!file) return false;
  shell.showItemInFolder(file);
  return true;
}

/** Must run before the app is ready. */
export function registerAttachmentScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: ATTACHMENT_SCHEME, privileges: { standard: true, secure: true } }]);
}

/** Serve stored images, and images in each conversation's worktree, on the
 *  default session. Preview pages run in their own partitions, so the pages
 *  being previewed can't load them. */
export function handleAttachmentProtocol(worktreeOf: WorktreeLookup): void {
  protocol.handle(ATTACHMENT_SCHEME, (request) => attachmentResponse(request.url, worktreeOf));
}

/** Delete these entries of `folder`, and nothing saved there since. Whether
 *  all of them went. */
function deleteEntries(folder: string, entries: string[]): Promise<boolean> {
  return Promise.all(entries.map((e) => fs.promises.rm(path.join(folder, e), { recursive: true, force: true, maxRetries: 5 }).then(() => true)
    .catch((err) => {
      logger.warn(`[attachments] could not remove ${e} from ${folder}:`, err);
      return false;
    }))).then((gone) => gone.every(Boolean));
}

function deleteFolder(folder: string): Promise<void> {
  // Retries: on Windows a file still open (an image loading) fails with EBUSY.
  return fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 5 })
    .catch((err) => logger.warn(`[attachments] could not remove ${folder}:`, err));
}

/**
 * Delete a conversation's attachments (on delete and /clear). The folder is moved
 * aside at once, so an image saved straight after (the first one after a
 * /clear) lands in a new folder, then deleted in the background so a large
 * folder doesn't hold up the main process. False when some are still there,
 * held open; those moved aside are left to removeDeletedFolders.
 */
export function removeAttachments(sessionId: string): Promise<boolean> {
  const folder = attachmentsFolder(sessionId);
  if (!folder) return Promise.resolve(true);
  const moved = path.join(getAttachmentsDir(), `${DELETED_PREFIX}${crypto.randomUUID()}`);
  try {
    fs.renameSync(folder, moved);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return Promise.resolve(true);
    // Can't be moved (on Windows, a file in it is open: a PDF opened from
    // the thread). Delete what's in it now, and leave anything saved there
    // from here on, which belongs to the next message.
    let entries: string[];
    try {
      entries = fs.readdirSync(folder);
    } catch {
      return Promise.resolve(false);
    }
    return deleteEntries(folder, entries);
  }
  return deleteFolder(moved).then(() => true);
}

/** Finish deletions a quit interrupted. */
export async function removeDeletedFolders(): Promise<void> {
  let entries: string[];
  try {
    entries = await fs.promises.readdir(getAttachmentsDir());
  } catch {
    return;
  }
  await Promise.all(
    entries.filter((e) => e.startsWith(DELETED_PREFIX)).map((e) => deleteFolder(path.join(getAttachmentsDir(), e))),
  );
}

/** File times can trail the clock by a tick (about 16 ms on Windows), so the
 *  cut-off for "saved during the prune" starts a second early. */
const PRUNE_CLOCK_SLACK_MS = 1000;

/** The stored names the events refer to. */
function referencedNames(events: readonly AgentEvent[]): Set<string> {
  const keep = new Set<string>();
  for (const e of events) {
    if ((e.type === 'user_message' || e.type === 'tool_result' || e.type === 'permission_resolved') && e.images) {
      for (const img of e.images) keep.add(img.file);
    }
    if ((e.type === 'user_message' || e.type === 'permission_resolved') && e.files) {
      for (const f of e.files) keep.add(f.file);
    }
    if (e.type === 'files_made') {
      for (const f of e.files) if (f.image) keep.add(f.image.file);
    }
  }
  return keep;
}

/** Delete a conversation's attachments that no event refers to any more,
 *  after a rewind cut the turns that showed them. One saved (or reused)
 *  after the prune started stays: its message may not be in `events` yet,
 *  as with a send straight after a rewind. */
export async function pruneAttachments(sessionId: string, events: readonly AgentEvent[]): Promise<void> {
  const folder = attachmentsFolder(sessionId);
  if (!folder) return;
  const startedAt = Date.now() - PRUNE_CLOCK_SLACK_MS;
  let files: string[];
  try {
    files = await fs.promises.readdir(folder);
  } catch {
    return;
  }
  // Read after the listing, so a message added to `events` meanwhile counts.
  const keep = referencedNames(events);
  await Promise.all(files.filter((f) => STORED_RE.test(f) && !keep.has(f)).map(async (f) => {
    const filePath = path.join(folder, f);
    try {
      if ((await fs.promises.stat(filePath)).mtimeMs >= startedAt) return;
      await fs.promises.rm(filePath, { force: true, maxRetries: 3 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn(`[attachments] could not remove ${f} for ${sessionId}:`, err);
    }
  }));
}
