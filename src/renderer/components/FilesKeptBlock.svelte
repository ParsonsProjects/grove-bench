<script lang="ts">
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { stripIpcErrorPrefix } from '../lib/mcp-errors.js';
  import { AGENTS_FIRST } from '../lib/rewind-text.js';
  import { agentsInBackground } from '../lib/thread-working.js';
  import { formatDayTime } from '../lib/message-dates.js';

  /** A restore kept a copy of the files it replaced (ChatFilesKeptMessage),
   *  which this line brings back. Bringing it back keeps the files it
   *  replaces in turn, so it can always be swapped again. `at` tells the
   *  copies apart when several lines are together, after a few rewinds. */
  let { sessionId, reason, copy, at }: { sessionId: string; reason: 'rewind' | 'bring_back' | 'unfinished'; copy: string; at?: number } = $props();

  const TEXT = {
    rewind: 'Kept a copy of the files from before the rewind.',
    bring_back: 'Brought back a kept copy of the files, and kept a copy of the ones it replaced. Follow-ups a rewind opened again stay open.',
    unfinished: "Couldn't finish restoring the files, so some may have changed. Kept a copy of them from just before.",
  } as const;

  // A running turn or background agent would keep editing the files as they
  // come back.
  let waitsFor = $derived(
    messageStore.getIsRunning(sessionId) ? 'Waits for the agent to finish its turn' : agentsInBackground(sessionId) ? AGENTS_FIRST : null,
  );
  let busy = $state(false);
  let error = $state('');

  async function bringBack() {
    busy = true;
    error = '';
    try {
      await messageStore.bringBackFiles(sessionId, copy);
    } catch (e) {
      error = stripIpcErrorPrefix(e instanceof Error ? e.message : String(e));
    } finally {
      busy = false;
    }
  }
</script>

<Notice tone={reason === 'unfinished' ? 'warning' : 'neutral'} class="my-1">
  {#snippet actions()}
    <Button
      size="2xs"
      variant="link"
      {busy}
      disabled={waitsFor !== null}
      title={waitsFor ?? 'Put these files back. The ones they replace are kept.'}
      onclick={bringBack}
    >
      {busy ? 'Bringing back…' : 'Bring them back'}
    </Button>
  {/snippet}
  <p>{TEXT[reason]}{#if at !== undefined}{' '}<span class="text-muted-foreground">{formatDayTime(at)}</span>{/if}</p>
  {#if error}<p class="text-destructive" role="alert">{error}</p>{/if}
</Notice>
