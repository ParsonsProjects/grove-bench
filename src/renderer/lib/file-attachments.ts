import { knownMediaType, worktreeImageType } from '../../shared/attachments.js';
import { buildContentBlock } from '../../shared/prompt-text.js';
import type { FileAttachment, ImageAttachment, ImageMediaType } from '../../shared/types.js';
import { matchesKey } from './keyboard-shortcuts.js';
import type { ChatUserMessage } from '../stores/messages.svelte.js';

// ─── File attachment constants and utilities ───

export const MAX_TEXT_SIZE = 100 * 1024; // 100KB
export const MAX_IMAGE_SIZE = 5 * 1024 * 1024; // 5MB
/** Any other file. It's read into memory and sent to main over IPC, so it's
 *  capped, but well above what text and images are held to. */
export const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25MB
/** All of one message's attachments together: they go to main in one IPC
 *  message, which Chromium caps, and sit in memory until sent. */
export const MAX_TOTAL_SIZE = 50 * 1024 * 1024; // 50MB

export const IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
]);

export const TEXT_EXTENSIONS = new Set([
  // Web
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'svelte', 'vue', 'html', 'htm', 'xhtml',
  'css', 'scss', 'sass', 'less', 'styl', 'astro', 'webmanifest',
  // Templates
  'pug', 'hbs', 'handlebars', 'mustache', 'ejs', 'njk', 'liquid', 'twig', 'jinja', 'j2',
  // Data / config
  'json', 'jsonc', 'json5', 'jsonl', 'ndjson', 'geojson', 'ipynb', 'yaml', 'yml', 'toml', 'xml', 'xsd', 'xsl', 'xslt', 'plist',
  'md', 'mdx', 'txt', 'csv', 'tsv', 'sql', 'graphql', 'gql', 'proto', 'thrift', 'avsc', 'prisma',
  // Infrastructure
  'tf', 'tfvars', 'hcl', 'nix', 'bicep', 'jsonnet', 'libsonnet', 'cue', 'rego', 'bzl', 'bazel',
  // Shell / scripts
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'psm1', 'psd1', 'bat', 'cmd', 'vbs', 'awk',
  // Python
  'py', 'pyi', 'pyx', 'pxd',
  // Ruby
  'rb', 'erb', 'rake', 'gemspec',
  // Go
  'go', 'mod', 'sum',
  // Rust
  'rs',
  // JVM
  'java', 'kt', 'kts', 'groovy', 'gradle',
  // C / C++
  'c', 'cpp', 'cc', 'cxx', 'h', 'hpp', 'hxx',
  // .NET
  'cs', 'fs', 'fsi', 'fsx', 'vb', 'csproj', 'fsproj', 'vbproj', 'vcxproj', 'props', 'targets', 'sln', 'xaml',
  'razor', 'cshtml', 'resx', 'config',
  // Swift / Objective-C
  'swift', 'm', 'mm',
  // PHP
  'php', 'blade.php',
  // Shaders
  'glsl', 'wgsl', 'hlsl', 'vert', 'frag',
  // Other languages
  'r', 'lua', 'pl', 'pm', 'ex', 'exs', 'erl', 'hrl', 'gleam', 'elm', 'hs', 'purs', 'ml', 'mli', 'clj', 'cljs', 'cljc',
  'el', 'lisp', 'scm', 'scala', 'sbt', 'dart', 'zig', 'nim', 'odin', 'v', 'sv', 'svh', 'vhd', 'vhdl', 'cr', 'jl', 'rkt',
  'sol', 'hx', 'tcl', 'vim', 'asm', 'f90', 'pas',
  // Config / misc
  'conf', 'ini', 'cfg', 'env', 'properties',
  'gitignore', 'gitattributes', 'gitmodules', 'mailmap', 'editorconfig', 'prettierrc', 'eslintrc', 'stylelintrc',
  'babelrc', 'browserslistrc', 'npmrc', 'nvmrc', 'htaccess', 'dockerignore', 'dockerfile', 'containerfile',
  'makefile', 'mk', 'mak', 'cmake', 'justfile', 'gemfile', 'rakefile', 'procfile', 'vagrantfile', 'brewfile', 'jenkinsfile',
  'codeowners', 'license',
  'lock', 'log', 'diff', 'patch', 'svg', 'http',
  // Prose / docs
  'rst', 'tex', 'bib', 'org', 'adoc', 'rmd', 'qmd', 'srt', 'vtt',
]);

export type AttachedFile =
  /** `ref`: a thread or pull request, written up as text (prompt-references.ts). */
  | { name: string; content: string; type: 'text'; ref?: string }
  | { name: string; dataUrl: string; type: 'image' }
  /** Any other file: the agent gets it inline where it can take the type (a
   *  small PDF, audio for some agents), otherwise the path of a saved copy. */
  | { name: string; dataUrl: string; mediaType: string; size: number; type: 'file' };

export type AttachmentKind = AttachedFile['type'];

/** Whether something read back from storage is an attachment. */
export function isAttachedFile(value: unknown): value is AttachedFile {
  if (!value || typeof value !== 'object') return false;
  const f = value as Record<string, unknown>;
  if (typeof f.name !== 'string') return false;
  if (f.type === 'text') return typeof f.content === 'string';
  if (typeof f.dataUrl !== 'string') return false;
  return f.type === 'image' || (f.type === 'file' && typeof f.mediaType === 'string' && typeof f.size === 'number');
}

export interface ProcessedFiles {
  files: AttachedFile[];
  skipped: string[];
}

function extensionOf(name: string): string {
  return name.split('.').pop()?.toLowerCase() ?? '';
}

/** Classify a file by its extension and MIME type. Anything that is neither
 *  an image the agent can see nor text is attached as a file. */
export function classifyFile(file: { name: string; type: string }): AttachmentKind {
  if (IMAGE_MIME_TYPES.has(file.type)) return 'image';
  const ext = extensionOf(file.name);
  const nameLC = file.name.toLowerCase();
  if (TEXT_EXTENSIONS.has(ext) || TEXT_EXTENSIONS.has(nameLC) || file.type.startsWith('text/')) return 'text';
  return 'file';
}

/** A file's MIME type: the browser's, or one from its extension for the types
 *  Grove treats specially (shared/attachments.ts). '' when neither knows. */
export function mediaTypeOf(file: { name: string; type: string }): string {
  return file.type || knownMediaType(file.name);
}

/** Validate a file's size given its classification. Returns an error message or null. */
export function validateFileSize(file: { name: string; size: number }, kind: AttachmentKind): string | null {
  if (kind === 'image' && file.size > MAX_IMAGE_SIZE) {
    return `${file.name} (too large, max 5MB)`;
  }
  if (kind === 'text' && file.size > MAX_TEXT_SIZE) {
    return `${file.name} (too large, max 100KB)`;
  }
  if (kind === 'file' && file.size > MAX_FILE_SIZE) {
    return `${file.name} (too large, max 25MB)`;
  }
  return null;
}

/** A file name before its extension, and the extension with its dot. */
function splitExtension(name: string): [base: string, ext: string] {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

/** Make `name` unique against `taken` by appending a counter before the
 *  extension: image.png → image-2.png → image-3.png. A title has none, only
 *  dots of its own. */
export function uniquifyFileName(name: string, taken: Set<string>, { isTitle = false } = {}): string {
  if (!taken.has(name)) return name;
  const [base, ext] = isTitle ? [name, ''] : splitExtension(name);
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The files attached from ones called `name`: that one, and beside it those
 *  uniquifyFileName gave a counter. */
function attachedFrom(name: string, attached: readonly AttachedFile[]): AttachedFile[] {
  if (!attached.some((f) => f.name === name)) return [];
  const [base, ext] = splitExtension(name);
  return attached.filter((f) => f.name === name
    || (f.name.startsWith(`${base}-`) && f.name.endsWith(ext) && /^\d+$/.test(f.name.slice(base.length + 1, f.name.length - ext.length))));
}

export interface ProcessFilesOptions {
  /** Attach a file again that is there already, name and content, under
   *  another name: for a paste, where asking twice means wanting two. */
  renameDuplicates?: boolean;
  /** False when the conversation's agent can't take images: they are
   *  attached as files instead, which it gets by path. */
  allowImages?: boolean;
  /** False where text files can't go inside the text sent (the answer to a
   *  question): they are attached as files too. */
  allowText?: boolean;
}

function readFile(file: File, as: 'text' | 'dataUrl'): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    // A folder dropped in, or a file that went away.
    reader.onerror = () => resolve(null);
    if (as === 'text') reader.readAsText(file);
    else reader.readAsDataURL(file);
  });
}

/**
 * Process a FileList into attached files. Returns a promise because files are read asynchronously.
 * `existing` are those attached already: the same file again is skipped, unless
 * `renameDuplicates` is set. Another by the same name (two folders' index.ts, or a
 * clipboard image, always "image.png") is attached as index-2.ts.
 */
export function processFiles(
  files: FileList | File[],
  existing: AttachedFile[],
  options: ProcessFilesOptions = {},
): Promise<ProcessedFiles> {
  const skipped: string[] = [];
  const reads: Promise<AttachedFile | null>[] = [];
  const takenNames = new Set(existing.map((f) => f.name));
  let total = existing.reduce((sum, f) => sum + attachedSize(f), 0);

  for (const file of Array.from(files)) {
    let kind = classifyFile(file);
    const isText = kind === 'text';
    // Too large to send with the message, or an image the agent can't see:
    // attached as a file, which the agent gets by path.
    if (kind === 'image' && (options.allowImages === false || file.size > MAX_IMAGE_SIZE)) kind = 'file';
    if (kind === 'text' && (options.allowText === false || file.size > MAX_TEXT_SIZE)) kind = 'file';

    const sizeError = validateFileSize(file, kind);
    if (sizeError) {
      skipped.push(sizeError);
      continue;
    }

    const name = uniquifyFileName(file.name, takenNames);
    if (total + file.size > MAX_TOTAL_SIZE) {
      skipped.push(`${file.name} (over the 50MB limit for one message)`);
      continue;
    }
    total += file.size;
    takenNames.add(name);

    // A text file goes by path as text: the OS may call a .ts file a video.
    const mediaType = isText ? (file.type.startsWith('text/') ? file.type : 'text/plain') : mediaTypeOf(file);
    reads.push(readFile(file, kind === 'text' ? 'text' : 'dataUrl').then((read) => {
      if (read === null) {
        skipped.push(`${file.name} (could not be read)`);
        return null;
      }
      if (!options.renameDuplicates && attachedFrom(file.name, existing).some((f) => (f.type === 'text' ? f.content : f.dataUrl) === read)) {
        // The same file again: one is enough.
        return null;
      }
      if (kind === 'text') return { name, content: read, type: 'text' };
      if (kind === 'image') return { name, dataUrl: read, type: 'image' };
      return { name, dataUrl: read, mediaType, size: file.size, type: 'file' };
    }));
  }

  // In the order given, not the one they were read in: "the first is before".
  return Promise.all(reads).then((files) => ({ files: files.filter((f) => f !== null), skipped }));
}

/** What a message's attachments send: text files as content blocks to go
 *  ahead of the message text, images and other files alongside it. */
export function attachmentPayload(attached: AttachedFile[]): {
  tags: string[];
  images: ImageAttachment[];
  files: FileAttachment[];
} {
  const tags: string[] = [];
  const images: ImageAttachment[] = [];
  const files: FileAttachment[] = [];
  for (const f of attached) {
    if (f.type === 'text') {
      tags.push(buildContentBlock('file', f.name, f.content, { attached: true, ref: f.ref }));
    } else if (f.type === 'image') {
      // dataUrl format: "data:image/png;base64,iVBOR..."
      const mediaType = dataUrlMediaType(f.dataUrl) || 'image/png';
      images.push({ data: dataUrlData(f.dataUrl), mediaType: mediaType as ImageMediaType, name: f.name });
    } else {
      files.push({ data: dataUrlData(f.dataUrl), mediaType: f.mediaType, name: f.name });
    }
  }
  return { tags, images, files };
}

/**
 * A sent message's attachments as the prompt box holds them, to attach them
 * again (a rewind puts them back with its text). Saved ones are read back
 * with `read`. One that is gone, or that main never saved, is left out.
 */
export async function reattach(
  msg: Pick<ChatUserMessage, 'files' | 'images' | 'attachments'>,
  read: (file: string) => Promise<string | null>,
): Promise<AttachedFile[]> {
  const readSafely = (file: string) => read(file).catch(() => null);
  const texts: AttachedFile[] = (msg.files ?? []).map((f) => ({ name: f.path, content: f.content, type: 'text', ...(f.ref ? { ref: f.ref } : {}) }));
  const images = await Promise.all((msg.images ?? []).map(async (img): Promise<AttachedFile | null> => {
    if ('dataUrl' in img) return { name: img.name, dataUrl: img.dataUrl, type: 'image' };
    if (!('file' in img)) return null;
    const type = worktreeImageType(img.file);
    const data = type ? await readSafely(img.file) : null;
    return data ? { name: img.name ?? img.file, dataUrl: `data:${type};base64,${data}`, type: 'image' } : null;
  }));
  const others = await Promise.all((msg.attachments ?? []).map(async (f): Promise<AttachedFile | null> => {
    const data = f.file ? await readSafely(f.file) : null;
    if (!data) return null;
    return { name: f.name, dataUrl: `data:${f.mediaType || 'application/octet-stream'};base64,${data}`, mediaType: f.mediaType, size: f.size, type: 'file' };
  }));
  return [...texts, ...images, ...others].filter((f): f is AttachedFile => f !== null);
}

/** About how many bytes an attachment takes, toward MAX_TOTAL_SIZE. */
export function attachedSize(f: AttachedFile): number {
  if (f.type === 'text') return f.content.length;
  if (f.type === 'image') return base64Size(dataUrlData(f.dataUrl));
  return f.size;
}

/** A size for a chip's tooltip: "512 B", "12 KB", "3.4 MB". */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** The size in bytes of base64-encoded data. */
export function base64Size(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}

/** The base64 data of a data: URL (what FileReader.readAsDataURL gives).
 *  '' when it has no data part, as an empty file's may not. */
export function dataUrlData(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  return comma < 0 ? '' : dataUrl.slice(comma + 1);
}

/** The media type of a base64 data URL ("data:image/png;base64,..."), or ''
 *  for anything else. */
export function dataUrlMediaType(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  return (comma > 0 && /^data:([^;,]+);base64$/.exec(dataUrl.slice(0, comma))?.[1]) || '';
}

/**
 * Extract image files from a clipboard paste event's DataTransfer.
 * Returns File objects for any images found.
 */
export function extractClipboardImages(dataTransfer: DataTransfer): File[] {
  const images: File[] = [];
  for (const item of Array.from(dataTransfer.items)) {
    if (item.kind === 'file' && IMAGE_MIME_TYPES.has(item.type)) {
      const file = item.getAsFile();
      if (file) images.push(file);
    }
  }
  return images;
}

/** Text this long, in bytes, attaches as a file when pasted: in the box it
 *  would bury the message. */
export const LONG_PASTE_SIZE = 32 * 1024;

/** By when it was pasted, as in pasted-text-2026-03-04-050607.txt: the Files
 *  tab knows a text file by its name, so two pastes in a thread need two. */
function pastedTextName(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  return `pasted-text-${day}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}.txt`;
}

/** Whether a paste has words of its own beside any image. Cells copied from
 *  Excel, for one, come with a picture of them. An address alone beside an
 *  image's HTML is where the image was copied from. */
function hasWords(data: DataTransfer): boolean {
  const text = data.getData('text/plain').trim();
  return text !== '' && (/\s/.test(text) || !/<img\b/i.test(data.getData('text/html')));
}

/** What a paste attaches: its text when that is long, or its images when it
 *  has no text. None when it pastes into the box as usual, as all text does
 *  with `keepText`. */
export function filesFromPaste(data: DataTransfer | null, { keepText = false } = {}): File[] {
  if (!data) return [];
  if (!hasWords(data)) return extractClipboardImages(data);
  if (keepText) return [];
  const text = data.getData('text/plain');
  // A character is at most 3 bytes: nearly every paste stops here.
  if (text.length * 3 < LONG_PASTE_SIZE) return [];
  const file = new File([text], pastedTextName(new Date()), { type: 'text/plain' });
  return file.size >= LONG_PASTE_SIZE ? [file] : [];
}

/** Ctrl+Shift+V, which pastes text into the box however long it is. The paste
 *  event that follows doesn't say which keys made it. */
export function isPlainPaste(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && matchesKey(e, 'v');
}

/** Said once long text has been attached. */
export function longPasteNote(name: string, into: 'message' | 'answer' = 'message'): string {
  return `Long text attached as ${name}. Ctrl+Shift+V pastes it into the ${into} instead.`;
}
