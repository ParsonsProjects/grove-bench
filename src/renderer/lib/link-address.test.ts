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
  ])('%s is fine for %s', (words, href) => {
    expect(saysAnotherAddress(words, href)).toBe(false);
  });
});
