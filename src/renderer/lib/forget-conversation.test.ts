import { describe, it, expect } from 'vitest';
import { forgetConversation } from './forget-conversation.js';
import { store } from '../stores/sessions.svelte.js';
import { prStore } from '../stores/pr.svelte.js';
import { reviewStore } from '../stores/review.svelte.js';
import { threadCommentStore } from '../stores/threadComments.svelte.js';
import { promptStash } from '../stores/promptStash.svelte.js';
import { messageStore } from '../stores/messages.svelte.js';
import { goalStore } from '../stores/goals.svelte.js';
import { todoStore } from '../stores/todo.svelte.js';
import { pinStore } from '../stores/pins.svelte.js';
import { snoozeStore } from '../stores/snooze.svelte.js';
import type { PrInfo } from '../../shared/types.js';

describe('forgetConversation', () => {
  it('drops the conversation from every store that keeps per-conversation state', () => {
    const id = 'deleted-1';
    store.sessions = [{ id, branch: 'b', repoPath: '/r', status: 'stopped' }] as never;
    store.pushRecentlyClosed(id);
    messageStore.addUserMessage(id, 'hi');
    prStore.prsBySession = { ...prStore.prsBySession, [id]: [{ number: 1 } as PrInfo] };
    reviewStore.setViewed(id, 'a.ts', 'hash', true);
    expect(localStorage.getItem(`grove-bench:review:${id}`)).not.toBeNull();
    threadCommentStore.add(id, { msgId: 'm1', messageUuid: 'u1', quote: { exact: 'x', prefix: '', suffix: '' }, at: 0, passage: 'x', body: 'Yes' });
    expect(localStorage.getItem(`grove-bench:thread-comments:${id}`)).not.toBeNull();
    promptStash.add(id, 'later', []);
    expect(localStorage.getItem(`grove-bench:prompt-stash:${id}`)).not.toBeNull();
    goalStore.goals = { ...goalStore.goals, [id]: { text: 'Ship it', source: 'auto', hidden: false } };
    goalStore.errors = { ...goalStore.errors, [id]: 'model busy' };
    todoStore.ready = true;
    todoStore.set(id, true);
    pinStore.ready = true;
    pinStore.set(id, true);
    snoozeStore.resetForTests({ [id]: 1 }, true);

    forgetConversation(id);

    expect(store.sessions).toEqual([]);
    expect(store.popRecentlyClosed()).toBeNull();
    expect(messageStore.messagesBySession).not.toHaveProperty(id);
    expect(prStore.prsBySession).not.toHaveProperty(id);
    expect(reviewStore.isViewed(id, 'a.ts', 'hash')).toBe(false);
    expect(localStorage.getItem(`grove-bench:review:${id}`)).toBeNull();
    expect(threadCommentStore.list(id)).toEqual([]);
    expect(localStorage.getItem(`grove-bench:thread-comments:${id}`)).toBeNull();
    expect(promptStash.list(id)).toEqual([]);
    expect(localStorage.getItem(`grove-bench:prompt-stash:${id}`)).toBeNull();
    expect(goalStore.goals).not.toHaveProperty(id);
    expect(goalStore.errors).not.toHaveProperty(id);
    expect(todoStore.has(id)).toBe(false);
    expect(pinStore.has(id)).toBe(false);
    expect(snoozeStore.has(id)).toBe(false);
  });
});
