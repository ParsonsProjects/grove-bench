import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, LinkedCheckout } from '../shared/types.js';
import type { PermissionRequest, PermissionResponse } from './adapters/types.js';

vi.mock('./link-project.js', () => ({ folderKey: (p: string) => path.resolve(p) }));

const { isPathInside } = await import('./agent-utils.js');
const { LEAVE_IT, LINK_IT, SessionProjectLinks } = await import('./session-project-links.js');
type Host = Parameters<InstanceType<typeof SessionProjectLinks>['link']>[0];

const code = path.resolve('/code');
const app = path.join(code, 'app');
const api = path.join(code, 'api');
const nested = path.join(api, 'packages', 'sdk');
/** A repository the user never added to Grove. */
const other = path.join(code, 'other');
const apiWorktree = path.resolve('/wt/api1');
const apiLink: LinkedCheckout = { repoPath: api, path: apiWorktree, branch: 'feat' };

const said = (message: string): PermissionResponse => ({ behavior: 'deny', message });

let session: { worktreePath: string; repoPath: string; branch: string; linked: LinkedCheckout[]; limits: { turn: object | null } };
let asked: PermissionRequest[];
let ask: ReturnType<typeof vi.fn<(request: PermissionRequest, signal: AbortSignal) => Promise<PermissionResponse>>>;
let link: ReturnType<typeof vi.fn<Host['link']>>;
let host: Host;

beforeEach(() => {
  session = { worktreePath: path.resolve('/wt/a1'), repoPath: app, branch: 'feat', linked: [], limits: { turn: {} } };
  asked = [];
  ask = vi.fn(async (request) => { asked.push(request); return said(LINK_IT); });
  link = vi.fn(async (repoPath) => {
    const made = { ...apiLink, repoPath };
    session.linked = [...session.linked, made];
    return { link: made, links: session.linked };
  });
  host = {
    session: session as unknown as Host['session'],
    projects: async () => [api, nested],
    repoOf: async (p, known) => {
      const repoPath = [...known, other].filter((repo) => isPathInside(repo, p)).sort((a, b) => b.length - a.length).at(0);
      return repoPath ? { repoPath, folder: repoPath } : null;
    },
    leaveAlone: async () => false,
    hasCommits: async () => true,
    workingDirectories: () => [path.resolve('/shared')],
    beingAdded: () => false,
    ask, link,
  };
});

const edit = (links: InstanceType<typeof SessionProjectLinks>, file: string, signal?: AbortSignal) =>
  links.beforeEdit(host, [file], { toolUseId: 't1', tellsAgent: true, signal });

describe('project_link', () => {
  it('asks the user, links the project and says where to work', async () => {
    const links = new SessionProjectLinks([]);
    const answer = await links.link(host, 'api', 'The app needs\na new endpoint');
    expect(answer).toContain('now also works in api');
    expect(answer).toContain(apiWorktree);
    expect(answer).toContain(`never in the project's own folder (${api})`);
    expect(link).toHaveBeenCalledWith(api, expect.any(Function));
    const view = asked[0].toolView as { questions: { question: string; options: { label: string }[] }[] };
    expect(asked[0]).toMatchObject({ toolCategory: 'question', mustAsk: true, toolInput: { path: api } });
    expect(view.questions[0].question).toContain('Its reason: The app needs a new endpoint');
    expect(view.questions[0].options.map((o) => o.label)).toEqual([LINK_IT, LEAVE_IT]);
  });

  it('answers for a project the thread already works in without asking', async () => {
    session.linked = [apiLink];
    expect(await new SessionProjectLinks([]).link(host, 'api')).toContain('already works in api');
    expect(ask).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
  });

  it('names the projects when it is given one that is not there', async () => {
    await expect(new SessionProjectLinks([]).link(host, 'nope')).rejects.toThrow('api');
    expect(ask).not.toHaveBeenCalled();
  });

  it('takes any git repository by its path, and says it was never added', async () => {
    const links = new SessionProjectLinks([]);
    expect(await links.link(host, path.join(other, 'src'))).toContain('now also works in other');
    expect(link).toHaveBeenCalledWith(other, expect.any(Function));
    const { question } = (asked[0].toolView as { questions: { question: string }[] }).questions[0];
    expect(question).toContain(`isn't one of your projects in Grove Bench: ${other}`);
    expect(question).toContain("can run the repository's own code");
    await links.link(host, api);
    expect((asked[1].toolView as { questions: { question: string }[] }).questions[0].question).toContain('another of your projects');
  });

  it("finds one it works in by its name, though it isn't one of the projects", async () => {
    session.linked = [{ ...apiLink, repoPath: other }];
    const links = new SessionProjectLinks([]);
    expect(await links.link(host, 'other')).toContain('already works in other');
    await expect(links.link(host, 'nope')).rejects.toThrow('give its full path');
  });

  it("says why a path can't be linked, without asking", async () => {
    const links = new SessionProjectLinks([]);
    await expect(links.link(host, path.resolve('/nowhere'))).rejects.toThrow('found no git repository at');
    await expect(links.link(host, app)).rejects.toThrow("this thread's own project");
    host.hasCommits = async () => false;
    await expect(links.link(host, other)).rejects.toThrow('no commits yet');
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks once for each project: a no holds', async () => {
    ask.mockResolvedValue(said(LEAVE_IT));
    const links = new SessionProjectLinks([]);
    await expect(links.link(host, 'api')).rejects.toThrow("doesn't want this thread to work in api");
    session.limits.turn = {};
    await expect(links.link(host, 'api')).rejects.toThrow("doesn't want");
    expect(await edit(links, path.join(api, 'a.ts'))).toContain("doesn't want");
    expect(ask).toHaveBeenCalledTimes(1);
    await expect(links.link(host, 'sdk')).rejects.toThrow();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('knows a no from the history of a thread opened again', async () => {
    const history = [
      { type: 'permission_request', requestId: 'r1', toolName: 'GroveLinkProject', toolInput: { path: api }, toolUseId: 't' },
      { type: 'permission_resolved', requestId: 'r1', decision: 'deny', message: LEAVE_IT },
      { type: 'permission_request', requestId: 'r2', toolName: 'GroveLinkProject', toolInput: { path: nested }, toolUseId: 't' },
      { type: 'permission_resolved', requestId: 'r2', decision: 'deny', message: 'The turn was stopped' },
    ] as unknown as AgentEvent[];
    const links = new SessionProjectLinks(history);
    await expect(links.link(host, 'api')).rejects.toThrow("doesn't want");
    expect(ask).not.toHaveBeenCalled();
    await links.link(host, 'sdk');
    expect(ask).toHaveBeenCalledTimes(1);

    // Saved, as a rewind or /clear takes it out of the history.
    const save = vi.fn();
    new SessionProjectLinks(history, [], save);
    expect(save).toHaveBeenCalledExactlyOnceWith([api]);
    new SessionProjectLinks(history, [api], save);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("names one that shares its folder's name with another project by its parent folder too", async () => {
    session.repoPath = path.join(path.resolve('/mine'), 'api');
    expect(await new SessionProjectLinks([]).link(host, api)).toContain('now also works in code/api.');
    expect(asked[0].toolInput).toEqual({ project: 'code/api', path: api });
    expect(JSON.stringify(asked[0].toolView)).toContain('change files in code/api, another of your projects');
  });

  it('saves a no, which holds without the history', async () => {
    ask.mockResolvedValue(said(LEAVE_IT));
    const save = vi.fn();
    await expect(new SessionProjectLinks([], [], save).link(host, 'api')).rejects.toThrow("doesn't want");
    expect(save).toHaveBeenCalledExactlyOnceWith([api]);

    ask.mockClear();
    await expect(new SessionProjectLinks([], [api], save).link(host, 'api')).rejects.toThrow("doesn't want");
    expect(ask).not.toHaveBeenCalled();
    host.beingAdded = () => true;
    await new SessionProjectLinks([], [api], save).link(host, 'api');
    expect(session.linked).toHaveLength(1);
  });

  it('asks again in a later turn when nobody answered, not in the same one', async () => {
    ask.mockResolvedValueOnce(said('No answer in time'));
    const links = new SessionProjectLinks([]);
    await expect(links.link(host, 'api')).rejects.toThrow('No answer in time');
    await expect(links.link(host, 'api')).rejects.toThrow("hasn't answered");
    expect(ask).toHaveBeenCalledTimes(1);
    session.limits.turn = {};
    await links.link(host, 'api');
    expect(link).toHaveBeenCalledTimes(1);
  });

  it("doesn't ask about one the user is adding by hand, even after a no", async () => {
    ask.mockResolvedValueOnce(said(LEAVE_IT));
    const links = new SessionProjectLinks([]);
    await expect(links.link(host, 'api')).rejects.toThrow("doesn't want");
    host.beingAdded = (repo) => repo === api;
    expect(await links.link(host, 'api')).toContain(apiWorktree);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('tries a link that failed again without asking again', async () => {
    link.mockRejectedValueOnce(new Error('feat is checked out elsewhere.'));
    const links = new SessionProjectLinks([]);
    await expect(links.link(host, 'api')).rejects.toThrow('feat is checked out elsewhere.');
    await links.link(host, 'api');
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('shares one question between calls, and drops it only once none waits', async () => {
    let signal!: AbortSignal;
    ask.mockImplementation((_request, s) => {
      signal = s;
      return new Promise((resolve) => s.addEventListener('abort', () => resolve(said('Stopped'))));
    });
    const links = new SessionProjectLinks([]);
    const [one, two] = [new AbortController(), new AbortController()];
    const calls = [links.link(host, 'api', undefined, one.signal), edit(links, path.join(api, 'a.ts'), two.signal)];
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 5));
    one.abort();
    expect(signal.aborted).toBe(false);
    two.abort();
    expect(signal.aborted).toBe(true);
    await expect(calls[0]).rejects.toThrow('Stopped');
    expect(await calls[1]).toBe('Stopped');
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('knows whether the agent will hear of it', async () => {
    const links = new SessionProjectLinks([]);
    const abort = new AbortController();
    link.mockImplementation(async (repoPath, told) => {
      expect(told()).toBe(true);
      abort.abort();
      expect(told()).toBe(false);
      return { link: { ...apiLink, repoPath }, links: [] };
    });
    await links.link(host, 'api', undefined, abort.signal);
    link.mockImplementation(async (repoPath, told) => {
      expect(told()).toBe(false);
      return { link: { ...apiLink, repoPath }, links: [] };
    });
    await links.beforeEdit(host, [path.join(nested, 'a.ts')], { toolUseId: 't', tellsAgent: false });
    expect(link).toHaveBeenCalledTimes(2);
  });
});

describe('an edit in another project', () => {
  it('links the project on a yes, and gives the file in its worktree', async () => {
    const refusal = await edit(new SessionProjectLinks([]), path.join(api, 'src', 'a.ts'));
    expect(refusal).toContain('did not run');
    expect(refusal).toContain(path.join(apiWorktree, 'src', 'a.ts'));
    expect(asked[0].toolUseId).toBe('t1');
  });

  it("asks about a repository the user never added, and names the file by its place in the checkout it is in", async () => {
    const worktree = path.join(code, 'other-fix');
    host.repoOf = async () => ({ repoPath: other, folder: worktree });
    const refusal = await edit(new SessionProjectLinks([]), path.join(worktree, 'src', 'a.ts'));
    expect(link).toHaveBeenCalledWith(other, expect.any(Function));
    expect(refusal).toContain(path.join(apiWorktree, 'src', 'a.ts'));
  });

  it("leaves alone other threads' worktrees, throwaway clones and a repository with no commit", async () => {
    const links = new SessionProjectLinks([]);
    host.leaveAlone = vi.fn(async (_repo, added) => !added);
    expect(await edit(links, path.join(other, 'a.ts'))).toBeNull();
    host.leaveAlone = async () => false;
    host.hasCommits = async () => false;
    expect(await edit(links, path.join(other, 'a.ts'))).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it('goes by the nearest project', async () => {
    await edit(new SessionProjectLinks([]), path.join(nested, 'a.ts'));
    expect(link).toHaveBeenCalledWith(nested, expect.any(Function));
  });

  it("doesn't take the user's home, or a folder that holds the thread's own, for a project it edits", async () => {
    host.projects = async () => [os.homedir(), path.resolve('/wt')];
    const links = new SessionProjectLinks([]);
    expect(await edit(links, path.join(os.homedir(), '.claude', 'plans', 'a.md'))).toBeNull();
    expect(await edit(links, path.resolve('/wt/notes.md'))).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it("refuses an edit in any other checkout of a project it works in, and says where to make it", async () => {
    session.linked = [apiLink];
    const links = new SessionProjectLinks([]);
    const at = path.join(apiWorktree, 'src', 'a.ts');
    expect(await edit(links, path.join(api, 'src', 'a.ts'))).toContain(at);
    // The user's own second worktree of it, and it isn't one of the projects.
    const second = path.join(code, 'api-fix');
    host.repoOf = async () => ({ repoPath: api, folder: second });
    host.projects = async () => [];
    host.leaveAlone = vi.fn(async (_repo, added) => !added);
    expect(await edit(links, path.join(second, 'src', 'a.ts'))).toContain(at);
    // Another thread's worktree of it goes by the mode, as before.
    host.leaveAlone = async () => true;
    expect(await edit(links, path.join(second, 'src', 'a.ts'))).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it('leaves alone files that are nobody else\'s', async () => {
    session.linked = [apiLink];
    const links = new SessionProjectLinks([]);
    for (const file of [
      path.join(session.worktreePath, 'a.ts'), path.join(apiWorktree, 'a.ts'), path.resolve('/shared/a.ts'),
      path.join(app, 'a.ts'), path.resolve('/tmp/a.ts'), path.join(code, 'api-old', 'a.ts'),
    ]) expect(await edit(links, file), file).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });
});
