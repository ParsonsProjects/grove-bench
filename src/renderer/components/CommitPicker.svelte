<script lang="ts">
  import { Select as SelectPrimitive } from 'bits-ui';
  import * as Select from '$lib/components/ui/select/index.js';
  import { MAX_LISTED_COMMITS } from '../../shared/types.js';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';

  /** Under Changes' tabs: which of the branch's commits Committed shows, all
   *  of them or one. Not with a single commit, which is all of them. `id`:
   *  the checkout, the thread's own or a linked project's. */
  let { id }: { id: string } = $props();

  const ALL = 'all';
  let scope = $derived(gitStatusStore.getScope(id));
  let commits = $derived(gitStatusStore.getStatus(id).commits ?? []);
  /** There may be older ones git wasn't asked for. */
  let more = $derived(commits.length >= MAX_LISTED_COMMITS);
  let picked = $derived(commits.find((c) => c.sha === scope.commit));
</script>

{#if scope.scope === 'branch' && (commits.length > 1 || scope.commit)}
  <Select.Root
    type="single"
    value={scope.commit ?? ALL}
    onValueChange={(v: string) => { if (v) void gitStatusStore.setCommit(id, v === ALL ? undefined : v); }}
  >
    <SelectPrimitive.Trigger
      class="flex w-full min-w-0 items-center gap-1.5 border border-border/50 px-2 py-1 text-xs transition-colors outline-none hover:bg-accent/30 focus-visible:ring-1 focus-visible:ring-ring
        {scope.commit ? 'text-primary' : 'text-muted-foreground'}"
      aria-label="Commit shown: {picked?.subject ?? 'all commits'}"
      title={picked ? `${picked.shortSha} ${picked.subject}` : "Show what one of this branch's commits changed"}
    >
      <span class="flex-1 min-w-0 truncate text-left">
        {picked ? picked.subject : scope.commit ? scope.commit.slice(0, 10) : more ? 'All commits' : `All ${commits.length} commits`}
      </span>
      <svg class="w-3 h-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 6l4 4 4-4" />
      </svg>
    </SelectPrimitive.Trigger>
    <Select.Content align="start" class="w-(--bits-select-anchor-width) min-w-80">
      <Select.Item value={ALL} label="All commits" class="text-xs">All commits</Select.Item>
      {#each commits as c (c.sha)}
        <Select.Item value={c.sha} label={c.subject} class="text-xs">
          <span class="flex w-full min-w-0 items-baseline gap-2">
            <span class="flex-1 min-w-0 truncate text-foreground">{c.subject}</span>
            <span class="shrink-0 font-mono text-micro text-muted-foreground">{c.shortSha}</span>
          </span>
        </Select.Item>
      {/each}
      {#if more}<p class="px-2 py-1 text-micro text-muted-foreground">Only the newest {MAX_LISTED_COMMITS} are listed.</p>{/if}
    </Select.Content>
  </Select.Root>
{/if}
