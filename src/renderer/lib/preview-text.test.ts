import { describe, it, expect } from 'vitest';
import { loadErrorHint } from './preview-text.js';

describe('loadErrorHint', () => {
  it('explains a refused connection', () => {
    expect(loadErrorHint({ code: -102, description: 'ERR_CONNECTION_REFUSED' })).toContain('dev server running');
  });

  it("says a blocked file doesn't exist or leads out of the worktree", () => {
    expect(loadErrorHint({ code: -20, description: 'ERR_BLOCKED_BY_CLIENT' })).toContain("doesn't exist");
  });

  it('has plain words for what servers and networks often answer', () => {
    for (const [code, description, words] of [
      [-379, 'ERR_HTTP_RESPONSE_CODE_FAILURE', 'answered with an error'],
      [-107, 'ERR_SSL_PROTOCOL_ERROR', 'Put http:// before the address'],
      [-118, 'ERR_CONNECTION_TIMED_OUT', 'too long to answer'],
      [-310, 'ERR_TOO_MANY_REDIRECTS', 'Clear sign-ins'],
      [-109, 'ERR_ADDRESS_UNREACHABLE', "can't be reached"],
    ] as const) expect(loadErrorHint({ code, description })).toContain(words);
  });

  it('falls back to the raw description and code', () => {
    expect(loadErrorHint({ code: -999, description: 'ERR_SOMETHING_NEW' })).toBe('ERR_SOMETHING_NEW (-999)');
    expect(loadErrorHint({ code: -1, description: '' })).toBe('Unknown error (-1)');
  });
});
