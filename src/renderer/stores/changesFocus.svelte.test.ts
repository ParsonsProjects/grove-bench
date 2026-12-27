import { describe, it, expect, afterEach } from 'vitest';
import { changesFocusStore } from './changesFocus.svelte.js';
import { messageStore } from './messages.svelte.js';

const SID = 'focus-session';

afterEach(() => {
  changesFocusStore.forget(SID);
  changesFocusStore.forget('other');
  messageStore.setActiveTab(SID, 'activity');
  messageStore.setActiveTab('other', 'activity');
});

describe('changesFocusStore', () => {
  it('opens the Changes tab at the file, with a way back', () => {
    changesFocusStore.open(SID, { path: 'src/app.ts' });
    expect(messageStore.getActiveTab(SID)).toBe('changes');
    expect(changesFocusStore.requested[SID]).toMatchObject({ repo: null, path: 'src/app.ts', triedBranch: false });
    expect(changesFocusStore.from[SID]).toBe('activity');
  });

  it('names the linked project a file is in', () => {
    changesFocusStore.open(SID, { linkedRepo: 'C:\\code\\api', path: 'package.json' });
    expect(changesFocusStore.requested[SID]).toMatchObject({ repo: 'C:\\code\\api', path: 'package.json' });
  });

  it('gives each request its own id, even for the same file', () => {
    changesFocusStore.open(SID, { path: 'src/app.ts' });
    const first = changesFocusStore.requested[SID].id;
    changesFocusStore.open(SID, { path: 'src/app.ts' });
    expect(changesFocusStore.requested[SID].id).not.toBe(first);
  });

  it('offers no way back when opened from beside the Changes tab (a docked subagent)', () => {
    messageStore.setActiveTab(SID, 'changes');
    changesFocusStore.open(SID, { path: 'src/app.ts' });
    expect(changesFocusStore.requested[SID]).toBeDefined();
    expect(SID in changesFocusStore.from).toBe(false);
  });

  it('drops the request once the file is shown, keeping the way back', () => {
    changesFocusStore.open(SID, { path: 'src/app.ts' });
    changesFocusStore.found(SID);
    expect(SID in changesFocusStore.requested).toBe(false);
    expect(changesFocusStore.from[SID]).toBe('activity');
  });

  it('notes trying Branch on the same request', () => {
    changesFocusStore.open(SID, { path: 'src/app.ts' });
    const { id } = changesFocusStore.requested[SID];
    changesFocusStore.tryBranch(SID);
    expect(changesFocusStore.requested[SID]).toMatchObject({ id, triedBranch: true });
  });

  it('stops looking for a missing file, and says which, until the next request', () => {
    changesFocusStore.open(SID, { path: 'src/.env' });
    changesFocusStore.missing(SID);
    expect(SID in changesFocusStore.requested).toBe(false);
    expect(changesFocusStore.notFound[SID]).toBe('src/.env');
    changesFocusStore.open(SID, { path: 'src/app.ts' });
    expect(SID in changesFocusStore.notFound).toBe(false);
  });

  it('goes back to the Thread tab and forgets it all', () => {
    changesFocusStore.open(SID, { path: 'src/app.ts' });
    changesFocusStore.missing(SID);
    changesFocusStore.back(SID);
    expect(messageStore.getActiveTab(SID)).toBe('activity');
    expect(SID in changesFocusStore.requested).toBe(false);
    expect(SID in changesFocusStore.from).toBe(false);
    expect(SID in changesFocusStore.notFound).toBe(false);
  });

  it('goes back to the PR tab when a comment there opened it', () => {
    messageStore.setActiveTab(SID, 'pr');
    changesFocusStore.open(SID, { path: 'src/app.ts' });
    changesFocusStore.back(SID);
    expect(messageStore.getActiveTab(SID)).toBe('pr');
  });

  it('leaves other threads alone', () => {
    changesFocusStore.open(SID, { path: 'src/app.ts' });
    changesFocusStore.open('other', { path: 'b.ts' });
    changesFocusStore.forget(SID);
    expect(changesFocusStore.requested.other?.path).toBe('b.ts');
  });
});
