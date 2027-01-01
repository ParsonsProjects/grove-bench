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

<SettingsGroup title="New branches" description="One project can have its own, under Projects.">
  <SettingRow
    setting="default-base-branch"
    label="Default base branch"
    for="settings-base-branch"
    description="The branch new worktrees start from."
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
    description="How to name a new thread's branch, in your own words. Leave empty to follow the project's recent branches."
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
    description="For new worktrees, outside your projects. A short folder on a Dev Drive, such as D:\wt, can make installs faster."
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
        <p>This folder makes every path in its worktrees long, and Git and many build tools on Windows stop at 260 characters. A short one, such as D:\wt, is safest.</p>
      </Notice>
    {/if}
  </SettingRow>

  <CheckboxSetting
    setting="auto-install-deps"
    label="Auto-install dependencies"
    description="In each new worktree, with npm, pnpm, Yarn or Bun. This runs the project's install scripts, so only turn it on if you trust your projects."
    bind:checked={settingsStore.draft.autoInstallDeps}
  />

  <SettingRow
    setting="submodules"
    label="Submodules in new worktrees"
    description="Off leaves them as empty folders. On, each worktree fetches its own copy, and rewind doesn't undo changes inside a submodule yet."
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
    description="See what worktrees take, and delete the packages and caches of closed threads."
  >
    <Button size="sm" variant="subtle" class="self-start" onclick={() => { settingsStore.panelOpen = false; diskSpaceStore.show(); }}>Show disk space</Button>
  </SettingRow>
</SettingsGroup>
