import { describe, it, expect } from 'vitest';
import { errorMessage } from './error-message.js';

describe('errorMessage', () => {
  it("gives an error's message", () => {
    expect(errorMessage(new Error('git push failed'))).toBe('git push failed');
    expect(errorMessage({ message: 'from IPC' })).toBe('from IPC');
  });

  it('gives the value itself when there is no message', () => {
    expect(errorMessage(new TypeError(''))).toBe('TypeError');
    expect(errorMessage('plain text')).toBe('plain text');
    expect(errorMessage(null)).toBe('null');
    expect(errorMessage(undefined)).toBe('undefined');
    expect(errorMessage(42)).toBe('42');
  });

  it("leaves out Electron's wrapper round an error from main", () => {
    const wrapped = (message: string) => new Error(`Error invoking remote method 'git:push': ${message}`);
    expect(errorMessage(wrapped('Error: ! [rejected] main'))).toBe('! [rejected] main');
    expect(errorMessage(wrapped('TypeError: x is not a function'), 'Push failed')).toBe('x is not a function');
    expect(errorMessage(String(wrapped('Error: ! [rejected] main')))).toBe('! [rejected] main');
    // Never empty, which would read as no error at all.
    expect(errorMessage(wrapped('Error: '))).toBe('no reason given');
    expect(errorMessage(wrapped('Error: '), 'Push failed')).toBe('Push failed');
  });

  it('gives the fallback, when there is one, instead of the value', () => {
    expect(errorMessage(new Error('git push failed'), 'Commit failed')).toBe('git push failed');
    expect(errorMessage(new Error(''), 'Commit failed')).toBe('Commit failed');
    expect(errorMessage(null, 'Rewind failed')).toBe('Rewind failed');
  });
});
