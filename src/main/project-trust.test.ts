import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const store = vi.hoisted((): { trust: Record<string, Record<string, 'use' | 'without'>> } => ({ trust: {} }));
vi.mock('./app-state.js', () => ({
  loadProjectTrust: (key: string) => store.trust[key] ?? {},
  saveProjectTrust: (key: string, answers: Record<string, 'use' | 'without'>) => { store.trust[key] = { ...store.trust[key], ...answers }; },
  forgetProjectTrust: (key: string, ids: string[]) => { for (const id of ids) delete store.trust[key]?.[id]; },
}));
vi.mock('./logger.js', () => ({ logger: { warn: vi.fn() } }));

import type { ProjectRun } from './adapters/types.js';
import { START_WITHOUT, USE_THEM, checkProjectSettings, forgetProjectAnswers, mayUseProjectSettings, projectKey, projectSettingsQuestion, saveProjectAnswer, trustOwnChange } from './project-trust.js';

/** An agent whose projects run these, by folder. */
const agent = (byFolder: Record<string, string[]>, trusted: string[] = []) => ({
  projectRuns: (cwd: string, linked: readonly { path: string }[] = []) => {
    const entries = [cwd, ...linked.map((l) => l.path)].flatMap((folder) => entriesOf(folder, byFolder[folder] ?? []));
    return Promise.resolve(entries.length ? { entries, fingerprint: entries.map((e) => e.id).join() } : null);
  },
  trustsProject: (folder: string) => Promise.resolve(trusted.includes(folder)),
});
const entriesOf = (folder: string, ids: string[]): ProjectRun[] => ids.map((id) => ({ text: `Hook ${id}`, id, folder }));
const asked = async (...args: Parameters<typeof checkProjectSettings>) => {
  const { answer, ask } = await checkProjectSettings(...args);
  return answer ?? ask.map((e) => e.id);
};

let root: string;
let repo: string;
let worktree: string;

beforeEach(() => {
  store.trust = {};
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-trust-'));
  repo = path.join(root, 'repo');
  worktree = path.join(root, 'wt');
  fs.mkdirSync(path.join(repo, '.git', 'worktrees', 'wt'), { recursive: true });
  fs.mkdirSync(worktree);
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'wt').replace(/\\/g, '/')}\n`);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('project trust', () => {
  it('shares an answer between a project and its worktrees, and with no other project', async () => {
    expect(await projectKey(worktree)).toBe(await projectKey(repo));
    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    const on = agent({ [worktree]: ['a'], [repo]: ['a'], [other]: ['a'] });
    expect(await asked(on, worktree)).toEqual(['a']);
    await saveProjectAnswer(entriesOf(worktree, ['a']), USE_THEM);
    expect(await asked(on, repo)).toBe('use');
    expect(await asked(on, other)).toEqual(['a']);
  });

  it('asks only about what is new after a yes, and nothing when something goes', async () => {
    await saveProjectAnswer(entriesOf(repo, ['a', 'b']), USE_THEM);
    expect(await asked(agent({ [repo]: ['b'] }), repo)).toBe('use');
    const check = await checkProjectSettings(agent({ [repo]: ['a', 'c'] }), repo);
    expect(check).toMatchObject({ answer: null, added: true, ask: [{ id: 'c' }] });
    await saveProjectAnswer(check.ask, START_WITHOUT);
    expect(await asked(agent({ [repo]: ['a', 'c'] }), repo)).toBe('without');
    // Another branch, without it.
    expect(await asked(agent({ [repo]: ['a', 'b'] }), repo)).toBe('use');
  });

  it('asks about all of it when something new comes after a no', async () => {
    await saveProjectAnswer(entriesOf(repo, ['a']), START_WITHOUT);
    expect(await asked(agent({ [repo]: ['a'] }), repo)).toBe('without');
    const check = await checkProjectSettings(agent({ [repo]: ['a', 'b'] }), repo);
    expect(check).toMatchObject({ answer: null, added: false, ask: [{ id: 'a' }, { id: 'b' }] });
    await saveProjectAnswer(check.ask, USE_THEM);
    expect(await asked(agent({ [repo]: ['a', 'b'] }), repo)).toBe('use');
  });

  it('saves only the two choices', async () => {
    expect(await saveProjectAnswer(entriesOf(repo, ['a']), START_WITHOUT)).toBe('without');
    expect(await saveProjectAnswer(entriesOf(repo, ['b']), 'Nobody answered this permission prompt')).toBeNull();
    expect(await asked(agent({ [repo]: ['b'] }), repo)).toEqual(['b']);
  });

  it('asks again once the user wants to be asked', async () => {
    const on = agent({ [repo]: ['a'], [worktree]: ['a'] }, [repo]);
    await saveProjectAnswer(entriesOf(repo, ['a', 'b']), START_WITHOUT);
    expect(await forgetProjectAnswers(on, worktree)).toBe(true);
    // Also when the agent itself trusts it: that was looked at before.
    expect(await asked(on, worktree)).toEqual(['a']);
    // Answers about what it doesn't run stay.
    expect(await asked(agent({ [repo]: ['b'] }), repo)).toBe('without');
    expect(await forgetProjectAnswers(agent({}), repo)).toBe(false);
  });

  it("leaves another agent's own trust to be looked at after an answer about one without any", async () => {
    await saveProjectAnswer(entriesOf(repo, ['gemini']), USE_THEM, false);
    expect(await asked(agent({ [repo]: ['a'] }, [repo]), repo)).toBe('use');
  });

  it("keeps a linked project's answers with that project", async () => {
    const linked = path.join(root, 'linked');
    fs.mkdirSync(linked);
    const on = agent({ [repo]: ['a'], [linked]: ['x'] });
    const links = [{ path: linked, name: 'linked' }];
    expect(await asked(on, repo, links)).toEqual(['a', 'x']);
    await saveProjectAnswer(entriesOf(linked, ['x']), USE_THEM);
    expect(await asked(on, repo, links)).toEqual(['a']);
    await saveProjectAnswer([...entriesOf(repo, ['a']), ...entriesOf(linked, ['x'])], USE_THEM);
    expect(await asked(on, repo, links)).toBe('use');
    expect(await asked(on, linked)).toBe('use');
  });

  describe('in a project already trusted in the agent itself', () => {
    it("asks nothing about what its main folder runs, and still asks about what a branch adds", async () => {
      expect(await asked(agent({ [repo]: ['a'], [worktree]: ['a', 'evil'] }, [repo]), worktree)).toEqual(['evil']);
      expect(await asked(agent({ [repo]: ['a'], [worktree]: ['a'] }, [repo]), worktree)).toBe('use');
    });

    it('still asks about what comes later, also when nothing ran at first', async () => {
      expect(await asked(agent({}, [repo]), worktree)).toBe('use');
      expect(await asked(agent({ [repo]: ['a'], [worktree]: ['a'] }, [repo]), worktree)).toEqual(['a']);
    });

    it("doesn't undo an answer given in Grove", async () => {
      await saveProjectAnswer(entriesOf(repo, ['a']), START_WITHOUT);
      expect(await asked(agent({ [repo]: ['a', 'b'] }, [repo]), repo)).toEqual(['a', 'b']);
    });
  });

  it('lists what they run in the question, the first twelve, and offers only the two answers', () => {
    const { toolView, toolCategory } = projectSettingsQuestion({ ask: entriesOf(repo, ['x']), added: false }, 'Claude Agent');
    expect(toolCategory).toBe('question');
    expect(toolView?.choicesOnly).toBe(true);
    expect(toolView?.questions?.[0].question).toContain('• Hook x');
    expect(toolView?.questions?.[0].options.map((o) => o.label)).toEqual([USE_THEM, START_WITHOUT]);

    const words = { intro: 'It trusts nobody yet:', without: 'it runs alone' };
    const own = projectSettingsQuestion({ ask: entriesOf(repo, ['x']), added: false, runs: { entries: [], fingerprint: '', words } }, 'Gemini CLI').toolView!.questions![0];
    expect(own.question).toMatch(/^It trusts nobody yet:/);
    expect(own.options[1].description).toBe('it runs alone');
    const many = projectSettingsQuestion({ ask: entriesOf(repo, Array.from({ length: 15 }, (_, i) => `h${i}`)), added: true }, 'Claude Agent').toolView?.questions?.[0].question;
    expect(many).toContain('It is new or changed, or Grove Bench didn\'t look for it before');
    expect(many).toContain('• Hook h11\n• …and 3 more\n');
  });

  it('keeps all of it for "Show all of it", when some is left out or cut short', () => {
    const ask = (added: ProjectRun[]) => projectSettingsQuestion({ ask: added, added: false }, 'Claude Agent').toolView!.questions![0];
    expect(ask(entriesOf(repo, ['x'])).full).toBeUndefined();
    expect(ask(entriesOf(repo, Array.from({ length: 15 }, (_, i) => `h${i}`))).full).toContain('• Hook h11\n• Hook h12\n• Hook h13\n• Hook h14\nOnly use them');
    const [cut] = entriesOf(repo, ['x']);
    const { question, full } = ask([{ ...cut, text: 'Hook x…', full: 'Hook x and all' }]);
    expect(question).toContain('• Hook x…\n');
    expect(full).toContain('• Hook x and all\n');
    // Far more than anyone reads would only fill the thread's history.
    const endless = ask(Array.from({ length: 50 }, (_, i) => ({ ...cut, id: `e${i}`, full: 'y'.repeat(20_000) }))).full!;
    expect(endless.length).toBeLessThan(110_000);
    expect(endless).toContain('• …and 45 more\n');
  });

  it('takes what the user adds in Settings as said yes to, and nothing that was there before', async () => {
    const runs: Record<string, string[]> = { [repo]: ['a'] };
    await trustOwnChange(agent(runs), repo, () => { runs[repo] = ['a', 'mine']; return Promise.resolve(); });
    expect(await asked(agent(runs), repo)).toEqual(['a']);
    await expect(trustOwnChange(agent(runs), repo, () => { runs[repo].push('failed'); return Promise.reject(new Error('no')); })).rejects.toThrow('no');
    expect(await asked(agent(runs), repo)).toEqual(['a', 'failed']);
  });

  it('lets a background request load them only when they run nothing or the user said so', async () => {
    const on = agent({ [repo]: ['a'] });
    expect(await mayUseProjectSettings({}, repo)).toBe(true);
    expect(await mayUseProjectSettings(agent({}), repo)).toBe(true);
    expect(await mayUseProjectSettings(on, repo)).toBe(false);
    await saveProjectAnswer(entriesOf(repo, ['a']), START_WITHOUT);
    expect(await mayUseProjectSettings(on, repo)).toBe(false);
    await saveProjectAnswer(entriesOf(repo, ['a']), USE_THEM);
    expect(await mayUseProjectSettings(on, repo)).toBe(true);
    expect(await mayUseProjectSettings({ projectRuns: () => Promise.reject(new Error('disk')) }, repo)).toBe(false);
  });
});
