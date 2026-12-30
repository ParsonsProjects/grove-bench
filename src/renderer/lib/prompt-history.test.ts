import { describe, it, expect } from 'vitest';
import { promptIndex, sentPrompts } from './prompt-history.js';
import type { ChatMessage } from '../stores/messages.svelte.js';

const user = (id: string, text: string, more = {}): ChatMessage => ({ kind: 'user', id, text, ...more });

describe('sentPrompts', () => {
  it('lists what you sent, oldest first', () => {
    expect(sentPrompts([
      user('1', 'Fix the login'),
      { kind: 'system', id: 's', text: 'Compacted' },
      user('2', '/compact'),
      user('3', 'Now the tests', { steer: true }),
    ])).toEqual([
      { ids: ['1'], text: 'Fix the login' },
      { ids: ['2'], text: '/compact' },
      { ids: ['3'], text: 'Now the tests' },
    ]);
  });

  it('leaves out messages that were only attachments, and Continue', () => {
    expect(sentPrompts([user('1', ''), user('2', ' \n'), user('3', 'Carry on', { continued: true })])).toEqual([]);
  });

  it('counts the same text sent again straight after once', () => {
    expect(sentPrompts([user('1', 'go'), user('2', 'go'), user('3', 'stop'), user('4', 'go')]).map((p) => p.ids))
      .toEqual([['1', '2'], ['3'], ['4']]);
  });

  it('finds a prompt that has been sent again since', () => {
    const [go] = sentPrompts([user('2', 'go')]);
    expect(promptIndex(sentPrompts([user('0', 'stop'), user('1', 'go'), user('2', 'go'), user('3', 'go')]), go)).toBe(1);
    expect(promptIndex(sentPrompts([user('9', 'go')]), go)).toBe(-1);
  });

  it('gives line breaks as a text box holds them', () => {
    expect(sentPrompts([user('1', 'one\r\ntwo')])[0].text).toBe('one\ntwo');
  });
});
