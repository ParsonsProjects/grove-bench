import { describe, it, expect } from 'vitest';
import { webAddress } from './link-address.js';

describe('webAddress', () => {
  it('gives the address of a web link as a browser reads it', () => {
    expect(webAddress('HTTPS://X.example')).toBe('https://x.example/');
    expect(webAddress('https://gіthub.com/a')).toBe('https://xn--gthub-n2e.com/a');
    expect(webAddress('mailto:a@x.example')).toBeNull();
    expect(webAddress('src/a.ts')).toBeNull();
  });
});
