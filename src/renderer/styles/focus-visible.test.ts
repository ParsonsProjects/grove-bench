import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * A keyboard user finds their place by the focus mark alone. jsdom draws
 * nothing, so these read the source for the ways it has gone missing before.
 */
const RENDERER = path.resolve(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.(svelte|ts)$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
  });
}

/** Lines of the app's source that `bad` picks out, as file:line. */
function linesWhere(bad: (line: string) => boolean): string[] {
  return sourceFiles(RENDERER).flatMap((file) =>
    readFileSync(file, 'utf8').split(/\r?\n/).flatMap((line, i) =>
      (bad(line) ? [`${path.relative(RENDERER, file).replace(/\\/g, '/')}:${i + 1}`] : [])));
}

describe('focus marks', () => {
  it('are drawn at full strength: at half, the ring is under 3:1 in both themes', () => {
    expect(linesWhere((l) => /\b(?:focus|focus-visible|focus-within):(?:ring|border|outline)-(?:ring|primary|destructive)\/\d/.test(l))).toEqual([]);
    expect(readFileSync(path.join(__dirname, 'globals.css'), 'utf8')).not.toMatch(/outline-ring\/\d/);
  });

  it('show on controls that are hidden until hovered', () => {
    expect(linesWhere((l) => /\bopacity-0\b/.test(l) && /hover(?:\/[\w-]+)?:opacity-/.test(l)
      && !/focus(?:-visible|-within)?(?:\]\/[\w-]+|\/[\w-]+|\])?:opacity-/.test(l))).toEqual([]);
  });

  it('survive a Windows contrast theme, which drops the ring (a box shadow)', () => {
    expect(readFileSync(path.join(__dirname, 'globals.css'), 'utf8')).toMatch(/@media \(forced-colors: active\) \{\s*:focus-visible \{\s*outline: 2px solid Highlight !important/);
  });
});
