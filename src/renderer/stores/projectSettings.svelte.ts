import { projectSettings, settingsKey } from '../../shared/project-settings.js';
import type { ProjectSettings } from '../../shared/types.js';
import { pickedProjectStore } from './pickedProject.svelte.js';
import { store } from './sessions.svelte.js';
import { settingsStore } from './settings.svelte.js';

/** Settings > Projects: which project it shows, and changes to one. */
class ProjectSettingsStore {
  private picked = $state<string | null>(null);

  /** The project shown: the one picked there, else the one picked in the
   *  sidebar, else the open thread's. Null with no projects. */
  get path(): string | null {
    const open = store.sessions.find((s) => s.id === store.activeSessionId)?.repoPath;
    return [this.picked, pickedProjectStore.path, open].find((p) => p && store.repos.includes(p)) ?? store.repos[0] ?? null;
  }

  pick(repoPath: string): void {
    this.picked = repoPath;
  }

  /** Open Settings at a project's own settings. */
  open(repoPath: string): void {
    this.picked = repoPath;
    settingsStore.openAt('projects');
  }

  /** What the panel's copy has for a project. */
  of(repoPath: string): ProjectSettings {
    return projectSettings(settingsStore.draft, repoPath);
  }

  /** Change one setting of a project; undefined goes back to the setting for
   *  every project. */
  set<K extends keyof ProjectSettings>(repoPath: string, key: K, value: ProjectSettings[K]): void {
    const { [key]: _, ...rest } = this.of(repoPath);
    const next: ProjectSettings = value === undefined ? rest : { ...rest, [key]: value };
    const at = settingsKey(settingsStore.draft.projectSettings, repoPath);
    const { [at]: __, ...others } = settingsStore.draft.projectSettings;
    settingsStore.draft.projectSettings = Object.keys(next).length > 0 ? { ...others, [at]: next } : others;
  }

  /** Set the mode an agent's new threads start in here, or null for the
   *  agent's own default. */
  setPermissionMode(repoPath: string, agentId: string, mode: string | null): void {
    const { [agentId]: _, ...rest } = this.of(repoPath).permissionModes ?? {};
    const modes = mode ? { ...rest, [agentId]: mode } : rest;
    this.set(repoPath, 'permissionModes', Object.keys(modes).length > 0 ? modes : undefined);
  }
}

export const projectSettingsStore = new ProjectSettingsStore();
