/**
 * Whether threads use a project's own agent settings, where those run
 * something by themselves (ProjectRuns). The user is asked once per project,
 * and later only about what is new or changed. Answers are kept by the
 * repository, so its worktrees share them, one for each thing that runs.
 * What a folder the user already trusts in the agent itself runs when Grove
 * first looks is taken as said yes to.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { forgetProjectTrust, loadProjectTrust, saveProjectTrust } from './app-state.js';
import { logger } from './logger.js';
import type { AgentAdapter, LinkedFolder, PermissionRequest, ProjectRun, ProjectRuns } from './adapters/types.js';

export const USE_THEM = 'Use them';
export const START_WITHOUT = 'Start without them';

/** The most the question lists before "Show all of it". */
const LISTED = 12;
/** The most characters it lists after. */
const FULL_LENGTH = 100_000;
/** Among a project's answers: Grove has looked at the agent's own trust. */
const LOOKED = 'looked';

type Answer = 'use' | 'without';
type Agent = Pick<AgentAdapter, 'projectRuns' | 'trustsProject'>;

/** The git folder of the repository `dir` is in, which its worktrees share,
 *  or the folder itself without one. */
async function repositoryOf(dir: string): Promise<string> {
  const dotGit = path.join(dir, '.git');
  const text = await fs.readFile(dotGit, 'utf8').catch(() => null);
  if (text === null) {
    return path.resolve(await fs.stat(dotGit).then(() => dotGit, () => dir));
  }
  const gitDir = path.resolve(dir, /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1] ?? '.git');
  // A worktree's is <repository>/.git/worktrees/<name>.
  const parent = path.dirname(gitDir);
  return path.basename(parent) === 'worktrees' ? path.dirname(parent) : gitDir;
}

/** What the answers for a folder are kept under. */
export async function projectKey(dir: string): Promise<string> {
  const repository = await repositoryOf(dir);
  return process.platform === 'win32' ? repository.toLowerCase() : repository;
}

/** The first time Grove looks at a project the user trusts in the agent
 *  itself, take what its main folder runs as said yes to, so they aren't
 *  asked twice. Only then, and only from that folder: what a branch adds, or
 *  comes later, is asked about. */
async function takeAgentTrust(agent: Agent, dir: string): Promise<void> {
  const key = await projectKey(dir);
  const saved = loadProjectTrust(key);
  if (saved[LOOKED] || !agent.trustsProject) return;
  const repository = await repositoryOf(dir);
  const main = path.basename(repository) === '.git' ? path.dirname(repository) : dir;
  if (!await agent.trustsProject(main)) return;
  const runs = await agent.projectRuns?.(main);
  const yes = (runs?.entries ?? []).filter((e) => !saved[e.id]).map((e) => [e.id, 'use'] as const);
  saveProjectTrust(key, { ...Object.fromEntries(yes), [LOOKED]: 'use' });
}

/** What the project at `dir` runs, and the user's answer to it: null while
 *  they haven't been asked about some of it, which `ask` then lists. */
export interface ProjectCheck {
  runs: ProjectRuns | null;
  answer: Answer | null;
  ask: ProjectRun[];
  /** They already said yes to the rest. */
  added: boolean;
}

export async function checkProjectSettings(agent: Agent, dir: string, linked: readonly LinkedFolder[] = []): Promise<ProjectCheck> {
  if (!agent.projectRuns) return { runs: null, answer: 'use', ask: [], added: false };
  for (const folder of [dir, ...linked.map((l) => l.path)]) await takeAgentTrust(agent, folder);
  const runs = await agent.projectRuns(dir, linked);
  if (!runs) return { runs, answer: 'use', ask: [], added: false };
  const answers = await Promise.all(runs.entries.map(async (e) => loadProjectTrust(await projectKey(e.folder))[e.id]));
  const unasked = runs.entries.filter((_, i) => !answers[i]);
  const refused = answers.includes('without');
  return {
    runs,
    answer: unasked.length > 0 ? null : refused ? 'without' : 'use',
    // They load together or not at all, so a new yes is one to everything.
    ask: unasked.length > 0 && refused ? runs.entries : unasked,
    added: !refused && unasked.length < runs.entries.length,
  };
}

/** Make a change the user asked for in Settings (adding an MCP server) and
 *  take what it adds to the project's settings as said yes to. */
export async function trustOwnChange(agent: Agent, dir: string, change: () => Promise<void>): Promise<void> {
  const idsNow = async () => (await agent.projectRuns?.(dir))?.entries.map((e) => e.id) ?? [];
  const before = await idsNow().catch(() => null);
  await change();
  if (!before) return;
  // Asked about as usual if this fails.
  const added = (await idsNow().catch(() => [])).filter((id) => !before.includes(id));
  if (added.length > 0) saveProjectTrust(await projectKey(dir), Object.fromEntries(added.map((id) => [id, 'use'])));
}

/** Whether a request made without the user (a commit message, saving memory)
 *  may load the settings of the project at `cwd`: they run nothing, or the
 *  user said to use them. */
export async function mayUseProjectSettings(agent: Agent, cwd: string): Promise<boolean> {
  try {
    return (await checkProjectSettings(agent, cwd)).answer === 'use';
  } catch (e) {
    logger.warn('[project-trust] could not check the project settings, leaving them out:', e);
    return false;
  }
}

/** The question about what checkProjectSettings says to ask, as the thread
 *  shows it. */
export function projectSettingsQuestion({ ask, added, runs }: Pick<ProjectCheck, 'ask' | 'added'> & { runs?: ProjectRuns | null }, agentName: string): PermissionRequest {
  const intro = added
    ? `This project's settings for ${agentName} have more that can run things on your computer without asking. It is new or changed, or Grove Bench didn't look for it before:`
    : runs?.words?.intro ?? `This project's files have settings for ${agentName} that can run things on your computer without asking:`;
  const question = (lines: string[]) => [
    intro,
    ...lines.map((line) => `• ${line}`),
    ...(ask.length > lines.length ? [`• …and ${ask.length - lines.length} more`] : []),
    'Only use them if you trust this project. Grove Bench asks again only about something new or changed.',
  ].join('\n');
  const listed = ask.slice(0, LISTED).map((e) => e.text);
  const whole: string[] = [];
  let length = 0;
  for (const e of ask) {
    const line = e.full ?? e.text;
    length += line.length;
    if (length > FULL_LENGTH) break;
    whole.push(line);
  }
  const cut = ask.length > LISTED || ask.some((e) => e.full);
  return {
    requestId: '',
    // In place of a tool's: Grove asks this one.
    toolName: 'GroveProjectSettings',
    toolUseId: `project-settings-${ask[0]?.id.slice(0, 12)}`,
    toolInput: {},
    toolCategory: 'question',
    toolView: {
      kind: 'question',
      choicesOnly: true,
      questions: [{
        header: 'Project settings',
        question: question(listed),
        ...(cut ? { full: question(whole) } : {}),
        options: [
          { label: USE_THEM, description: 'for every thread in this project' },
          { label: START_WITHOUT, description: runs?.words?.without ?? "all the project's hooks, MCP servers, skills, agents and allow rules stay off. Its CLAUDE.md is still read" },
        ],
      }],
    },
  };
}

/** Forget the user's answers about what the project at `dir` runs, so the next
 *  start asks again. False when there is nothing to ask about. */
export async function forgetProjectAnswers(agent: Agent, dir: string, linked: readonly LinkedFolder[] = []): Promise<boolean> {
  const { runs } = await checkProjectSettings(agent, dir, linked);
  const byProject = new Map<string, string[]>();
  for (const { folder, id } of runs?.entries ?? []) {
    const key = await projectKey(folder);
    byProject.set(key, [...byProject.get(key) ?? [], id]);
  }
  for (const [key, ids] of byProject) forgetProjectTrust(key, ids);
  return byProject.size > 0;
}

/** Save the answer to projectSettingsQuestion. Null when it isn't one of the
 *  choices: nobody answered, or the thread was stopped. `ownTrust`: the agent
 *  has trust of its own to look at (trustsProject). */
export async function saveProjectAnswer(asked: readonly ProjectRun[], response: string, ownTrust = true): Promise<Answer | null> {
  const answer = response === USE_THEM ? 'use' : response === START_WITHOUT ? 'without' : null;
  if (!answer) return null;
  const byProject = new Map<string, Record<string, Answer>>();
  for (const { folder, id } of asked) {
    const key = await projectKey(folder);
    byProject.set(key, { ...byProject.get(key), [id]: answer });
  }
  // Asked by Grove now, so trust given to the agent later says nothing new.
  // Agents share a project's answers: one without trust of its own to look
  // at leaves that for the one that has.
  for (const [key, answers] of byProject) saveProjectTrust(key, { ...answers, ...(ownTrust ? { [LOOKED]: 'use' } : {}) });
  return answer;
}
