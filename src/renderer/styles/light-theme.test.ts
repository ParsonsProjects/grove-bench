import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const RENDERER = path.resolve(__dirname, '..');
// CI's Windows checkout can give the file CRLF line endings
const css = readFileSync(path.join(__dirname, 'globals.css'), 'utf8').replace(/\r\n/g, '\n');

/** The `:root` variables the light theme sets. */
function lightVars(): Map<string, string> {
  const start = css.indexOf('@media (prefers-color-scheme: light) {\n  :root {');
  expect(start).toBeGreaterThan(-1);
  const block = css.slice(start, css.indexOf('\n  }\n', start));
  return new Map([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.(svelte|ts)$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
  });
}

const HUES = 'red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
/** Shades that read on both backgrounds and need no light override. */
const BOTH = new Set(['600', '700', '800']);

/** A #rrggbb or oklch() colour as linear sRGB. */
function linearRgb(colour: string): number[] {
  const hex = colour.match(/^#([0-9a-f]{6})$/i);
  const ok = colour.match(/^oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)$/);
  if (hex) {
    return [0, 2, 4].map((i) => {
      const c = parseInt(hex[1].slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
  }
  if (ok) {
    // OKLCH to linear sRGB (Björn Ottosson's OKLab matrices)
    const L = Number(ok[1]) / 100, C = Number(ok[2]), h = (Number(ok[3]) * Math.PI) / 180;
    const a = C * Math.cos(h), b = C * Math.sin(h);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ].map((v) => Math.min(1, Math.max(0, v)));
  }
  throw new Error(`Can't read colour ${colour}`);
}

/** WCAG relative luminance of a #rrggbb or oklch() colour, or of linear sRGB. */
function luminance(colour: string | number[]): number {
  const rgb = typeof colour === 'string' ? linearRgb(colour) : colour;
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

/** `top` at `alpha` over `base`, blended in gamma-encoded sRGB as browsers
 *  do, as linear sRGB. */
function over(base: string | number[], top: string, alpha: number): number[] {
  const encode = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [b, t] = [(typeof base === 'string' ? linearRgb(base) : base).map(encode), linearRgb(top).map(encode)];
  return b.map((c, i) => decode(c * (1 - alpha) + t[i] * alpha));
}

function contrast(a: string | number[], b: string | number[]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('light theme', () => {
  it('has a light shade for every Tailwind palette colour the app uses', () => {
    const vars = lightVars();
    const pattern = new RegExp(`\\b[a-z]+(?:-[a-z]+)*-(${HUES})-(\\d{2,3})\\b`, 'g');
    const missing = new Set<string>();
    for (const file of sourceFiles(RENDERER)) {
      for (const m of readFileSync(file, 'utf8').matchAll(pattern)) {
        const name = `--color-${m[1]}-${m[2]}`;
        if (!BOTH.has(m[2]) && !vars.has(name)) missing.add(`${name} (${path.relative(RENDERER, file)})`);
      }
    }
    // Add these to the light block in globals.css (see the comment there)
    expect([...missing]).toEqual([]);
  });

  it('uses only the palette hues the brand gives a meaning', () => {
    // BRAND.md: red fails, amber needs you, yellow and purple and cyan are
    // categories, green acts or is done, blue is in progress or leaves the
    // app. Orange, teal and violet were merged into these; a new hue needs a
    // meaning of its own first.
    const allowed = new Set(['red', 'amber', 'yellow', 'green', 'cyan', 'blue', 'purple']);
    const pattern = new RegExp(`\\b[a-z]+(?:-[a-z]+)*-(${HUES})-\\d{2,3}\\b`, 'g');
    const strays = new Set<string>();
    for (const file of sourceFiles(RENDERER)) {
      for (const m of readFileSync(file, 'utf8').matchAll(pattern)) {
        if (!allowed.has(m[1])) strays.add(`${m[0]} (${path.relative(RENDERER, file)})`);
      }
    }
    expect([...strays]).toEqual([]);
  });

  it('keeps text colours at 4.5:1 on the light panels', () => {
    const vars = lightVars();
    const panel = vars.get('--card')!;
    const text = [...vars.keys()].filter((k) => /^--color-[a-z]+-(400|500)$/.test(k));
    text.push('--foreground', '--body-foreground', '--muted-foreground', '--primary', '--destructive', '--link', '--quote-foreground', '--ok',
      '--status-working', '--status-attention', '--status-unread', '--status-error');
    for (const name of text) {
      expect({ name, ok: contrast(vars.get(name)!, panel) >= 4.5 }).toEqual({ name, ok: true });
    }
    // Muted text also sits on the muted background
    expect(contrast(vars.get('--muted-foreground')!, vars.get('--muted')!)).toBeGreaterThanOrEqual(4.5);
    // The line under a thread's name wears its status, on the selected row too
    for (const name of ['--status-working', '--status-attention', '--status-unread', '--status-error']) {
      expect({ name, ok: contrast(vars.get(name)!, vars.get('--sidebar-accent')!) >= 4.5 }).toEqual({ name, ok: true });
    }
    // The amber lozenge's text is on its own tint, darker on hover
    const amber = vars.get('--status-attention')!;
    const lozenge = readFileSync(path.join(RENDERER, 'lib/lozenge.ts'), 'utf8');
    const tints = [...lozenge.matchAll(/bg-status-attention\/(\d+)/g)].map((m) => Number(m[1]));
    expect(tints).toHaveLength(2);
    for (const tint of tints) {
      expect({ tint, ok: contrast(amber, over(panel, amber, tint / 100)) >= 4.5 }).toEqual({ tint, ok: true });
    }
  });

  it('keeps the palette at 4.5:1 on a selected or hovered row and on its own tint', () => {
    const vars = lightVars();
    const panel = vars.get('--card')!;
    for (const name of [...vars.keys()].filter((k) => /^--color-[a-z]+-(400|500)$/.test(k))) {
      const colour = vars.get(name)!;
      for (const [on, bg] of [['selected', vars.get('--sidebar-accent')!], ['accent', vars.get('--accent')!], ['tint', over(panel, colour, 0.1)]] as const) {
        expect({ name, on, ok: contrast(colour, bg) >= 4.5 }).toEqual({ name, on, ok: true });
      }
    }
    // Text at part strength: the soft control tone, on the picked row too, and
    // the line that shows a diff's hidden lines.
    const soft = readFileSync(path.join(RENDERER, 'lib/control-tones.ts'), 'utf8').match(/text-(purple-\d+)\/(\d+)/)!;
    for (const bg of [0, 0.5].map((alpha) => over(panel, vars.get('--accent')!, alpha))) {
      expect(contrast(over(bg, vars.get(`--color-${soft[1]}`)!, Number(soft[2]) / 100), bg)).toBeGreaterThanOrEqual(4.5);
    }
    const hidden = readFileSync(path.join(RENDERER, 'components/DiffView.svelte'), 'utf8').match(/text-(cyan-\d+)\/(\d+) bg-(cyan-\d+)\/(\d+)/)!;
    const bar = over(panel, vars.get(`--color-${hidden[3]}`)!, Number(hidden[4]) / 100);
    expect(contrast(over(bar, vars.get(`--color-${hidden[1]}`)!, Number(hidden[2]) / 100), bar)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the focus ring at 3:1 on every background, in both themes', () => {
    const dark = css.slice(css.indexOf(':root {'), css.indexOf('@media (prefers-color-scheme: light)'));
    const darkVars = new Map([...dark.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]));
    for (const [theme, vars] of [['dark', darkVars], ['light', lightVars()]] as const) {
      for (const on of ['--background', '--card', '--popover', '--sidebar', '--accent']) {
        expect({ theme, on, ok: contrast(vars.get('--ring')!, vars.get(on)!) >= 3 }).toEqual({ theme, on, ok: true });
      }
    }
  });

  it("keeps each Notice tone's title at 4.5:1 on its own tinted background", () => {
    const vars = lightVars();
    const colour = (name: string) => vars.get(/-\d+$/.test(name) ? `--color-${name}` : `--${name}`)!;
    const source = readFileSync(path.join(RENDERER, 'lib/components/ui/notice/variants.ts'), 'utf8');
    const tones = [...source.matchAll(/(\w+): \{ root: "[^"]*\bbg-([a-z]+(?:-[a-z]+)*?(?:-\d+)?)\/(\d+)[^"]*", title: "text-([a-z]+-\d+)" \}/g)];
    expect(tones.map((m) => m[1])).toEqual(['info', 'success', 'warning', 'danger']);
    for (const [, tone, bg, alpha, title] of tones) {
      const tint = over(vars.get('--card')!, colour(bg), Number(alpha) / 100);
      expect({ tone, ok: contrast(colour(title), tint) >= 4.5 }).toEqual({ tone, ok: true });
    }
  });
});

describe('code colours', () => {
  const ROOT = path.resolve(RENDERER, '../..');
  const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const tailwind = read('node_modules/tailwindcss/theme.css');
  const diffView = read('src/renderer/components/DiffView.svelte');

  /** What each `.hljs-*` selector and `.diff-add`/`.diff-del` sets, in order. */
  function rulesIn(source: string): Map<string, { color?: string; mark?: string }> {
    const out = new Map<string, { color?: string; mark?: string }>();
    for (const [, selectors, body] of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const color = body.match(/(?:^|[\s;])color:\s*(#[0-9a-f]{6})/)?.[1];
      const mark = body.match(/--hl-mark:\s*(#[0-9a-f]{6}|initial)/)?.[1];
      for (const selector of selectors.split(',').map((x) => x.trim())) {
        if (!/^\.(hljs-|diff-(add|del)$)/.test(selector)) continue;
        out.set(selector, { ...out.get(selector), ...(color ? { color } : {}), ...(mark ? { mark } : {}) });
      }
    }
    return out;
  }

  /** globals.css's own code rules for a theme: those for both, then its own. */
  function ours(theme: string): string {
    const start = css.indexOf('/* Code colours the two GitHub themes');
    const part = css.slice(start, css.indexOf('@layer base', start)).replace(/\/\*[\s\S]*?\*\//g, '');
    const both = part.slice(0, part.indexOf('@media'));
    const from = part.indexOf('{', part.indexOf(`@media (prefers-color-scheme: ${theme})`)) + 1;
    return both + part.slice(from, part.indexOf('\n}', from));
  }

  for (const theme of ['light', 'dark']) {
    it(`are 4.5:1 on panels, on added and removed lines and on the words that changed (${theme})`, () => {
      const vars = theme === 'light' ? lightVars() : new Map([...css.slice(css.indexOf(':root {'), css.indexOf('@media (prefers-color-scheme: light)')).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
      const palette = (name: string) => vars.get(`--color-${name}`) ?? tailwind.match(new RegExp(`--color-${name}:\\s*([^;]+);`))![1];
      const rules = rulesIn(read(`node_modules/highlight.js/styles/github${theme === 'light' ? '' : '-dark'}.css`) + ours(theme));
      const colours = [...rules].filter(([selector, r]) => r.color && selector.startsWith('.hljs-'));
      expect(colours.length).toBeGreaterThan(20);

      const weak: string[] = [];
      const check = (what: string, colour: string, on: string | number[]) => {
        const ratio = contrast(colour, on);
        if (ratio < 4.5) weak.push(`${what} ${colour} ${ratio.toFixed(2)}`);
      };
      for (const base of [vars.get('--background')!, vars.get('--card')!]) {
        for (const [selector, { color }] of colours) check(selector, color!, base);
        for (const side of ['add', 'del']) {
          const [, tint, alpha, text] = diffView.match(new RegExp(`class="group/line relative flex bg-([a-z]+-950)/(\\d+) text-([a-z]+-\\d+) [^"]*diff-${side}`))!;
          const line = over(base, palette(tint), Number(alpha) / 100);
          const [, r, g, b, strength] = diffView.match(new RegExp(`\\.diff-${side} [^{]*\\{ background-color: rgb\\((\\d+) (\\d+) (\\d+) / ([\\d.]+)\\)`))!;
          const word = over(line, `#${[r, g, b].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`, Number(strength));
          const sign = diffView.match(new RegExp(`diff-${side} [\\s\\S]*?text-([a-z]+-\\d+) select-none`))![1];
          check(`${side} sign`, palette(sign), line);
          check(`${side} text`, palette(text), line);
          check(`${side} text, changed`, rules.get(`.diff-${side}`)?.mark ?? palette(text), word);
          for (const [selector, { color, mark }] of colours) {
            check(`${side} ${selector}`, color!, line);
            check(`${side} ${selector}, changed`, mark && mark !== 'initial' ? mark : color!, word);
          }
        }
      }
      expect([...new Set(weak)]).toEqual([]);
    });
  }
});
