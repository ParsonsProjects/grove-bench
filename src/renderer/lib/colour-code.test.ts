import { describe, it, expect } from 'vitest';
import hljs from './hljs.js';
import { colourCode } from './colour-code.js';

function drawn(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el;
}

describe('colourCode', () => {
  // By the square of its length before: minutes for one of these.
  it.each(['typescript', 'java', 'c', 'scss', 'ini', 'markdown'])('colours %s with a word of 300,000 characters in it at once', (language) => {
    for (const word of ['a'.repeat(300_000), 'deadbeef01'.repeat(30_000), 'é'.repeat(300_000), '_'.repeat(300_000)]) {
      const code = `const a = "${word}";\nconst b = ${word};\nreturn a;`;
      const started = performance.now();
      const html = colourCode(code, language);
      expect(performance.now() - started).toBeLessThan(5_000);
      expect(drawn(html).textContent).toBe(code);
    }
  }, 30_000);

  it('colours the rest of the line and of the code as ever', () => {
    const word = 'x'.repeat(5_000);
    const el = drawn(colourCode(`const a = "${word}"; // note\nreturn 1;`, 'typescript'));
    expect([...el.querySelectorAll('.hljs-keyword')].map((k) => k.textContent)).toEqual(['const', 'return']);
    expect(el.querySelector('.hljs-string')?.textContent).toBe(`"${word}"`);
    expect(el.querySelector('.hljs-comment')?.textContent).toBe('// note');
  });

  it('writes a long run of one character as text, whatever it is', () => {
    for (const c of ['<', '&', '"', "'", '\\', '`', '*', '#', '😀']) {
      const code = `let a;\n${c.repeat(500)}\nlet b;`;
      expect(drawn(colourCode(code, 'typescript')).textContent).toBe(code);
    }
  });

  it('keeps the character it uses for what it leaves out, in its place', () => {
    const code = `let a = '\uE000';\nlet ${'b'.repeat(200)} = '\uE000\uE000';`;
    expect(drawn(colourCode(code, 'typescript')).textContent).toBe(code);
  });

  it('colours code with no long word as highlight.js does', () => {
    const code = `import { a } from './a.js';\n${'-'.repeat(100)}\nconst ${'b'.repeat(100)} = a < 1 && "&";`;
    expect(colourCode(code, 'typescript')).toBe(hljs.highlight(code, { language: 'typescript' }).value.replaceAll('&quot;', '"').replaceAll('&#x27;', "'"));
  });
});
