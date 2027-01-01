/** Rules for memory files that the Memory panel and the main process share. */

/** Characters Windows doesn't allow in a file name. A colon is the worst: it
 *  writes a hidden stream on another file, so the note never shows up. */
// eslint-disable-next-line no-control-regex -- control characters are what it looks for
export const FORBIDDEN = /[<>:"|?*\u0000-\u001f]/;

/** Names Windows keeps for devices, with or without an extension. */
export const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;

/** Longest name for one file or folder. NTFS allows 255; an archived note's
 *  name also carries a timestamp and its folder. */
const MAX_SEGMENT_CHARS = 180;

/**
 * Why a memory file can't have this path, as a sentence for the user or the
 * agent, or null when it can. `relativePath` may use either slash.
 */
export function memoryPathProblem(relativePath: string): string | null {
  const segments = relativePath.split(/[\\/]/).filter((s) => s !== '' && s !== '.');
  for (const [i, segment] of segments.entries()) {
    if (segment === '..') continue; // the containment check answers this one
    if (FORBIDDEN.test(segment)) return 'File names can\'t contain < > : " | ? * or control characters.';
    if (/[. ]$/.test(segment)) return "File and folder names can't end with a dot or a space.";
    if (DEVICE_NAME.test(segment)) return `Windows doesn't allow the name "${segment}".`;
    if (segment.length > MAX_SEGMENT_CHARS) return `File names can be at most ${MAX_SEGMENT_CHARS} characters.`;
    if (i < segments.length - 1 && /\.md$/i.test(segment)) return "A folder's name can't end in .md.";
  }
  return null;
}

/** A memory file's frontmatter: its opening line, the lines between and its
 *  closing line. Windows tools may put a byte order mark first. Only when it
 *  starts with a `key:` line: a file may also open with a rule (---), and
 *  what is between that and the next one is text. */
export const FRONTMATTER = /^(\uFEFF?---(\r?\n))(?=\s*[\w-]+:(?:\s|$))([\s\S]*?)(\r?\n---)(?=[ \t]*(?:\r?\n|$))/;

/** The file with `updatedAt` in its frontmatter set to `now`, added when the
 *  frontmatter has none. A file without frontmatter is returned unchanged. */
export function stampUpdatedAt(content: string, now = new Date()): string {
  const match = content.match(FRONTMATTER);
  if (!match) return content;
  const [whole, open, newline, block, close] = match;
  const line = `updatedAt: "${now.toISOString()}"`;
  const lines = block.split(/\r?\n/);
  const at = lines.findIndex((l) => /^updatedAt:/.test(l));
  if (at === -1) lines.push(line);
  else lines[at] = line;
  return open + lines.join(newline) + close + content.slice(whole.length);
}
