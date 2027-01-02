<script lang="ts">
  import { store } from '../stores/sessions.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { addProjectStore } from '../stores/addProject.svelte.js';
  import { helpStore } from '../stores/help.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import GitNotice from './GitNotice.svelte';
  import { gitReady } from '../../shared/prerequisites.js';

  /**
   * The next step when there are no conversations: add a project first, then
   * start a conversation. A button here, so a first-time user doesn't have
   * to find the matching one at the bottom of the sidebar. A missing git is
   * said here too, before the first conversation runs without it.
   */

  // The project added last: on a first run, the one the user just picked.
  const newestRepo = $derived(store.repos.at(-1) ?? '');
</script>

{#if store.reposProblem}
  <Notice tone="danger" layout="stacked" title="Your projects and threads couldn't be read" class="max-w-md text-left">
    {#snippet actions()}
      <Button size="xs" variant="subtle-primary" onclick={() => store.tryReposNow()}>Try again</Button>
    {/snippet}
    <p class="wrap-anywhere">{store.reposProblem}</p>
    <p>
      They are still there, and Grove Bench keeps trying. If another program has the file open, close it. If the file is
      damaged, put back a copy of it from a backup.
    </p>
  </Notice>
{:else if store.repos.length === 0}
  <p class="text-sm mb-2 text-foreground/80">Add a project to start</p>
  <p class="text-xs text-muted-foreground max-w-sm">
    A project is a folder on this computer. With git, each thread works in its own copy, so the agent's changes stay
    apart from yours until you merge them.
  </p>
  <Button class="mt-4" size="sm" onclick={() => addProjectStore.show()}>Add a project</Button>
{:else}
  <p class="text-sm mb-2 text-foreground/80">No threads yet</p>
  <p class="text-xs text-muted-foreground max-w-sm">
    Start a thread in {store.repoDisplayName(newestRepo)} and tell the agent what to work on.
  </p>
  <Button class="mt-4" size="sm" onclick={() => draftStore.open(newestRepo)}>Start a thread</Button>
{/if}
{#if store.prerequisites && !gitReady(store.prerequisites)}
  <div class="mt-4 w-full max-w-md text-left"><GitNotice boxed /></div>
{/if}
<Button variant="link" size="inline" class="mt-3 text-xs" onclick={() => helpStore.show('getting-started')}>
  New here? Read Getting Started (F1)
</Button>
