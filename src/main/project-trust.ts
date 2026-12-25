/**
 * Whether threads use a project's own agent settings, where those run
 * something without asking (ProjectRuns). The user is asked once per
 * project, and again when what they run changes. The answer is kept by the
 * repository, so its worktrees share it, with the fingerprint of what was
 * shown.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadProjectTrust, saveProjectTrust } from './app-state.js';
import { logger } from './logger.js';
import type { AgentAdapter, PermissionRequest, ProjectRuns } from './adapters/types.js';

export const USE_THEM = 'Use them';
export const START_WITHOUT = 'Start without them';

/** What the answer for a folder is kept under: its repository's git folder,
 *  which its worktrees share, or the folder itself without one. */
export async function projectKey(dir: string): Promise<string> {
  const key = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const dotGit = path.join(dir, '.git');
  const text = await fs.readFile(dotGit, 'utf8').catch(() => null);
  if (text === null) {
    return key(await fs.stat(dotGit).then(() => dotGit, () => dir));
  }
  const gitDir = path.resolve(dir, /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1] ?? '.git');
  // A worktree's is <repository>/.git/worktrees/<name>.
  const parent = path.dirname(gitDir);
  return key(path.basename(parent) === 'worktrees' ? path.dirname(parent) : gitDir);
}

/** The user's answer for these settings in the project `dir` is in, or null
 *  when they haven't been asked about them. */
export async function projectAnswer(dir: string, runs: ProjectRuns): Promise<'use' | 'without' | null> {
  return loadProjectTrust(await projectKey(dir))[runs.fingerprint] ?? null;
}

/** Whether a request made without the user (a commit message, saving memory)
 *  may load the settings of the project at `cwd`: they run nothing, or the
 *  user said to use them. */
export async function mayUseProjectSettings(adapter: Pick<AgentAdapter, 'projectRuns'>, cwd: string): Promise<boolean> {
  try {
    const runs = await adapter.projectRuns?.(cwd);
    return !runs || (await projectAnswer(cwd, runs)) === 'use';
  } catch (e) {
    logger.warn('[project-trust] could not check the project settings, leaving them out:', e);
    return false;
  }
}

/** The question, as the thread shows it. */
export function projectSettingsQuestion(runs: ProjectRuns, agentName: string): PermissionRequest {
  return {
    requestId: '',
    // In place of a tool's: Grove asks this one.
    toolName: 'GroveProjectSettings',
    toolUseId: `project-settings-${runs.fingerprint.slice(0, 12)}`,
    toolInput: {},
    toolCategory: 'question',
    toolView: {
      kind: 'question',
      choicesOnly: true,
      questions: [{
        header: 'Project settings',
        question: [
          `This project's files have settings for ${agentName} that can run on your computer without asking:`,
          ...runs.items.map((item) => `• ${item}`),
          'Only use them if you trust this project. Grove Bench asks again if they change.',
        ].join('\n'),
        options: [
          { label: USE_THEM, description: 'for every thread in this project' },
          { label: START_WITHOUT, description: "the project's hooks, MCP servers, skills and agents stay off. Its CLAUDE.md is still read" },
        ],
      }],
    },
  };
}

/** Save the answer to projectSettingsQuestion. Null when it isn't one of the
 *  choices: nobody answered, or the thread was stopped. */
export async function saveProjectAnswer(dir: string, runs: ProjectRuns, answer: string): Promise<'use' | 'without' | null> {
  const choice = answer === USE_THEM ? 'use' : answer === START_WITHOUT ? 'without' : null;
  if (choice) saveProjectTrust(await projectKey(dir), runs.fingerprint, choice);
  return choice;
}
