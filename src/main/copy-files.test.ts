/** What git answers on Windows, which other systems' git doesn't. The rest is
 *  tested with real git in worktree-manager.integration.test.ts. */
import { describe, it, expect, vi, onTestFinished } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { git } = vi.hoisted(() => ({ git: vi.fn() }));
vi.mock('./git.js', () => ({ git }));

import { matchCopyFiles } from './copy-files.js';

describe('matchCopyFiles', () => {
  it('leaves out files git lists through a junction, however deep', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-copy-')));
    onTestFinished(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const repo = path.join(tmp, 'repo');
    for (const dir of ['repo/apps/web', 'outside/deep']) fs.mkdirSync(path.join(tmp, dir), { recursive: true });
    for (const file of ['repo/apps/web/.env', 'outside/.env', 'outside/deep/.env']) fs.writeFileSync(path.join(tmp, file), '');
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(repo, 'link'), 'junction');
    git.mockImplementation(async (args: string[]) => (args.includes('--others') ? 'apps/web/.env\0link/.env\0link/deep/.env\0' : ''));

    expect(await matchCopyFiles(repo, ['**/.env'])).toEqual({ files: ['apps/web/.env'], tracked: 0, more: false });
  });
});
