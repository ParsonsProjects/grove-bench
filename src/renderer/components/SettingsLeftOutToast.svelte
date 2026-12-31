<script lang="ts">
  /**
   * What in settings.json couldn't be read (main's settings.ts), so
   * a tool rule or an agent is never gone without a word. It stays, launch
   * after launch, until closed.
   */
  import { onMount } from 'svelte';
  import { fly } from 'svelte/transition';
  import FolderOpenIcon from '@lucide/svelte/icons/folder-open';
  import XIcon from '@lucide/svelte/icons/x';
  import { nameList } from '../lib/name-list.js';
  import { toastTimer } from '../lib/toast-timer.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { store } from '../stores/sessions.svelte.js';
  import { errorMessage } from '../../shared/error-message.js';
  import type { SettingsLeftOut } from '../../shared/types.js';

  let leftOut = $state<SettingsLeftOut | null>(null);

  onMount(() => {
    window.groveBench.getSettingsLeftOut().then((found) => { leftOut = found; })
      .catch((e: unknown) => console.error('Could not read what was left out of the settings:', e));
  });

  /** The copies, all in one folder: the first with its path. */
  const copies = $derived(leftOut?.copies.map((copy, i) => (i === 0 ? copy : copy.split(/[\\/]/).at(-1) ?? copy)) ?? []);

  const failed = (e: unknown) => store.setError(errorMessage(e));

  function close() {
    leftOut = null;
    window.groveBench.dismissSettingsLeftOut().catch(failed);
  }
</script>

{#if leftOut}
  <!-- Placed by the toast stack in App.svelte. -->
  <div transition:fly={{ y: 8, duration: 140 }} {@attach toastTimer(null, () => {})} data-testid="settings-left-out-toast">
    <div class="bg-popover border border-border shadow-xl">
      <Notice tone="warning" title="Some settings couldn't be read" layout="stacked">
        {#snippet actions()}
          {#if copies.length > 0}
            <Button size="xs" variant="subtle-primary" onclick={() => window.groveBench.openSettingsCopy().catch(failed)} title="Show the latest copy in File Explorer">
              <FolderOpenIcon />
              Open folder
            </Button>
          {/if}
        {/snippet}
        <div class="flex items-start gap-2">
          <div class="flex-1 min-w-0 flex flex-col gap-1">
            <p>Grove Bench left these out and kept the rest. Add them again in Settings if you need them.</p>
            <ul class="list-disc pl-4 max-h-40 overflow-y-auto wrap-anywhere">
              {#each leftOut.items as item (item)}<li>{item}</li>{/each}
            </ul>
            {#if copies.length > 0}
              <p class="wrap-anywhere">Your settings file as it was{copies.length > 1 ? ' each time' : ''}: {nameList(copies)}</p>
            {/if}
            {#if leftOut.notSaving}
              <p>It couldn't make a copy of your settings file, so it won't save settings until it can. Check that there is free disk space.</p>
            {/if}
          </div>
          <Button size="icon-2xs" variant="quiet" aria-label="Close" onclick={close}>
            <XIcon />
          </Button>
        </div>
      </Notice>
    </div>
  </div>
{/if}
