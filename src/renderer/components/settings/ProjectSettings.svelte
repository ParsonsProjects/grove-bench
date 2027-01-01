<script lang="ts">
  /**
   * One project's own settings, over the ones for every project. A field left
   * empty uses those, and says what they are.
   */
  import { store } from '../../stores/sessions.svelte.js';
  import { settingsStore } from '../../stores/settings.svelte.js';
  import { agentsStore } from '../../stores/agents.svelte.js';
  import { projectSettingsStore } from '../../stores/projectSettings.svelte.js';
  import { copyPattern, copyPatternError } from '../../../shared/project-settings.js';
  import { errorMessage } from '../../../shared/error-message.js';
  import { CONTROL_IDS, type ControlDescriptor, type ProjectCopyFiles } from '../../../shared/types.js';
  import type { SettingsSectionId } from '../../lib/settings-search.js';
  import * as Select from '$lib/components/ui/select/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import SettingRow from './SettingRow.svelte';
  import SettingsGroup from './SettingsGroup.svelte';
  import ListSetting from './ListSetting.svelte';

  let { ongoto }: { ongoto: (section: SettingsSectionId) => void } = $props();

  const repo = $derived(projectSettingsStore.path);
  const own = $derived(repo ? projectSettingsStore.of(repo) : {});
  const missing = $derived(!!repo && store.isMissingProject(repo));
  const hasGit = $derived(!!repo && !missing && !store.isFolderProject(repo));

  // ── Branches ──
  let detected = $state('');
  let branches = $state.raw<string[] | null>(null);
  $effect(() => {
    const path = hasGit ? repo : null;
    detected = '';
    branches = null;
    if (!path) return;
    let stale = false;
    void window.groveBench.getDefaultBranch(path).then((b) => { if (!stale) detected = b; }, () => { /* no hint */ });
    void window.groveBench.listBranches(path, { fetch: false }).then((b) => { if (!stale) branches = b; }, () => { /* not checked */ });
    return () => { stale = true; };
  });
  const base = $derived(own.baseBranch?.trim() ?? '');
  const unknownBase = $derived(!!base && !!branches && !branches.includes(base));

  // ── Permission mode ──
  /** The Select's value for the agent's own default: an empty one reads as
   *  nothing picked. */
  const DEFAULT = '_default';
  let modeControls = $state.raw<Record<string, ControlDescriptor | undefined>>({});
  const agents = $derived(agentsStore.offered(settingsStore.draft.enabledAlphaAgents).filter((a) => modeControls[a.id]));
  // By value: other edits replace the draft without changing the models.
  const modelsKey = $derived(JSON.stringify(settingsStore.draft.defaultModels ?? {}));
  $effect(() => {
    const models = JSON.parse(modelsKey) as Record<string, string>;
    const list = agentsStore.list;
    let stale = false;
    void Promise.all(list.map(async (a) => {
      const controls = await window.groveBench.getAdapterControls(a.id, models[a.id] || null).catch(() => [] as ControlDescriptor[]);
      return [a.id, controls.find((c) => c.id === CONTROL_IDS.permissionMode)] as const;
    })).then((found) => { if (!stale) modeControls = Object.fromEntries(found); });
    return () => { stale = true; };
  });

  // ── Files to copy ──
  /** What the last look found, and Grove's list, each with its project:
   *  another project's isn't this one's. */
  let looked = $state.raw<{ repo: string; found: ProjectCopyFiles } | null>(null);
  let usual = $state.raw<{ repo: string; patterns: string[] } | null>(null);
  const match = $derived(looked?.repo === repo ? looked.found : null);
  const copyKey = $derived(JSON.stringify(own.copyFiles ?? null));
  $effect(() => {
    const path = hasGit ? repo : null;
    const patterns = JSON.parse(copyKey) as string[] | null;
    if (!path) return;
    let stale = false;
    void window.groveBench.projectCopyFiles(path, patterns)
      .catch((e: unknown): ProjectCopyFiles => ({ patterns: patterns ?? [], files: [], tracked: 0, more: false, unignored: [], error: errorMessage(e) }))
      .then((found) => {
        if (stale) return;
        looked = { repo: path, found };
        if (!patterns) usual = { repo: path, patterns: found.patterns };
      });
    return () => { stale = true; };
  });
  /** Null until it is known: adding to a guess would save the guess. */
  const copyFiles = $derived(own.copyFiles ?? (usual?.repo === repo ? usual.patterns : null));
  const SHOWN_FILES = 5;
  const named = (files: string[]) =>
    files.slice(0, SHOWN_FILES).join(', ') + (files.length > SHOWN_FILES ? ` and ${files.length - SHOWN_FILES} more` : '');

  function setCopyFiles(list: string[] | undefined) {
    if (repo) projectSettingsStore.set(repo, 'copyFiles', list);
  }
</script>

{#if !repo}
  <p class="text-sm text-muted-foreground">Add a project first. Its own settings go here.</p>
{:else}
  <SettingRow
    setting="project"
    label="Project"
    for="settings-project"
    description="Anything you leave empty uses the setting for every project."
  >
    <Select.Root type="single" value={repo} onValueChange={(v: string) => { if (v) projectSettingsStore.pick(v); }}>
      <Select.Trigger id="settings-project" class="w-full max-w-sm" title={repo}>
        <span class="truncate">{store.repoDisplayName(repo)}</span>
      </Select.Trigger>
      <Select.Content>
        {#each store.repos as path (path)}
          <Select.Item value={path} label={store.repoDisplayName(path)} title={path} />
        {/each}
      </Select.Content>
    </Select.Root>
  </SettingRow>

  {#if missing}
    <Notice tone="warning"><p>This project's folder wasn't found, so its branches and files can't be shown. Connect its drive or put the folder back, then restart Grove Bench.</p></Notice>
  {:else if !hasGit}
    <p class="text-xs text-muted-foreground">This project isn't a git repository, so it has no branches or worktrees to set up.</p>
  {/if}

  {#if hasGit}
    <SettingsGroup title="New branches">
      <SettingRow
        setting="project-base-branch"
        label="Base branch"
        for="settings-project-base"
        description="New worktrees start from it, and changes and pull requests are compared with it."
      >
        <Input
          id="settings-project-base"
          type="text"
          class="max-w-sm"
          spellcheck={false}
          list="settings-project-branches"
          placeholder={settingsStore.draft.defaultBaseBranch.trim() || detected || "Project's default branch"}
          bind:value={() => own.baseBranch ?? '', (v: string) => projectSettingsStore.set(repo, 'baseBranch', v || undefined)}
        />
        <datalist id="settings-project-branches">
          {#each branches ?? [] as branch (branch)}<option value={branch}></option>{/each}
        </datalist>
        {#if unknownBase}
          <Notice tone="warning" class="max-w-xl"><p>This project has no branch called {base}, so new threads can't start from it.</p></Notice>
        {/if}
      </SettingRow>

      <SettingRow
        setting="project-branch-rule"
        label="Branch naming rule"
        for="settings-project-rule"
        description="How to name a new thread's branch, in your own words."
      >
        <Input
          id="settings-project-rule"
          type="text"
          class="max-w-xl"
          spellcheck={false}
          placeholder={settingsStore.draft.branchNamingRule.trim() || "Like the project's recent branches"}
          bind:value={() => own.branchNamingRule ?? '', (v: string) => projectSettingsStore.set(repo, 'branchNamingRule', v || undefined)}
        />
      </SettingRow>
    </SettingsGroup>
  {/if}

  {#if agents.length > 0}
    <SettingsGroup title="Permission mode" description="What new threads in this project start in.">
      <div data-setting="project-permission-mode" class="flex flex-col gap-2">
        {#each agents as agent (agent.id)}
          {@const control = modeControls[agent.id]}
          {@const mode = own.permissionModes?.[agent.id]}
          {@const labelOf = (v: string | undefined) => control?.options.find((o) => o.value === v)?.label}
          {@const usual = labelOf(settingsStore.adapterDefault(agent.id, CONTROL_IDS.permissionMode)) ?? labelOf(control?.default)}
          {@const usualLabel = usual ? `Agent's default (${usual})` : "Agent's default"}
          <div class="flex items-center gap-3">
            <label for="settings-project-mode-{agent.id}" class="w-44 shrink-0 truncate text-sm text-foreground">{agent.displayName}</label>
            <Select.Root type="single" value={mode ?? DEFAULT} onValueChange={(v: string) => { if (v) projectSettingsStore.setPermissionMode(repo, agent.id, v === DEFAULT ? null : v); }}>
              <Select.Trigger id="settings-project-mode-{agent.id}" class="w-60">
                <span class="truncate">{mode ? labelOf(mode) ?? `${mode} (not offered)` : usualLabel}</span>
              </Select.Trigger>
              <Select.Content>
                <Select.Item value={DEFAULT} label={usualLabel} />
                <Select.Separator />
                {#each control?.options ?? [] as option (option.value)}
                  <Select.Item value={option.value} label={option.label} />
                {/each}
              </Select.Content>
            </Select.Root>
          </div>
        {/each}
        <p class="text-xs text-muted-foreground leading-relaxed">
          Set each agent's default under <Button variant="link" size="inline" onclick={() => ongoto('agents')}>Agents</Button>.
        </p>
      </div>
    </SettingsGroup>
  {/if}

  {#if hasGit}
    <SettingsGroup title="New worktrees">
      {#if copyFiles}
        <ListSetting
          setting="project-copy-files"
          label="Files to copy"
          items={copyFiles}
          placeholder="e.g. apps/*/.env"
          removeLabel="Don't copy"
          check={(value: string) => {
            const error = copyPatternError(value);
            return error ? { error } : null;
          }}
          onadd={(value: string) => setCopyFiles([...new Set([...copyFiles, copyPattern(value)])])}
          onremove={(index: number) => setCopyFiles(copyFiles.filter((_, i) => i !== index))}
        >
          {#snippet help()}
            Files that aren't in git, copied from the project folder. <code>*</code> matches any name and <code>**</code> any folders.
          {/snippet}
        </ListSetting>
        <div class="flex flex-col items-start gap-1 text-xs text-muted-foreground" aria-live="polite" data-copy-match>
          {#if match?.error}
            <p class="text-destructive">Couldn't look for the files: {match.error}</p>
          {:else if match && match.files.length > 0}
            <p>
              {match.more ? `Only the first ${match.files.length} are copied, as more match. ` : ''}Copied now:
              {named(match.files)}.
            </p>
          {:else if match}
            <p>{copyFiles.length > 0 ? 'The project has none of these to copy now.' : 'Nothing is copied.'}</p>
          {/if}
          {#if match?.tracked}
            <p>{match.tracked} more {match.tracked === 1 ? 'is' : 'are'} in git, so already there.</p>
          {/if}
          {#if match && match.unignored.length > 0}
            <Notice tone="warning" class="max-w-xl"><p>
              Git doesn't ignore {named(match.unignored)}, so {match.unignored.length === 1 ? 'it shows' : 'they show'} as a change in
              new worktrees and an agent can commit {match.unignored.length === 1 ? 'it' : 'them'}. Add {match.unignored.length === 1 ? 'it' : 'them'} to .gitignore to prevent that.
            </p></Notice>
          {/if}
          {#if own.copyFiles}
            <Button variant="link" size="inline" class="text-xs" onclick={() => setCopyFiles(undefined)}>Use Grove's list</Button>
          {/if}
        </div>
      {/if}
      <SettingRow
        setting="project-setup-command"
        label="Setup command"
        for="settings-project-setup"
        description="Runs in each new worktree before the agent starts, in Command Prompt. The thread waits for it, so it has to finish by itself."
      >
        <Input
          id="settings-project-setup"
          type="text"
          class="max-w-xl font-mono"
          spellcheck={false}
          placeholder="e.g. npm ci && npm run build"
          bind:value={() => own.setupCommand ?? '', (v: string) => projectSettingsStore.set(repo, 'setupCommand', v || undefined)}
        />
      </SettingRow>
    </SettingsGroup>
  {/if}
{/if}
