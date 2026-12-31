import { CONTROL_IDS, type GroveBenchSettings, type ProjectSettings } from './types.js';

type Projects = Pick<GroveBenchSettings, 'projectSettings'>;

/** What the user set for one project, or nothing. */
export function projectSettings(settings: Projects, repoPath: string): ProjectSettings {
  return settings.projectSettings?.[repoPath] ?? {};
}

/** The base branch the user chose for a project: its own, else the one for
 *  every project. Empty = the repository's default branch. */
export function chosenBaseBranch(settings: Projects & Pick<GroveBenchSettings, 'defaultBaseBranch'>, repoPath: string): string {
  return projectSettings(settings, repoPath).baseBranch?.trim() || settings.defaultBaseBranch?.trim() || '';
}

/** How a project's branches are named: its own rule, else the one for every
 *  project. Empty = like the repository's recent branches. */
export function branchNamingRule(settings: Projects & Pick<GroveBenchSettings, 'branchNamingRule'>, repoPath: string): string {
  return projectSettings(settings, repoPath).branchNamingRule?.trim() || settings.branchNamingRule?.trim() || '';
}

/** The permission mode an agent's new threads in a project start in: the
 *  project's, else the agent's. Undefined = the agent's own default. */
export function savedPermissionMode(settings: Projects & Pick<GroveBenchSettings, 'adapterDefaults'>, repoPath: string, agentId: string): string | undefined {
  return projectSettings(settings, repoPath).permissionModes?.[agentId]
    || settings.adapterDefaults?.[agentId]?.[CONTROL_IDS.permissionMode];
}

/** Files Grove writes into a worktree itself, in lower case. Never copied:
 *  the project's own Claude Code settings can run hooks, which Grove asks
 *  about first (project-trust.ts). */
export const WRITTEN_BY_GROVE: readonly string[] = ['.claude/settings.local.json'];

/** A pattern as it is saved and matched: with `/`, and no `./` in front. */
export function copyPattern(typed: string): string {
  return typed.trim().replaceAll('\\', '/').replace(/^(\.\/+)+/, '');
}

/** Why a pattern can't name files to copy into a worktree, or null. */
export function copyPatternError(pattern: string): string | null {
  const p = copyPattern(pattern);
  if (!p || p === '.') return 'Type a file, such as .env.';
  if (p.startsWith('/') || p.startsWith('~') || /^[a-z]:/i.test(p)) return "Use a path inside the project, such as apps/web/.env, not a full path.";
  if (p.split('/').includes('..')) return 'Only files inside the project can be copied.';
  if (p.split('/').includes('.git')) return "Git's own files can't be copied.";
  if (WRITTEN_BY_GROVE.includes(p.toLowerCase())) return 'Grove Bench writes this file itself in each new worktree.';
  return null;
}
