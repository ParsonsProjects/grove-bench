<script lang="ts">
  /**
   * Your projects as a row of tiles over the thread list: All, one for each,
   * and + to add one. A tile keeps the list, the board and a new thread to
   * its project, and counts the threads there that need you. Right-click one
   * for what its heading has in the Projects view. Not shown with a single
   * project, where there is nothing to choose between.
   */
  import PlusIcon from '@lucide/svelte/icons/plus';
  import { store } from '../stores/sessions.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
  import { getRepoColor } from '../lib/repo-colors.js';
  import { tileName } from '../lib/tile-name.js';
  import { addProjectStore } from '../stores/addProject.svelte.js';
  import { triageForSprite } from '../lib/session-triage.js';
  import { sessionSpriteState } from '../lib/session-sprite-state.js';
  import { Logo } from '$lib/components/ui/logo/index.js';

  let { onmenu, class: className = '' }: {
    /** Right-click on a project's tile. */
    onmenu?: (repoPath: string, e: MouseEvent) => void;
    class?: string;
  } = $props();

  let picked = $derived(pickedProjectStore.path);
  /** Threads that need you, by project. */
  let waiting = $derived.by(() => {
    const counts: Record<string, number> = {};
    for (const s of store.sessions) {
      if (triageForSprite(sessionSpriteState(s)) !== 'needs-you') continue;
      for (const repo of new Set([s.repoPath, ...(s.linkedRepos ?? [])])) counts[repo] = (counts[repo] ?? 0) + 1;
    }
    return counts;
  });

  /** A colour you gave a project yourself can be too dark for black on it. */
  function darkColor(hex: string): boolean {
    const n = parseInt(hex.slice(1), 16);
    return hex.length === 7 && 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 90;
  }

  const tile = 'relative flex shrink-0 flex-col items-center gap-1 px-0.5 pt-1.5 pb-1 transition-colors';
  const look = (on: boolean) => (on ? 'bg-sidebar-accent text-foreground' : 'text-muted-foreground hover:bg-sidebar-accent/50 hover:text-foreground');
</script>

{#if store.repos.length > 1}
  <div class="flex overflow-x-auto {className}" role="group" aria-label="Projects" data-project-tiles>
    <button
      type="button"
      class="{tile} w-10 {look(picked === null)}"
      aria-pressed={picked === null}
      onclick={() => pickedProjectStore.pick(null)}
      title="Threads in every project"
      data-project-tile="all"
    >
      <span class="flex size-6 items-center justify-center" aria-hidden="true"><Logo height={20} /></span>
      <span class="text-micro">All</span>
    </button>
    {#each store.repos as repo (repo)}
      {@const name = store.repoDisplayName(repo)}
      {@const count = waiting[repo] ?? 0}
      {@const missing = store.isMissingProject(repo)}
      {@const color = getRepoColor(store.repos, repo, settingsStore.current.repoColors) ?? ''}
      <button
        type="button"
        class="{tile} w-14 {look(picked === repo)} {missing ? 'opacity-60' : ''}"
        aria-pressed={picked === repo}
        aria-label={missing ? `${name}, folder not found` : count ? `${name}, ${count} need${count === 1 ? 's' : ''} you` : name}
        onclick={() => pickedProjectStore.pick(picked === repo ? null : repo)}
        oncontextmenu={(e) => { if (onmenu) { e.preventDefault(); onmenu(repo, e); } }}
        title={missing ? `${repo}\nFolder not found` : repo}
        data-project-tile={repo}
      >
        <span
          class="flex size-6 items-center justify-center text-xs font-bold {darkColor(color) ? 'text-white' : 'text-black/80'}"
          style="background-color: {color}"
          aria-hidden="true"
        >{name.charAt(0).toUpperCase()}</span>
        <!-- The whole name is in the button's label and its tooltip. -->
        <span class="w-full text-center text-micro leading-3 whitespace-pre" data-tile-name>
          {#each tileName(name) as line, i (i)}<span dir="auto" class="block truncate">{line}</span>{/each}
        </span>
        {#if count}
          <span class="absolute top-0.5 right-1 min-w-3.5 bg-status-attention px-0.5 text-center text-micro leading-3.5 font-bold text-background" aria-hidden="true">{count}</span>
        {/if}
      </button>
    {/each}
    <button type="button" class="{tile} w-10 {look(false)}" onclick={() => addProjectStore.show()} title="Add a project" aria-label="Add a project" data-project-tile="add">
      <span class="flex size-6 items-center justify-center border border-dashed border-muted-foreground/60"><PlusIcon class="size-3" aria-hidden="true" /></span>
      <span class="text-micro">Add</span>
    </button>
  </div>
{/if}
