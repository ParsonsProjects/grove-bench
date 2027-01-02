/**
 * An agent whose work reaches into another project, any git repository, one
 * added to Grove or not: it asks to work there too (grove-projects'
 * project_link), or an edit it is about to make lands in its folder. Either
 * way Grove asks the user, once for each project in a thread, and a yes links
 * the project: the thread gets its own worktree of it (link-project.ts), so
 * the project's own folder is left alone (docs/linked-projects-plan.md).
 * Grove asks, not the agent, so it is the same for every agent and in every
 * mode.
 */
import os from 'node:os';
import path from 'node:path';
import type { AgentEvent, LinkedCheckout } from '../shared/types.js';
import { drawnLine } from '../shared/drawn-text.js';
import { projectName } from '../shared/project-name.js';
import { errorMessage } from '../shared/error-message.js';
import type { PermissionRequest, PermissionResponse } from './adapters/types.js';
import { isPathInside } from './agent-utils.js';
import { resolveProject } from './follow-ups.js';
import type { FoundRepo } from './git-repo-of.js';
import { folderKey, type MadeLink } from './link-project.js';
import { linkedProjectNotes } from './linked-projects.js';
import { linkedWorktreeRules } from './session-config.js';
import type { ManagedSession } from './session-types.js';

/** The two answers. The user's comes back as the one they picked. */
export const LINK_IT = 'Add it to this thread';
export const LEAVE_IT = 'Not in this thread';

/** In place of a tool's name: Grove asks this one. */
const QUESTION = 'GroveLinkProject';

const REASON_MAX = 300;

/** What the agent is given of a project: its worktree, or why it has none. */
type Outcome = { link: LinkedCheckout; warning?: string } | { refusal: string };

interface Pending {
  outcome: Promise<Outcome>;
  /** Calls waiting on it. The question goes once none does. */
  waiting: number;
  nobodyWaits: AbortController;
}

/** What the thread's agent run provides (agent-session.ts). */
export interface ProjectLinksHost {
  session: Pick<ManagedSession, 'worktreePath' | 'repoPath' | 'branch' | 'linked' | 'limits'>;
  /** The user's other git projects, as they are now. */
  projects(): Promise<readonly string[]>;
  /** The git repository a path is in, whether the user added it or not. */
  repoOf(p: string, projects: readonly string[]): Promise<FoundRepo | null>;
  /** Not one to ask about when it is edited: another thread's worktree, or in
   *  the system's temporary folder a repository the user hasn't added, or a
   *  scratch worktree of any. */
  leaveAlone(repo: FoundRepo, added: boolean): Promise<boolean>;
  hasCommits(repoPath: string): Promise<boolean>;
  /** Folders outside the worktree the user lets the agent work in. */
  workingDirectories(): readonly string[];
  /** The user is adding it to the thread by hand: they have said yes. */
  beingAdded(repoPath: string): boolean;
  ask(request: PermissionRequest, signal: AbortSignal): Promise<PermissionResponse>;
  /** Make the link and hand it to the agent. `told`: whether the agent has
   *  heard, or will as its call ends. Read once the link is made. */
  link(repoPath: string, told: () => boolean): Promise<MadeLink>;
}

interface Asker {
  /** One of the user's projects in Grove. */
  added: boolean;
  /** The project's, told apart from the others the user has. */
  name: string;
  /** Shown to the user under the question. */
  why: string | null;
  toolUseId: string;
  /** The agent gets the answer as its call's. */
  tellsAgent: boolean;
  signal?: AbortSignal;
}

/** The folders of the projects the user kept out of a thread, from its
 *  history: threads from before those were saved have them only there. */
function keptOut(history: readonly AgentEvent[]): string[] {
  const asked = new Map<string, string>();
  const out: string[] = [];
  for (const event of history) {
    if (event.type === 'permission_request' && event.toolName === QUESTION) {
      asked.set(event.requestId, String((event.toolInput as { path?: unknown }).path));
    } else if (event.type === 'permission_resolved' && event.message === LEAVE_IT) {
      const project = asked.get(event.requestId);
      if (project) out.push(project);
    }
  }
  return out;
}

function question(repoPath: string, branch: string, { added, name: named, why, toolUseId }: Asker): PermissionRequest {
  const name = drawnLine(named);
  return {
    requestId: '',
    toolName: QUESTION,
    toolUseId,
    toolInput: { project: name, path: repoPath },
    toolCategory: 'question',
    mustAsk: true,
    toolView: {
      kind: 'question',
      choicesOnly: true,
      questions: [{
        header: 'Another project',
        question: [
          added ? `The agent wants to change files in ${name}, another of your projects.`
            : `The agent wants to change files in ${name}, a git repository that isn't one of your projects in Grove Bench: ${drawnLine(repoPath)}`,
          ...(why ? [why] : []),
          `Grove Bench would make this thread its own worktree of ${name}, on the branch ${branch}. Your ${name} folder stays as it is.`,
          ...(added ? [] : [`Setting that up can run the repository's own code, such as its git hooks and what its packages install.`]),
        ].join('\n'),
        options: [
          { label: LINK_IT, description: `the agent works in ${name} through that worktree` },
          { label: LEAVE_IT, description: `its edits to files in ${name} are refused. You can still add ${name} yourself, from the project's name at the top of the thread${added ? '' : ", once it's one of your projects"}` },
        ],
      }],
    },
  };
}

/** One thread's, for as long as it is open. */
export class SessionProjectLinks {
  /** By project (folderKey), as are the rest. */
  private readonly pending = new Map<string, Pending>();
  private readonly refused: Set<string>;
  /** Agreed to, but the link failed: tried again without asking. */
  private readonly agreed = new Set<string>();
  /** Not answered, and the turn that asked: that turn doesn't ask again. */
  private readonly unanswered = new Map<string, object>();

  /** `saved`: the projects the user kept out of the thread before, which
   *  aren't asked about again. `save` keeps ones not among them. */
  constructor(history: readonly AgentEvent[], saved: readonly string[] = [], private readonly save: (repoPaths: string[]) => void = () => {}) {
    this.refused = new Set(saved.map(folderKey));
    const unsaved = keptOut(history).filter((p) => !this.refused.has(folderKey(p)));
    for (const p of unsaved) this.refused.add(folderKey(p));
    if (unsaved.length > 0) save(unsaved);
  }

  /** project_link (ProjectOperations.link). */
  async link(host: ProjectLinksHost, project: string, reason?: string, signal?: AbortSignal): Promise<string> {
    const { repoPath, added, name } = await this.named(host, project);
    const had = this.linkOf(host, repoPath);
    const said = reason ? drawnLine(reason).slice(0, REASON_MAX) : '';
    const outcome = had ? { link: had } : await this.settle(host, repoPath, {
      added,
      name,
      why: said ? `Its reason: ${said}` : null,
      toolUseId: `link-project-${crypto.randomUUID()}`,
      tellsAgent: true,
      signal,
    });
    if ('refusal' in outcome) throw new Error(outcome.refusal);
    return `This thread ${had ? 'already' : 'now also'} works in ${name}. ${describe(outcome, name)}`;
  }

  /** The project an agent named: one of the user's by its name, or any git
   *  repository by its path. */
  private async named(host: ProjectLinksHost, project: string): Promise<{ repoPath: string; added: boolean; name: string }> {
    const { session } = host;
    const projects = await host.projects();
    const at = project.trim();
    // One it works in may not be one of the user's projects.
    const others = [...projects, ...session.linked.map((l) => l.repoPath).filter((repo) => !projects.includes(repo))];
    if (!path.isAbsolute(at)) {
      try {
        const repoPath = resolveProject(at, others);
        return { repoPath, added: projects.includes(repoPath), name: projectName(repoPath, [session.repoPath, ...others]) };
      } catch (e) {
        throw new Error(`${errorMessage(e)} For a git repository that isn't one of them, give its full path.`, { cause: e });
      }
    }
    const found = await host.repoOf(at, [session.repoPath, ...others]);
    if (!found) throw new Error(`Grove Bench found no git repository at ${at}. It doesn't look on network paths, so one there has to be added as a project first.`);
    const { repoPath } = found;
    if (folderKey(repoPath) === folderKey(session.repoPath)) throw new Error(`${at} is in this thread's own project. Work on it in the thread's own folder, ${session.worktreePath}.`);
    if (!this.linkOf(host, repoPath) && !(await host.hasCommits(repoPath))) {
      throw new Error(`${path.basename(repoPath)} has no commits yet, so it can't have a worktree. Work in its own folder.`);
    }
    return { repoPath, added: projects.includes(repoPath), name: projectName(repoPath, [session.repoPath, ...others]) };
  }

  /** An edit about to run (AdapterConfig.beforeProjectEdit). */
  async beforeEdit(host: ProjectLinksHost, files: readonly string[], asker: Omit<Asker, 'why' | 'added' | 'name'>): Promise<string | null> {
    const { session } = host;
    const own = [session.worktreePath, ...session.linked.map((l) => l.path), ...host.workingDirectories()];
    const outside = files.filter((file) => !own.some((dir) => isPathInside(dir, file)));
    if (outside.length === 0) return null;
    // Not one that holds the thread's own folders or the user's home, such as
    // a home folder kept in git: the agents and other programs keep their
    // own files under it.
    const holds = [...own, os.homedir()];
    const projects = await host.projects();
    const known = [session.repoPath, ...session.linked.map((l) => l.repoPath), ...projects];
    for (const file of outside) {
      const found = await host.repoOf(file, known);
      // Its own project's folder: nothing to ask.
      if (!found || found.repoPath === session.repoPath) continue;
      const { repoPath, folder } = found;
      if (holds.some((dir) => isPathInside(repoPath, dir) || isPathInside(folder, dir))) continue;
      const had = this.linkOf(host, repoPath);
      const added = projects.includes(repoPath) || !!had;
      if (await host.leaveAlone(found, added)) continue;
      const rel = path.relative(folder, file);
      const name = projectName(repoPath, known);
      // It works there already, through a worktree: not in the project's own
      // folder (tool-policy.ts), nor in another checkout the user has of it.
      if (had) return `This edit did not run: this thread works in ${name} through its own worktree, so make the edit there instead, at ${path.join(had.path, rel)}.`;
      // Nor one without a commit, such as a project the agent is starting:
      // it can have no worktree.
      if (!(await host.hasCommits(repoPath))) continue;
      const outcome = await this.settle(host, repoPath, { ...asker, added, name, why: `It is about to edit ${drawnLine(rel)} there.` });
      if ('refusal' in outcome) return outcome.refusal;
      return `This edit did not run: ${name}'s own folder isn't yours to edit. This thread now also works in ${name}, so make the edit in its worktree instead, at ${path.join(outcome.link.path, rel)}. ${describe(outcome, name)}`;
    }
    return null;
  }

  private linkOf(host: ProjectLinksHost, repoPath: string): LinkedCheckout | undefined {
    return host.session.linked.find((l) => folderKey(l.repoPath) === folderKey(repoPath));
  }

  /** The user's answer about a project, asked for if they haven't given one,
   *  with the link made on a yes. Calls that come meanwhile share it. */
  private async settle(host: ProjectLinksHost, repoPath: string, asker: Asker): Promise<Outcome> {
    const key = folderKey(repoPath);
    const { name } = asker;
    if (this.refused.has(key) && !host.beingAdded(repoPath)) return { refusal: keptOutMessage(name) };
    const { turn } = host.session.limits;
    if (turn && this.unanswered.get(key) === turn) {
      return { refusal: `The user hasn't answered whether this thread may work in ${name}, so nothing was changed there. Carry on with what doesn't need it, or finish and say what is waiting for their answer.` };
    }
    let pending = this.pending.get(key);
    if (!pending) {
      const nobodyWaits = new AbortController();
      const told = () => asker.tellsAgent && !asker.signal?.aborted && !!turn && host.session.limits.turn === turn;
      pending = {
        waiting: 0,
        nobodyWaits,
        outcome: this.askAndLink(host, repoPath, asker, nobodyWaits.signal, told).finally(() => this.pending.delete(key)),
      };
      this.pending.set(key, pending);
    }
    const { outcome, nobodyWaits } = pending;
    const joined = pending;
    joined.waiting++;
    const leave = () => { if (--joined.waiting === 0) nobodyWaits.abort(); };
    if (asker.signal?.aborted) leave();
    else asker.signal?.addEventListener('abort', leave, { once: true });
    try {
      return await outcome;
    } finally {
      asker.signal?.removeEventListener('abort', leave);
    }
  }

  private async askAndLink(host: ProjectLinksHost, repoPath: string, asker: Asker, signal: AbortSignal, told: () => boolean): Promise<Outcome> {
    const key = folderKey(repoPath);
    const { name } = asker;
    if (!this.agreed.has(key) && !host.beingAdded(repoPath)) {
      const { turn } = host.session.limits;
      const response = await host.ask(question(repoPath, host.session.branch, asker), signal);
      const answer = response.behavior === 'deny' ? response.message : '';
      if (answer === LEAVE_IT) {
        this.refused.add(key);
        this.save([repoPath]);
        return { refusal: keptOutMessage(name) };
      }
      if (answer !== LINK_IT) {
        // Nobody there, or the turn was stopped.
        if (turn && !signal.aborted) this.unanswered.set(key, turn);
        return { refusal: answer || `The user didn't say whether this thread may work in ${name}.` };
      }
      this.agreed.add(key);
    }
    try {
      const made = await host.link(repoPath, told);
      this.agreed.delete(key);
      return made;
    } catch (e) {
      return { refusal: `The user agreed that this thread works in ${name} too, but its worktree couldn't be made: ${errorMessage(e)} Don't edit files in ${name}'s own folder (${repoPath}) instead. Tell the user what is in the way.` };
    }
  }
}

const keptOutMessage = (name: string) =>
  `The user doesn't want this thread to work in ${name}, so nothing was changed there. Don't try to change files in it another way, such as with a shell command. `
  + 'Carry on without it, and tell the user what is left to do there.';

/** Where the agent works in a project it was just given. CLAUDE.md is named
 *  for every agent: none loads one from a folder it gets part way. */
function describe({ link, warning }: { link: LinkedCheckout; warning?: string }, name: string): string {
  const [note] = linkedProjectNotes([link], false, []);
  return [
    `Its worktree for this thread is at ${link.path}, on the branch ${link.branch}.`,
    ...linkedWorktreeRules({ ...note, name }),
    ...(warning ? [`Setting it up didn't all work: ${warning}`] : []),
  ].join('\n');
}
