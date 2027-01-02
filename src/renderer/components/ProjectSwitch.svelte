<script lang="ts">
  /**
   * Which of the thread's projects a tab shows: its own, or one it also
   * works in. Changes and the PR tab share the choice (linkedStore.shown).
   * Nothing with only the thread's own.
   */
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import { store } from '../stores/sessions.svelte.js';
  import { linkedStore } from '../stores/linked.svelte.js';

  let { sessionId, onpick, linkedNote = 'also worked in by this thread', testid }: {
    sessionId: string;
    /** After the choice is made. */
    onpick?: () => void;
    /** What the tooltip says of the linked ones. */
    linkedNote?: string;
    testid: string;
  } = $props();

  /** The switch's value for the thread's own project: not a folder path,
   *  and not empty, which the radio group reads as none picked. */
  const OWN_PROJECT = ':own';
  let thread = $derived(store.sessions.find((s) => s.id === sessionId));
  let linked = $derived(thread?.linkedRepos ?? []);

  function pick(value: string) {
    const repo = value === OWN_PROJECT ? null : value;
    if (repo === linkedStore.shown(sessionId)) return;
    linkedStore.show(sessionId, repo);
    onpick?.();
  }
</script>

{#if linked.length > 0}
  <div class="flex items-center gap-2 min-w-0" data-testid={testid}>
    <span class="shrink-0">Project</span>
    <Segmented.Root bind:value={() => linkedStore.shown(sessionId) ?? OWN_PROJECT, (v) => pick(v as string)} aria-label="Project" class="min-w-0">
      <Segmented.Item value={OWN_PROJECT} title="{thread?.repoPath ?? ''}: this thread's own project" class="min-w-0">
        <span dir="auto" class="truncate">{store.nameInThread(sessionId, thread?.repoPath ?? '')}</span>
      </Segmented.Item>
      {#each linked as repo (repo)}
        <Segmented.Item value={repo} title="{repo}: {linkedNote}" class="min-w-0">
          <span dir="auto" class="truncate">{store.nameInThread(sessionId, repo)}</span>
        </Segmented.Item>
      {/each}
    </Segmented.Root>
  </div>
{/if}
