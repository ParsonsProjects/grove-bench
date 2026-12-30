import { describe, it, expect } from 'vitest';
import { withoutUrlSignIns } from './url-sign-in.js';

describe('withoutUrlSignIns', () => {
  it('takes a user and password, or a token on its own, out of an address', () => {
    expect(withoutUrlSignIns("fatal: clone of 'https://me:ghp_fake@example.com/org/lib.git' into submodule path 'lib' failed"))
      .toBe("fatal: clone of 'https://example.com/org/lib.git' into submodule path 'lib' failed");
    expect(withoutUrlSignIns("could not read Password for 'https://ghp_fake@example.com': terminal prompts disabled"))
      .toBe("could not read Password for 'https://example.com': terminal prompts disabled");
  });

  it('takes out a password that holds an @, and each address on a line', () => {
    expect(withoutUrlSignIns('http://me:p@ss@a.example/x and SSH://git:pw@b.example:22/y')).toBe('http://a.example/x and SSH://b.example:22/y');
  });

  it('leaves other text alone', () => {
    for (const text of [
      'git@example.com: Permission denied (publickey).',
      "repository 'https://example.com/lib.git/' not found",
      'https://example.com/@scope/pkg?to=me@example.com',
      'https://example.com?to=me@example.com',
    ]) expect(withoutUrlSignIns(text)).toBe(text);
  });
});
