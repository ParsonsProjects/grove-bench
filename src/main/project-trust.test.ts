import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const store = vi.hoisted((): { trust: Record<string, Record<string, 'use' | 'without'>> } => ({ trust: {} }));
vi.mock('./app-state.js', () => ({
  loadProjectTrust: (key: string) => store.trust[key] ?? {},
  saveProjectTrust: (key: string, fingerprint: string, answer: 'use' | 'without') => { (store.trust[key] ??= {})[fingerprint] = answer; },
}));
vi.mock('./logger.js', () => ({ logger: { warn: vi.fn() } }));

import { START_WITHOUT, USE_THEM, mayUseProjectSettings, projectAnswer, projectKey, projectSettingsQuestion, saveProjectAnswer } from './project-trust.js';

const runs = { items: ['Hook (Stop): x'], fingerprint: 'f1' };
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
  it("shares an answer between a project and its worktrees, and with no other project", async () => {
    expect(await projectKey(worktree)).toBe(await projectKey(repo));
    await saveProjectAnswer(worktree, runs, USE_THEM);
    expect(await projectAnswer(repo, runs)).toBe('use');

    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    expect(await projectAnswer(other, runs)).toBeNull();
  });

  it('has no answer once what they run changes', async () => {
    await saveProjectAnswer(repo, runs, USE_THEM);
    expect(await projectAnswer(repo, { ...runs, fingerprint: 'f2' })).toBeNull();
  });

  it('saves only the two choices', async () => {
    expect(await saveProjectAnswer(repo, runs, START_WITHOUT)).toBe('without');
    expect(await saveProjectAnswer(repo, { ...runs, fingerprint: 'f3' }, 'Nobody answered this permission prompt')).toBeNull();
    expect(Object.values(store.trust)).toEqual([{ f1: 'without' }]);
  });

  it('lists what they run in the question, and offers only the two answers', () => {
    const { toolView, toolCategory } = projectSettingsQuestion(runs, 'Claude Agent');
    expect(toolCategory).toBe('question');
    expect(toolView?.choicesOnly).toBe(true);
    expect(toolView?.questions?.[0].question).toContain('• Hook (Stop): x');
    expect(toolView?.questions?.[0].options.map((o) => o.label)).toEqual([USE_THEM, START_WITHOUT]);
  });

  it('lets a background request load them only when they run nothing or the user said so', async () => {
    const agent = (r: typeof runs | null) => ({ projectRuns: () => Promise.resolve(r) });
    expect(await mayUseProjectSettings({}, repo)).toBe(true);
    expect(await mayUseProjectSettings(agent(null), repo)).toBe(true);
    expect(await mayUseProjectSettings(agent(runs), repo)).toBe(false);
    await saveProjectAnswer(repo, runs, START_WITHOUT);
    expect(await mayUseProjectSettings(agent(runs), repo)).toBe(false);
    await saveProjectAnswer(repo, runs, USE_THEM);
    expect(await mayUseProjectSettings(agent(runs), repo)).toBe(true);
    expect(await mayUseProjectSettings({ projectRuns: () => Promise.reject(new Error('disk')) }, repo)).toBe(false);
  });
});
