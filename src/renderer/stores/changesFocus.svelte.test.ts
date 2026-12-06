import { describe, it, expect, afterEach } from 'vitest';
import { changesFocusStore } from './changesFocus.svelte.js';
import { messageStore } from './messages.svelte.js';
import { gitStatusStore } from './gitStatus.svelte.js';

const SID = 'focus-session';

afterEach(() => {
  changesFocusStore.forget(SID);
  gitStatusStore.clear(SID);
  messageStore.setActiveTab(SID, 'activity');
});

describe('changesFocusStore', () => {
  it('opens the Changes tab at the file, with a way back', () => {
    changesFocusStore.open(SID, 'src/app.ts');
    expect(messageStore.getActiveTab(SID)).toBe('changes');
    expect(changesFocusStore.requested[SID]).toBe('src/app.ts');
    expect(changesFocusStore.fromThread[SID]).toBe(true);
  });

  it('drops the request once the file is shown, keeping the way back', () => {
    changesFocusStore.open(SID, 'src/app.ts');
    changesFocusStore.found(SID);
    expect(SID in changesFocusStore.requested).toBe(false);
    expect(changesFocusStore.fromThread[SID]).toBe(true);
  });

  it('goes back to the Thread tab and forgets both', () => {
    changesFocusStore.open(SID, 'src/app.ts');
    changesFocusStore.back(SID);
    expect(messageStore.getActiveTab(SID)).toBe('activity');
    expect(SID in changesFocusStore.requested).toBe(false);
    expect(SID in changesFocusStore.fromThread).toBe(false);
  });

  it('leaves other threads alone', () => {
    changesFocusStore.open(SID, 'src/app.ts');
    changesFocusStore.open('other', 'b.ts');
    changesFocusStore.forget(SID);
    expect(changesFocusStore.requested.other).toBe('b.ts');
    changesFocusStore.forget('other');
    gitStatusStore.clear('other');
    messageStore.setActiveTab('other', 'activity');
  });
});
