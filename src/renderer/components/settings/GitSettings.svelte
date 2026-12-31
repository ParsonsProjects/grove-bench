<script lang="ts">
  import { settingsStore } from '../../stores/settings.svelte.js';
  import { diskSpaceStore } from '../../stores/diskSpace.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import SettingRow from './SettingRow.svelte';
  import CheckboxSetting from './CheckboxSetting.svelte';
  import SettingsGroup from './SettingsGroup.svelte';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import type { SubmoduleSetup } from '../../../shared/types.js';
  import { worktreeFolderError, worktreeFolderTooLong } from '../../../shared/worktree-folder.js';

  const folderError = $derived(worktreeFolderError(settingsStore.draft.worktreeFolder));
  const folderTooLong = $derived(!folderError && worktreeFolderTooLong(settingsStore.draft.worktreeFolder));
</script>

<SettingsGroup title="New branches" description="For every project. One project can have its own, under Projects.">
  <SettingRow
    setting="default-base-branch"
    label="Default base branch"
    for="settings-base-branch"
    description="The branch new worktrees start from. Leave empty to use each project's default branch, such as main or master."
  >
    <Input
      id="settings-base-branch"
      type="text"
      class="max-w-sm"
      spellcheck={false}
      placeholder="Project's default branch"
      bind:value={settingsStore.draft.defaultBaseBranch}
    />
  </SettingRow>

  <SettingRow
    setting="branch-naming-rule"
    label="Branch naming rule"
    for="settings-branch-rule"
    description="How to name a branch when a new thread starts without one, in your own words. Leave empty to copy the style of the project's recent branches."
  >
    <Input
      id="settings-branch-rule"
      type="text"
      class="max-w-xl"
      spellcheck={false}
      placeholder="e.g. <type>/<ticket>-<short-description>"
      bind:value={settingsStore.draft.branchNamingRule}
    />
  </SettingRow>
</SettingsGroup>

<SettingsGroup title="New worktrees">
  <SettingRow
    setting="worktree-folder"
    label="Worktree folder"
    for="settings-worktree-folder"
    description="Where new worktrees go, outside your projects. A short folder on a Dev Drive, such as D:\wt, can make installs faster. Leave empty to use the app's data folder. Worktrees already made stay where they are."
  >
    <Input
      id="settings-worktree-folder"
      type="text"
      class="max-w-sm"
      spellcheck={false}
      placeholder="App data folder"
      bind:value={settingsStore.draft.worktreeFolder}
    />
    {#if folderError}
      <Notice tone="danger" class="max-w-xl"><p>{folderError}</p></Notice>
    {:else if folderTooLong}
      <Notice tone="warning" class="max-w-xl">
        <p>A long folder makes every path in its worktrees longer. Git and many build tools on Windows stop at 260 characters, and deep folders such as node_modules get close. A short one, such as D:\wt, is safest.</p>
      </Notice>
    {/if}
  </SettingRow>

  <CheckboxSetting
    setting="auto-install-deps"
    label="Auto-install dependencies"
    description="Install dependencies when a new worktree is created, with the project's package manager: npm, pnpm, Yarn or Bun, picked from its lockfile. This runs the project's install scripts, so only turn it on if you trust your projects."
    bind:checked={settingsStore.draft.autoInstallDeps}
  />

  <SettingRow
    setting="submodules"
    label="Submodules in new worktrees"
    description="A new worktree's submodules start as empty folders. Grove can check them out for projects that have them, before installing dependencies. Each worktree fetches its own copy, which can take a while for large ones. Rewind doesn't undo changes inside a submodule yet, so this is off by default."
  >
    <Segmented.Root
      bind:value={() => settingsStore.draft.submoduleSetup ?? 'off', (v) => { settingsStore.draft.submoduleSetup = v as SubmoduleSetup; }}
      class="self-start"
      aria-label="Submodules in new worktrees"
    >
      <Segmented.Item value="all" title="Submodules, and the submodules inside them">All levels</Segmented.Item>
      <Segmented.Item value="top" title="Only the project's own submodules">Top level only</Segmented.Item>
      <Segmented.Item value="off" title="Leave them empty (the default); check them out in the Terminal tab when you need them">Off</Segmented.Item>
    </Segmented.Root>
  </SettingRow>

  <SettingRow
    setting="disk-space"
    label="Disk space"
    description="See what each thread's worktree takes, and delete the packages and caches of closed threads."
  >
    <Button size="sm" variant="subtle" class="self-start" onclick={() => { settingsStore.panelOpen = false; diskSpaceStore.show(); }}>Show disk space</Button>
  </SettingRow>
</SettingsGroup>
