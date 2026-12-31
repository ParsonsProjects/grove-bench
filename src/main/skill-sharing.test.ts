import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { linkSkills, setSkillReach, shareSkills, skillSharing, unshareSkill } from './skill-sharing.js';
import { CLAUDE_SKILL_DIRS, SHARED_SKILL_DIRS, isSkillLink, listSkills, copySkillToUser, saveSkillFile, skillLinkContent, writeSkill } from './skills.js';

let worktree: string;
let home: string;

beforeEach(() => {
  worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-share-wt-'));
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-share-home-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(worktree, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

const claudeFile = (root: string, name: string) => path.join(root, '.claude', 'skills', name, 'SKILL.md');
const sharedFile = (root: string, name: string) => path.join(root, '.agents', 'skills', name, 'SKILL.md');

function put(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const skill = (name: string, description = `About ${name}`) => `---\nname: ${name}\ndescription: ${description}\n---\n\nSteps for ${name}\n`;
const names = (list: { name: string }[]) => list.map((s) => s.name).sort();

describe('skillSharing', () => {
  it("lists Claude Code's own skills, and Link adds links to shared skills and removes ones to deleted skills", async () => {
    put(claudeFile(worktree, 'own'), skill('own'));
    put(path.join(claudeFile(home, 'mine')), skill('mine'));
    put(sharedFile(worktree, 'team'), skill('team'));
    put(sharedFile(home, 'personal'), skill('personal'));
    writeSkill(worktree, { name: 'linked', description: 'd', instructions: 'i', scope: 'project' });
    put(claudeFile(worktree, 'gone'), skillLinkContent(skill('gone'), 'gone', '.agents/skills/gone/SKILL.md'));

    const sharing = await skillSharing(worktree, CLAUDE_SKILL_DIRS);
    expect(names(sharing.toShare)).toEqual(['mine', 'own']);
    expect(sharing.toShare.find((s) => s.name === 'own')).toEqual({ name: 'own', description: 'About own', source: 'project', path: claudeFile(worktree, 'own') });

    const linked = await linkSkills(worktree, CLAUDE_SKILL_DIRS);
    expect([...linked.done].sort()).toEqual(['gone', 'personal', 'team']);
    expect(linked.skipped).toEqual([]);
    expect(isSkillLink(fs.readFileSync(claudeFile(worktree, 'team'), 'utf-8'))).toBe(true);
    expect(fs.existsSync(path.dirname(claudeFile(worktree, 'gone')))).toBe(false);
  });

  it('updates a link whose shared skill changed since', async () => {
    writeSkill(worktree, { name: 'deploy', description: 'Old', instructions: 'i', scope: 'project' });
    expect((await linkSkills(worktree, CLAUDE_SKILL_DIRS)).done).toEqual([]);
    put(sharedFile(worktree, 'deploy'), skill('deploy', 'New'));
    expect((await linkSkills(worktree, CLAUDE_SKILL_DIRS)).done).toEqual(['deploy']);
    expect((await listSkills(worktree)).find((s) => s.name === 'deploy')?.description).toBe('New');
  });

  it('counts a link git checked out with CRLF line endings as up to date', async () => {
    writeSkill(worktree, { name: 'deploy', description: 'd', instructions: 'i', scope: 'project' });
    fs.writeFileSync(claudeFile(worktree, 'deploy'), fs.readFileSync(claudeFile(worktree, 'deploy'), 'utf-8').replace(/\n/g, '\r\n'));
    expect((await linkSkills(worktree, CLAUDE_SKILL_DIRS)).done).toEqual([]);
  });

  it("counts a link an older Grove made, worded differently, as up to date", async () => {
    writeSkill(worktree, { name: 'deploy', description: 'd', instructions: 'i', scope: 'project' });
    const file = claudeFile(worktree, 'deploy');
    const older = fs.readFileSync(file, 'utf-8').replace(/^<!-- Grove Bench made this link.*-->$/m, "<!-- Grove Bench made this link so Claude Code can use a skill kept for every agent. Edit the skill in .agents/skills/deploy/SKILL.md; Link in Grove's Skills drawer updates this copy. -->");
    fs.writeFileSync(file, older);
    expect((await linkSkills(worktree, CLAUDE_SKILL_DIRS)).done).toEqual([]);
    expect(fs.readFileSync(file, 'utf-8')).toBe(older);
  });

  it('leaves a skill alone that is in both folders under the same name', async () => {
    put(claudeFile(worktree, 'dup'), skill('dup', 'Claude copy'));
    put(sharedFile(worktree, 'dup'), skill('dup', 'Shared copy'));
    expect(await skillSharing(worktree, CLAUDE_SKILL_DIRS)).toEqual({ toShare: [] });
    expect((await linkSkills(worktree, CLAUDE_SKILL_DIRS)).done).toEqual([]);
    expect(fs.readFileSync(claudeFile(worktree, 'dup'), 'utf-8')).toBe(skill('dup', 'Claude copy'));
  });

  it('has nothing to do for an agent that reads the shared folder', async () => {
    put(sharedFile(worktree, 'team'), skill('team'));
    expect(await skillSharing(worktree, SHARED_SKILL_DIRS)).toEqual({ toShare: [] });
    expect((await linkSkills(worktree, SHARED_SKILL_DIRS)).done).toEqual([]);
  });

  it('shares and links a symlinked skill folder, keeping it a link to the same place', async () => {
    const real = path.join(worktree, 'tools', 'deploy');
    put(path.join(real, 'SKILL.md'), skill('deploy'));
    fs.mkdirSync(path.join(worktree, '.claude', 'skills'), { recursive: true });
    fs.symlinkSync(path.relative(path.join(worktree, '.claude', 'skills'), real), path.join(worktree, '.claude', 'skills', 'deploy'), 'junction');
    expect(names((await skillSharing(worktree, CLAUDE_SKILL_DIRS)).toShare)).toEqual(['deploy']);

    expect((await shareSkills(worktree, CLAUDE_SKILL_DIRS)).done).toEqual(['deploy']);
    expect(fs.lstatSync(path.join(worktree, '.agents', 'skills', 'deploy')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(sharedFile(worktree, 'deploy'), 'utf-8')).toBe(skill('deploy'));
    expect(isSkillLink(fs.readFileSync(claudeFile(worktree, 'deploy'), 'utf-8'))).toBe(true);
    // The skill's own folder is where it was.
    expect(fs.readFileSync(path.join(real, 'SKILL.md'), 'utf-8')).toBe(skill('deploy'));
  });
});

describe('shareSkills', () => {
  it('moves the whole skill folder to the shared one and leaves a link Claude Code lists the same', async () => {
    put(claudeFile(worktree, 'own'), skill('own'));
    put(path.join(worktree, '.claude', 'skills', 'own', 'scripts', 'run.sh'), 'echo hi');
    put(claudeFile(home, 'mine'), skill('mine'));
    const before = await listSkills(worktree);

    expect(await shareSkills(worktree, CLAUDE_SKILL_DIRS)).toEqual({ done: expect.arrayContaining(['own', 'mine']), skipped: [] });
    expect(fs.readFileSync(sharedFile(worktree, 'own'), 'utf-8')).toBe(skill('own'));
    expect(fs.existsSync(path.join(worktree, '.agents', 'skills', 'own', 'scripts', 'run.sh'))).toBe(true);
    expect(fs.existsSync(path.join(worktree, '.claude', 'skills', 'own', 'scripts'))).toBe(false);
    expect(isSkillLink(fs.readFileSync(claudeFile(worktree, 'own'), 'utf-8'))).toBe(true);
    expect(fs.readFileSync(sharedFile(home, 'mine'), 'utf-8')).toBe(skill('mine'));

    const after = await listSkills(worktree);
    expect(after.map(({ name, description, source }) => ({ name, description, source })))
      .toEqual(before.map(({ name, description, source }) => ({ name, description, source })));
    // Another agent now sees them, and there's nothing left to do.
    expect(names(await listSkills(worktree, SHARED_SKILL_DIRS))).toEqual(['mine', 'own']);
    expect(await skillSharing(worktree, CLAUDE_SKILL_DIRS)).toEqual({ toShare: [] });
    expect((await linkSkills(worktree, CLAUDE_SKILL_DIRS)).done).toEqual([]);
  });

  it('says which skill it could not move and why, and moves the rest', async () => {
    put(claudeFile(worktree, 'a'), skill('a'));
    put(claudeFile(worktree, 'b'), skill('b'));
    const rename = fs.promises.rename;
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(from).endsWith(`${path.sep}a`)) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return rename(from, to);
    });
    expect(await shareSkills(worktree, CLAUDE_SKILL_DIRS)).toEqual({
      done: ['b'],
      skipped: [{ name: 'a', reason: 'a file in it is open in another program' }],
    });
    expect(fs.readFileSync(claudeFile(worktree, 'a'), 'utf-8')).toBe(skill('a'));
  });

  it('moves only the skill asked for, by its path, even when a personal one has the same name', async () => {
    put(claudeFile(worktree, 'own'), skill('own'));
    put(claudeFile(worktree, 'other'), skill('other'));
    put(claudeFile(home, 'own'), skill('own', 'My own'));

    expect(await shareSkills(worktree, CLAUDE_SKILL_DIRS, claudeFile(worktree, 'own'))).toEqual({ done: ['own'], skipped: [] });
    expect(isSkillLink(fs.readFileSync(claudeFile(worktree, 'own'), 'utf-8'))).toBe(true);
    expect(fs.readFileSync(claudeFile(worktree, 'other'), 'utf-8')).toBe(skill('other'));
    expect(fs.readFileSync(claudeFile(home, 'own'), 'utf-8')).toBe(skill('own', 'My own'));
    expect(names((await skillSharing(worktree, CLAUDE_SKILL_DIRS)).toShare)).toEqual(['other', 'own']);

    // One that has nothing to share (it's already shared): nothing happens.
    expect(await shareSkills(worktree, CLAUDE_SKILL_DIRS, claudeFile(worktree, 'own'))).toEqual({ done: [], skipped: [] });
  });

  it('copies across drives when a rename cannot', async () => {
    put(claudeFile(worktree, 'a'), skill('a'));
    vi.spyOn(fs.promises, 'rename').mockRejectedValue(Object.assign(new Error('cross-device'), { code: 'EXDEV' }));
    expect((await shareSkills(worktree, CLAUDE_SKILL_DIRS)).done).toEqual(['a']);
    expect(fs.readFileSync(sharedFile(worktree, 'a'), 'utf-8')).toBe(skill('a'));
    expect(isSkillLink(fs.readFileSync(claudeFile(worktree, 'a'), 'utf-8'))).toBe(true);
  });
});

describe('every Claude account', () => {
  const work = () => path.join(home, '.claude-work', 'skills');
  const dirs = () => ({ ...CLAUDE_SKILL_DIRS, userLinks: ['.claude/skills', work()] });

  it("adds a personal skill's link where another Claude account can't see it, and removes links to deleted ones", async () => {
    // Shared from the work account's thread: only it has a link.
    put(sharedFile(home, 'notes'), skill('notes'));
    put(path.join(work(), 'notes', 'SKILL.md'), skillLinkContent(skill('notes'), 'notes', path.join(home, '.agents', 'skills', 'notes', 'SKILL.md')));
    put(path.join(work(), 'gone', 'SKILL.md'), skillLinkContent(skill('gone'), 'gone', path.join(home, '.agents', 'skills', 'gone', 'SKILL.md')));

    expect([...(await linkSkills(worktree, dirs())).done].sort()).toEqual(['gone', 'notes']);
    expect(isSkillLink(fs.readFileSync(claudeFile(home, 'notes'), 'utf-8'))).toBe(true);
    expect(fs.existsSync(path.join(work(), 'gone'))).toBe(false);
    expect(await skillSharing(worktree, dirs())).toEqual({ toShare: [] });
    expect((await linkSkills(worktree, dirs())).done).toEqual([]);
  });

  it("links a shared personal skill for every account, and shares only the thread's own", async () => {
    put(claudeFile(home, 'mine'), skill('mine'));
    put(path.join(work(), 'theirs', 'SKILL.md'), skill('theirs'));
    expect(names((await skillSharing(worktree, dirs())).toShare)).toEqual(['mine']);

    await shareSkills(worktree, dirs());
    expect(fs.readFileSync(sharedFile(home, 'mine'), 'utf-8')).toBe(skill('mine'));
    expect(isSkillLink(fs.readFileSync(claudeFile(home, 'mine'), 'utf-8'))).toBe(true);
    expect(isSkillLink(fs.readFileSync(path.join(work(), 'mine', 'SKILL.md'), 'utf-8'))).toBe(true);
    expect(fs.readFileSync(path.join(work(), 'theirs', 'SKILL.md'), 'utf-8')).toBe(skill('theirs'));
  });
});

describe('linkSkills', () => {
  it('adds and updates links, removes ones to deleted skills, and leaves other files alone', async () => {
    put(sharedFile(worktree, 'team'), skill('team'));
    writeSkill(worktree, { name: 'deploy', description: 'Old', instructions: 'i', scope: 'project' });
    put(sharedFile(worktree, 'deploy'), skill('deploy', 'New'));
    put(claudeFile(worktree, 'gone'), skillLinkContent(skill('gone'), 'gone', '.agents/skills/gone/SKILL.md'));
    put(claudeFile(worktree, 'own'), skill('own'));

    expect((await linkSkills(worktree, CLAUDE_SKILL_DIRS)).done.sort()).toEqual(['deploy', 'gone', 'team']);
    expect((await listSkills(worktree)).map((s) => [s.name, s.description])).toEqual([
      ['deploy', 'New'],
      ['own', 'About own'],
      ['team', 'About team'],
    ]);
    expect(fs.existsSync(path.join(worktree, '.claude', 'skills', 'gone'))).toBe(false);
    expect(fs.readFileSync(claudeFile(worktree, 'own'), 'utf-8')).toBe(skill('own'));
    expect(await skillSharing(worktree, CLAUDE_SKILL_DIRS)).toEqual({ toShare: [expect.objectContaining({ name: 'own' })] });
  });

  it("links personal skills into a Claude account's own folder", async () => {
    const account = path.join(home, '.claude-work');
    put(sharedFile(home, 'personal'), skill('personal'));
    const dirs = { ...CLAUDE_SKILL_DIRS, user: [path.join(account, 'skills')] };
    expect((await linkSkills(worktree, dirs)).done).toEqual(['personal']);
    expect(isSkillLink(fs.readFileSync(path.join(account, 'skills', 'personal', 'SKILL.md'), 'utf-8'))).toBe(true);
    expect(fs.existsSync(claudeFile(home, 'personal'))).toBe(false);
  });
});

describe('who can use a skill', () => {
  const work = () => path.join(home, '.claude-work', 'skills');
  const dirs = () => ({ ...CLAUDE_SKILL_DIRS, userLinks: ['.claude/skills', work()] });

  it('lets every agent use a Claude-only skill, and takes it back to Claude alone', async () => {
    put(claudeFile(worktree, 'own'), skill('own'));
    put(path.join(worktree, '.claude', 'skills', 'own', 'scripts', 'run.sh'), 'echo hi');
    await setSkillReach(worktree, dirs(), claudeFile(worktree, 'own'), { agents: 'all', projects: 'project' });
    expect(fs.readFileSync(sharedFile(worktree, 'own'), 'utf-8')).toBe(skill('own'));
    expect(isSkillLink(fs.readFileSync(claudeFile(worktree, 'own'), 'utf-8'))).toBe(true);

    await setSkillReach(worktree, dirs(), claudeFile(worktree, 'own'), { agents: 'claude', projects: 'project' });
    expect(fs.readFileSync(claudeFile(worktree, 'own'), 'utf-8')).toBe(skill('own'));
    expect(fs.existsSync(path.join(worktree, '.claude', 'skills', 'own', 'scripts', 'run.sh'))).toBe(true);
    expect(fs.existsSync(path.join(worktree, '.agents', 'skills', 'own'))).toBe(false);
  });

  it("takes a personal skill back to the thread's account alone, removing the other accounts' links", async () => {
    put(claudeFile(home, 'mine'), skill('mine'));
    await setSkillReach(worktree, dirs(), claudeFile(home, 'mine'), { agents: 'all', projects: 'all' });
    expect(isSkillLink(fs.readFileSync(path.join(work(), 'mine', 'SKILL.md'), 'utf-8'))).toBe(true);

    await unshareSkill(worktree, dirs(), claudeFile(home, 'mine'));
    expect(fs.readFileSync(claudeFile(home, 'mine'), 'utf-8')).toBe(skill('mine'));
    expect(fs.existsSync(path.join(home, '.agents', 'skills', 'mine'))).toBe(false);
    expect(fs.existsSync(path.join(work(), 'mine'))).toBe(false);
  });

  it("puts a link back, and moves nothing, when the link's folder holds other files", async () => {
    put(sharedFile(worktree, 'team'), skill('team'));
    await linkSkills(worktree, dirs());
    put(path.join(worktree, '.claude', 'skills', 'team', 'notes.txt'), 'mine');
    await expect(unshareSkill(worktree, dirs(), claudeFile(worktree, 'team'))).rejects.toThrow('has other files in it');
    expect(isSkillLink(fs.readFileSync(claudeFile(worktree, 'team'), 'utf-8'))).toBe(true);
    expect(fs.readFileSync(sharedFile(worktree, 'team'), 'utf-8')).toBe(skill('team'));
  });

  it('puts the link back, with the reason, when the skill can\'t be moved', async () => {
    put(sharedFile(worktree, 'team'), skill('team'));
    await linkSkills(worktree, dirs());
    vi.spyOn(fs.promises, 'rename').mockRejectedValue(Object.assign(new Error('busy'), { code: 'EPERM' }));
    await expect(unshareSkill(worktree, dirs(), claudeFile(worktree, 'team'))).rejects.toThrow('a file in it is open in another program');
    expect(isSkillLink(fs.readFileSync(claudeFile(worktree, 'team'), 'utf-8'))).toBe(true);
    expect(fs.readFileSync(sharedFile(worktree, 'team'), 'utf-8')).toBe(skill('team'));
    expect((await listSkills(worktree)).map((s) => s.name)).toEqual(['team']);
  });

  it("copies a project skill to all projects, for every agent or for the thread's Claude account alone", async () => {
    put(claudeFile(worktree, 'a'), skill('a'));
    put(claudeFile(worktree, 'b'), skill('b'));
    await setSkillReach(worktree, dirs(), claudeFile(worktree, 'a'), { agents: 'all', projects: 'all' });
    expect(fs.readFileSync(sharedFile(home, 'a'), 'utf-8')).toBe(skill('a'));
    expect(isSkillLink(fs.readFileSync(path.join(work(), 'a', 'SKILL.md'), 'utf-8'))).toBe(true);

    await setSkillReach(worktree, dirs(), claudeFile(worktree, 'b'), { agents: 'claude', projects: 'all' });
    expect(fs.readFileSync(claudeFile(home, 'b'), 'utf-8')).toBe(skill('b'));
    expect(fs.existsSync(path.join(home, '.agents', 'skills', 'b'))).toBe(false);
    expect(fs.existsSync(path.join(work(), 'b'))).toBe(false);
    // The project keeps both as they were.
    expect(fs.readFileSync(claudeFile(worktree, 'a'), 'utf-8')).toBe(skill('a'));
  });

  it('refuses to narrow a personal skill to one project, to share over a shared one of the name, and to move another agent\'s', async () => {
    put(claudeFile(home, 'mine'), skill('mine'));
    await expect(setSkillReach(worktree, dirs(), claudeFile(home, 'mine'), { agents: 'claude', projects: 'project' })).rejects.toThrow('in all your projects already');

    put(claudeFile(worktree, 'dup'), skill('dup'));
    put(sharedFile(worktree, 'dup'), skill('dup', 'Shared one'));
    await expect(setSkillReach(worktree, dirs(), claudeFile(worktree, 'dup'), { agents: 'all', projects: 'project' })).rejects.toThrow('has a skill named "dup" already');

    put(path.join(worktree, '.gemini', 'skills', 'gem', 'SKILL.md'), skill('gem'));
    const gemini = { project: ['.agents/skills', '.gemini/skills'], user: ['.agents/skills', '.gemini/skills'] };
    await expect(setSkillReach(worktree, gemini, path.join(worktree, '.gemini', 'skills', 'gem', 'SKILL.md'), { agents: 'all', projects: 'project' })).rejects.toThrow("Only Claude Agent's skills");
  });

  it('does nothing when nothing changes', async () => {
    put(claudeFile(worktree, 'own'), skill('own'));
    await setSkillReach(worktree, dirs(), claudeFile(worktree, 'own'), { agents: 'claude', projects: 'project' });
    expect(fs.existsSync(path.join(worktree, '.agents'))).toBe(false);
  });
});

/** Make `<root>/<from>` a link to the folder `to`, as Git or a person would
 *  (a junction on Windows). */
function linkFolder(root: string, from: string, to: string) {
  fs.mkdirSync(to, { recursive: true });
  fs.mkdirSync(path.dirname(path.join(root, from)), { recursive: true });
  fs.symlinkSync(to, path.join(root, from), 'junction');
}
const claudeSkills = path.join('.claude', 'skills');
const agentsSkills = path.join('.agents', 'skills');

describe('a skills folder that is a link to the shared one', () => {
  it('adds a skill once, with no Grove link over it, at both levels', async () => {
    linkFolder(worktree, claudeSkills, path.join(worktree, agentsSkills));
    linkFolder(home, claudeSkills, path.join(home, agentsSkills));
    for (const [root, scope] of [[worktree, 'project'], [home, 'user']] as const) {
      writeSkill(worktree, { name: `new-${scope}`, description: 'd', instructions: 'Do the steps', scope }, { ...CLAUDE_SKILL_DIRS, userLinks: [claudeSkills] });
      expect(fs.readFileSync(sharedFile(root, `new-${scope}`), 'utf-8')).toContain('Do the steps');
    }
    expect(names(await listSkills(worktree))).toEqual(['new-project', 'new-user']);
  });

  it('has nothing to share or link, and saves a skill once', async () => {
    linkFolder(worktree, claudeSkills, path.join(worktree, agentsSkills));
    put(sharedFile(worktree, 'team'), skill('team'));
    expect(await skillSharing(worktree, CLAUDE_SKILL_DIRS)).toEqual({ toShare: [] });
    expect(await linkSkills(worktree, CLAUDE_SKILL_DIRS)).toEqual({ done: [], skipped: [] });
    await saveSkillFile(worktree, CLAUDE_SKILL_DIRS, claudeFile(worktree, 'team'), skill('team'), skill('team', 'New'));
    expect(fs.readFileSync(sharedFile(worktree, 'team'), 'utf-8')).toBe(skill('team', 'New'));
  });

  it("links only the Claude accounts' folders that are their own", async () => {
    linkFolder(home, claudeSkills, path.join(home, agentsSkills));
    const work = path.join(home, '.claude-work', 'skills');
    const dirs = { ...CLAUDE_SKILL_DIRS, userLinks: [claudeSkills, work] };
    put(sharedFile(home, 'mine'), skill('mine'));
    expect((await linkSkills(worktree, dirs)).done).toEqual(['mine']);
    expect(fs.readFileSync(sharedFile(home, 'mine'), 'utf-8')).toBe(skill('mine'));
    expect(isSkillLink(fs.readFileSync(path.join(work, 'mine', 'SKILL.md'), 'utf-8'))).toBe(true);
  });

  it('copies a project skill to all projects whole, when either folder is a link', async () => {
    linkFolder(home, claudeSkills, path.join(home, agentsSkills));
    linkFolder(worktree, path.join(claudeSkills, 'team'), path.join(worktree, agentsSkills, 'team'));
    put(sharedFile(worktree, 'team'), skill('team'));
    await copySkillToUser(worktree, CLAUDE_SKILL_DIRS, claudeFile(worktree, 'team'));
    expect(fs.readFileSync(sharedFile(home, 'team'), 'utf-8')).toBe(skill('team'));
    // A folder of its own, which outlives the thread's worktree.
    expect(fs.lstatSync(path.join(home, agentsSkills, 'team')).isSymbolicLink()).toBe(false);
  });

  it("says why a skill can't be kept for Claude alone, and moves nothing", async () => {
    linkFolder(home, claudeSkills, path.join(home, agentsSkills));
    linkFolder(worktree, path.join(claudeSkills, 'team'), path.join(worktree, agentsSkills, 'team'));
    put(sharedFile(worktree, 'team'), skill('team'));
    put(sharedFile(home, 'mine'), skill('mine'));
    const claudeOnly = (file: string, projects: 'project' | 'all') => setSkillReach(worktree, CLAUDE_SKILL_DIRS, file, { agents: 'claude', projects });
    await expect(claudeOnly(claudeFile(worktree, 'team'), 'project')).rejects.toThrow('is a link to .agents/skills');
    await expect(claudeOnly(claudeFile(home, 'mine'), 'all')).rejects.toThrow('is a link to .agents/skills');
    await expect(claudeOnly(claudeFile(worktree, 'team'), 'all')).rejects.toThrow('is a link to your .agents/skills');
    expect(fs.readFileSync(sharedFile(worktree, 'team'), 'utf-8')).toBe(skill('team'));
    expect(fs.readFileSync(sharedFile(home, 'mine'), 'utf-8')).toBe(skill('mine'));
    // It is for every agent as it is.
    await setSkillReach(worktree, CLAUDE_SKILL_DIRS, claudeFile(worktree, 'team'), { agents: 'all', projects: 'project' });
  });
});

describe('skills that can\'t be read just now', () => {
  /** Reading `file` or folder fails as it does while another program holds it. */
  function lock(...files: string[]) {
    const locked = new Set(files.map((f) => path.resolve(f)));
    for (const fn of ['readFile', 'readdir'] as const) {
      const real = fs.promises[fn].bind(fs.promises) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(fs.promises, fn).mockImplementation((async (file: string, ...rest: unknown[]) => {
        if (locked.has(path.resolve(file))) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        return real(file, ...rest);
      }) as never);
    }
  }

  it("keeps the link to a shared skill whose file can't be read, and lists the skill by its folder", async () => {
    writeSkill(worktree, { name: 'team', description: 'd', instructions: 'i', scope: 'project' });
    const link = fs.readFileSync(claudeFile(worktree, 'team'), 'utf-8');
    put(claudeFile(worktree, 'own'), skill('own'));
    lock(sharedFile(worktree, 'team'), claudeFile(worktree, 'own'));
    expect(await linkSkills(worktree, CLAUDE_SKILL_DIRS)).toEqual({ done: [], skipped: [] });
    expect(fs.readFileSync(claudeFile(worktree, 'team'), 'utf-8')).toBe(link);
    expect(await skillSharing(worktree, CLAUDE_SKILL_DIRS)).toEqual({ toShare: [] });
    expect((await listSkills(worktree)).find((s) => s.name === 'own')).toMatchObject({ unreadable: true, path: claudeFile(worktree, 'own') });
  });

  it("says a skills folder can't be read rather than list none, and removes no links", async () => {
    writeSkill(worktree, { name: 'team', description: 'd', instructions: 'i', scope: 'project' });
    lock(path.join(worktree, agentsSkills));
    await expect(linkSkills(worktree, CLAUDE_SKILL_DIRS)).rejects.toThrow("can't be read just now");
    await expect(listSkills(worktree, SHARED_SKILL_DIRS)).rejects.toThrow(`${path.join(worktree, agentsSkills)} can't be read just now (EBUSY)`);
    expect(fs.existsSync(claudeFile(worktree, 'team'))).toBe(true);
  });
});

it("says what to do about a skills folder that Git checked out as a text file", async () => {
  put(path.join(worktree, claudeSkills), '../.agents/skills');
  put(sharedFile(worktree, 'team'), skill('team'));
  expect(await linkSkills(worktree, CLAUDE_SKILL_DIRS)).toEqual({
    done: [],
    skipped: [{ name: 'team', reason: `${path.join(worktree, claudeSkills)} is a file, not a folder. It may be a link that Git checked out as text: delete it, and Grove makes the folder.` }],
  });
  expect(fs.readFileSync(path.join(worktree, claudeSkills), 'utf-8')).toBe('../.agents/skills');
});

describe('a project skills folder that is a link out of the project', () => {
  let outside: string;
  const inside = () => fs.readdirSync(outside, { recursive: true }).map(String).sort();
  beforeEach(() => { outside = path.join(home, 'elsewhere'); });

  it("adds, links and removes nothing through Claude Code's folder", async () => {
    linkFolder(worktree, claudeSkills, outside);
    put(sharedFile(worktree, 'team'), skill('team'));
    put(path.join(outside, 'gone', 'SKILL.md'), skillLinkContent(skill('gone'), 'gone', '.agents/skills/gone/SKILL.md'));
    const before = inside();
    expect(() => writeSkill(worktree, { name: 'new', description: 'd', instructions: 'i', scope: 'project' })).toThrow('.claude/skills is a link to a folder outside the project');
    expect(fs.existsSync(sharedFile(worktree, 'new'))).toBe(false);
    const linked = await linkSkills(worktree, CLAUDE_SKILL_DIRS);
    expect(linked.done).toEqual([]);
    expect(linked.skipped).toEqual([
      { name: 'team', reason: expect.stringContaining('outside the project') },
      { name: 'gone', reason: expect.stringContaining('outside the project') },
    ]);
    expect(inside()).toEqual(before);
  });

  it('adds, shares, saves and moves nothing through the shared folder', async () => {
    linkFolder(worktree, agentsSkills, outside);
    put(path.join(outside, 'team', 'SKILL.md'), skill('team'));
    put(claudeFile(worktree, 'own'), skill('own'));
    await linkSkills(worktree, CLAUDE_SKILL_DIRS);
    const before = inside();
    expect(() => writeSkill(worktree, { name: 'new', description: 'd', instructions: 'i', scope: 'project' })).toThrow('.agents/skills is a link to a folder outside the project');
    expect((await shareSkills(worktree, CLAUDE_SKILL_DIRS)).skipped).toEqual([{ name: 'own', reason: expect.stringContaining('outside the project') }]);
    await expect(saveSkillFile(worktree, CLAUDE_SKILL_DIRS, claudeFile(worktree, 'team'), skill('team'), skill('team', 'New'))).rejects.toThrow('outside the project');
    await expect(unshareSkill(worktree, CLAUDE_SKILL_DIRS, claudeFile(worktree, 'team'))).rejects.toThrow('outside the project');
    expect(inside()).toEqual(before);
    expect(fs.readFileSync(path.join(outside, 'team', 'SKILL.md'), 'utf-8')).toBe(skill('team'));
    expect(fs.readFileSync(claudeFile(worktree, 'own'), 'utf-8')).toBe(skill('own'));
  });

  it('writes nothing through one skill whose folder is the link, there yet or not', async () => {
    linkFolder(worktree, path.join(claudeSkills, 'team'), outside);
    put(sharedFile(worktree, 'team'), skill('team'));
    linkFolder(worktree, path.join(claudeSkills, 'later'), path.join(home, 'later'));
    fs.rmdirSync(path.join(home, 'later'));
    put(sharedFile(worktree, 'later'), skill('later'));
    const linked = await linkSkills(worktree, CLAUDE_SKILL_DIRS);
    expect(names(linked.skipped)).toEqual(['later', 'team']);
    expect(linked.skipped.find((s) => s.name === 'team')?.reason).toContain('.claude/skills/team');
    expect(inside()).toEqual([]);
    expect(fs.existsSync(path.join(home, 'later'))).toBe(false);
  });

  it('still changes a project skill whose link stays in the project', async () => {
    linkFolder(worktree, claudeSkills, path.join(worktree, 'tools', 'skills'));
    put(claudeFile(worktree, 'own'), skill('own'));
    await saveSkillFile(worktree, CLAUDE_SKILL_DIRS, claudeFile(worktree, 'own'), skill('own'), skill('own', 'New'));
    expect((await shareSkills(worktree, CLAUDE_SKILL_DIRS)).done).toEqual(['own']);
    expect(fs.readFileSync(sharedFile(worktree, 'own'), 'utf-8')).toBe(skill('own', 'New'));
  });
});
