import { describe, it, expect } from 'vitest';
import { isSlashCommand } from './slash-command.js';
import { applyFollowUpsChange, followUpEndedAt, followUpPrompt, isAboutFollowUp, isFollowUpOpen, projectName, type FollowUp } from './follow-ups.js';

const fu = (id: string, extra: Partial<FollowUp> = {}): FollowUp => ({ id, repoPath: '/r', title: id, details: '', createdAt: 0, ...extra });

describe('applyFollowUpsChange', () => {
  it('replaces changed ones where they are, adds new ones at the end and drops removed ones', () => {
    const list = [fu('a'), fu('b'), fu('c')];
    const next = applyFollowUpsChange(list, { upserted: [fu('b', { doneAt: 1 }), fu('d')], removed: ['a'] });
    expect(next.map((f) => [f.id, f.doneAt])).toEqual([['b', 1], ['c', undefined], ['d', undefined]]);
    expect(list.map((f) => f.id)).toEqual(['a', 'b', 'c']);
  });

  it('gives the same list when a change is applied twice', () => {
    const change = { upserted: [fu('d')], removed: ['a'] };
    const once = applyFollowUpsChange([fu('a'), fu('b')], change);
    expect(applyFollowUpsChange(once, change)).toEqual(once);
  });
});

describe('isFollowUpOpen and followUpEndedAt', () => {
  it('counts one open until it is done or closed, and gives when that was', () => {
    expect(isFollowUpOpen(fu('a'))).toBe(true);
    expect(isFollowUpOpen(fu('a', { doneAt: 3 }))).toBe(false);
    expect(isFollowUpOpen(fu('a', { closedAt: 4 }))).toBe(false);
    expect(followUpEndedAt(fu('a'))).toBeUndefined();
    expect(followUpEndedAt(fu('a', { doneAt: 3 }))).toBe(3);
    expect(followUpEndedAt(fu('a', { closedAt: 4 }))).toBe(4);
  });
});

describe('projectName', () => {
  it("is the folder's name, whichever slashes the path uses", () => {
    expect(projectName('C:\\Code\\grove-bench')).toBe('grove-bench');
    expect(projectName('/home/me/api/')).toBe('api');
  });
});

describe('isAboutFollowUp', () => {
  const f = fu('a1b2c3', { title: 'Add tests for the token refresh', details: 'Where: src/auth.ts\nCover the path where it has expired.' });

  it.each([
    ['as it was written', followUpPrompt(f)],
    ['with its own words over it', `Do this one first, please.\n\n${followUpPrompt(f)}`],
    ['naming it', 'Something else to start with (follow-up a1b2c3)'],
    ['with the title reworded', 'Write the tests that token refresh still needs'],
    ['with only its details', 'Cover the path where it has expired.'],
  ])('is, %s', (_how, text) => {
    expect(isAboutFollowUp(text, f)).toBe(true);
  });

  it.each(['', 'Add a dark theme', 'Fix the tests on Windows', 'Where: the sidebar'])('is not, for %j', (text) => {
    expect(isAboutFollowUp(text, f)).toBe(false);
  });

  it('finds the words of a title in a language written without spaces', () => {
    const f = fu('x', { title: '修复登录页面的错误' });
    expect(isAboutFollowUp('请先修复登录页面的错误，谢谢', f)).toBe(true);
    expect(isAboutFollowUp('修复一下登录页面', f)).toBe(true);
    expect(isAboutFollowUp('添加深色主题', f)).toBe(false);
    const ja = fu('y', { title: 'ログイン画面の不具合を直す' });
    expect(isAboutFollowUp('まずログイン画面の不具合を見てください', ja)).toBe(true);
    expect(isAboutFollowUp('テストを追加してください', ja)).toBe(false);
  });

  it('goes by every word of a title of short ones', () => {
    expect(isAboutFollowUp('Please fix it all', fu('x', { title: 'Fix it' }))).toBe(true);
    expect(isAboutFollowUp('Is it done?', fu('x', { title: 'Fix it' }))).toBe(false);
  });
});

describe('followUpPrompt', () => {
  it("names the other project the thread that added it was in", () => {
    const text = followUpPrompt(fu('a1b2c3', { title: 'Fix it', fromLabel: 'Web work', fromBranch: 'feat/x', fromRepoPath: 'C:\\Code\\web' }));
    expect(text).toContain('It was added in the thread "Web work" (branch feat/x in project web).');
    expect(followUpPrompt(fu('a1b2c3', { fromLabel: 'Web work', fromRepoPath: '/web' }))).toContain('"Web work" (in project web).');
    expect(followUpPrompt(fu('a1b2c3', { fromRepoPath: '/web' }))).toContain('(This is follow-up a1b2c3. It was added from project web.');
  });

  it.each(['/settings shows a blank page', '/compact', '!important is ignored', '#123 is back', '$PATH is wrong', '@types/node is old', '-v prints nothing'])(
    'never starts as a command, for %j', (title) => {
      const text = followUpPrompt(fu('a1b2c3', { title }));
      expect(text).toMatch(/^Follow-up: /);
      expect(text).toContain(title);
      expect(isSlashCommand(text)).toBe(false);
    });

  it('starts with the title of any other', () => {
    for (const title of ['Fix it', 'été', '`foo()` returns null', '"Save" is cut off', '2 tests fail']) {
      expect(followUpPrompt(fu('a1b2c3', { title })).startsWith(title)).toBe(true);
    }
  });

  it('tells the agent how to finish it, or close it if it is not needed', () => {
    const text = followUpPrompt(fu('a1b2c3', { title: 'Fix it' }));
    expect(text).toContain('mark it done with followup_done');
    expect(text).toContain('close it with followup_close and say why');
  });
});
