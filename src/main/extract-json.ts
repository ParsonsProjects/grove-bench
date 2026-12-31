/**
 * Pull the JSON object out of a model response. Models often wrap it in
 * fences, append a sentence after it or explain something first, which can
 * have braces of its own (`import { x }`) or a small object as an example. So
 * this takes the longest complete object that parses. Null when there is
 * none: a reply cut off in the middle has only pieces.
 */
export function extractJsonObject(text: string): string | null {
  let longest: string | null = null;
  // Only where an object with a key can start.
  const start = /\{(?=\s*")/g;
  for (let match = start.exec(text); match; match = start.exec(text)) {
    const end = objectEnd(text, match.index);
    if (end === -1) break;
    const object = text.slice(match.index, end);
    if (object.length > (longest?.length ?? 0) && parses(object)) longest = object;
    start.lastIndex = end;
  }
  return longest;
}

/** Where the object that starts at `start` ends, or -1 when it doesn't.
 *  Tracks strings and escapes, so braces inside strings don't count. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function parses(json: string): boolean {
  try {
    JSON.parse(json);
    return true;
  } catch {
    return false;
  }
}
