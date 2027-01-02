import { describe, it, expect } from 'vitest';
import { saysAnotherAddress, webAddress } from './link-address.js';

describe('webAddress', () => {
  it('gives the address of a web link as a browser reads it', () => {
    expect(webAddress('HTTPS://X.example')).toBe('https://x.example/');
    expect(webAddress('https://gіthub.com/a')).toBe('https://xn--gthub-n2e.com/a');
    expect(webAddress('mailto:a@x.example')).toBeNull();
    expect(webAddress('src/a.ts')).toBeNull();
  });
});

describe('saysAnotherAddress', () => {
  it.each([
    ['https://github.com/login', 'https://x.example/login'],
    ['github.com', 'https://github.com.x.example/'],
    ['github.com/login', 'https://x.example/'],
    ['www.github.com', 'https://x.example/'],
    ['Sign in (https://github.com/login)', 'https://x.example/'],
    ['git\u200Bhub.com/login', 'https://x.example/'],
    ['ｇithub.com', 'https://x.example/'],
    ['http://localhost:3000', 'https://x.example/'],
    ['github.com@x.example/login', 'https://x.example/login'],
    ['(github.com)', 'https://x.example/'],
    ['“github.com”', 'https://x.example/'],
    ['github.com...', 'https://x.example/'],
    ['👉 github.com', 'https://x.example/'],
    ['GITHUB.COM', 'https://x.example/'],
    ['crates.io/login', 'https://x.example/'],
    ['status.crates.io', 'https://x.example/'],
    ['github.com/login', 'https://x.example/github.com/login'],
    ['https://github.com/login?next=https://x.example/', 'https://x.example/'],
    ['x.example https://github.com', 'https://x.example/'],
    ['github.com/spf13/viper', 'https://pkg.go.dev/github.com/spf13/cobra'],
  ])('%s is not where %s goes', (words, href) => {
    expect(saysAnotherAddress(words, href)).toBe(true);
  });

  it.each([
    ['the docs', 'https://x.example/'],
    ['https://x.example/a', 'https://x.example/b'],
    ['https://X.example.', 'https://www.x.example/'],
    ['www.x.example', 'https://x.example/'],
    ['x.example/a…', 'https://x.example/a/b'],
    ['README.md', 'https://github.com/a/b/blob/main/README.md'],
    ['Next.js', 'https://nextjs.org/'],
    ['src/app.ts:42', 'https://github.com/a/b'],
    ['v1.2.3', 'https://github.com/a/b/releases'],
    ['a@x.com', 'https://x.example/'],
    ['http://0.0.0.0:3000', 'http://localhost:3000/'],
    ['https://<host>/a', 'https://x.example/'],
    ['', 'https://x.example/'],
    ['https://web.archive.org/web/2020/https://github.com/a', 'https://web.archive.org/web/2020/https://github.com/a'],
    ['https://x.example/?u=https://github.com/', 'https://x.example/?u=https://github.com/'],
    ['x.example/go?u=https://github.com/', 'https://x.example/go?u=https://github.com/'],
    ['ASP.NET', 'https://dotnet.microsoft.com/'],
    ['System.IO', 'https://learn.microsoft.com/'],
    ['socket.io', 'https://github.com/socketio/socket.io'],
    ['`MANIFEST.in`', 'https://packaging.python.org/'],
    ['config.h.in', 'https://github.com/a/b'],
    ['ASP.NET docs', 'https://learn.microsoft.com/'],
    ['golang.org/x/net', 'https://pkg.go.dev/golang.org/x/net'],
    ['github.com/spf13/cobra', 'https://pkg.go.dev/github.com/spf13/cobra@v1.8.0'],
  ])('%s is fine for %s', (words, href) => {
    expect(saysAnotherAddress(words, href)).toBe(false);
  });

  it('takes no time over long words', () => {
    const from = performance.now();
    for (const piece of ['.', '.a', 'a.', 'www.', 'https://a.com/', 'a ', '/www.', '-']) {
      const words = piece.repeat(300_000 / piece.length);
      for (const text of [words, `https://${words}`, `a.com${words}`, `${words} a`]) saysAnotherAddress(text, 'https://x.example/');
    }
    expect(performance.now() - from).toBeLessThan(10_000);
  }, 60_000);
});
