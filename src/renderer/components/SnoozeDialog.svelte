<script lang="ts">
  /**
   * When a snoozed thread should come back: a few usual times, a click each,
   * or one you pick. Mounted once, in the sidebar; the thread menu opens it
   * through snoozeStore.request.
   */
  import { untrack } from 'svelte';
  import { store } from '../stores/sessions.svelte.js';
  import { snoozeStore } from '../stores/snooze.svelte.js';
  import { threadLabel } from '../lib/thread-label.js';
  import { formatSnoozeTime, snoozeChoices, toLocalInput } from '../lib/snooze.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';

  let { onsnooze }: { onsnooze: (sessionId: string, until: number) => void } = $props();

  let session = $derived(store.sessions.find((s) => s.id === snoozeStore.request));
  /** As it opened, so the times don't move under the pointer. */
  let now = $state(0);
  let picked = $state('');
  let error = $state('');

  $effect(() => {
    if (!snoozeStore.request) return;
    untrack(() => {
      now = Date.now();
      picked = '';
      error = '';
    });
  });

  function snooze(until: number) {
    const id = snoozeStore.request;
    snoozeStore.request = null;
    if (id) onsnooze(id, until);
  }

  function snoozePicked() {
    const until = new Date(picked).getTime();
    if (!(until > Date.now())) {
      error = 'Pick a time that is still to come.';
      return;
    }
    snooze(until);
  }
</script>

{#if session}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) snoozeStore.request = null; }}>
    <Dialog.Content class="max-w-xs">
      <Dialog.Header>
        <Dialog.Title>Snooze Thread</Dialog.Title>
        <Dialog.Description>
          Takes {threadLabel(session)} off the lists until then. It comes back sooner if its agent finishes a turn or needs you.
        </Dialog.Description>
      </Dialog.Header>
      <div class="flex flex-col gap-1">
        {#each snoozeChoices(now) as choice (choice.label)}
          <Button variant="secondary" class="justify-between" onclick={() => snooze(choice.until)}>
            {choice.label}
            <span class="font-normal text-muted-foreground">{formatSnoozeTime(choice.until, now)}</span>
          </Button>
        {/each}
      </div>
      <form class="flex flex-col gap-1" onsubmit={(e) => { e.preventDefault(); snoozePicked(); }}>
        <div class="flex items-center gap-2">
          <Input
            type="datetime-local"
            class="flex-1 min-w-0 scheme-light-dark"
            aria-label="Another time"
            aria-invalid={error ? 'true' : undefined}
            min={toLocalInput(now)}
            bind:value={picked}
            oninput={() => { error = ''; }}
          />
          <Button type="submit" disabled={!picked}>Snooze</Button>
        </div>
        {#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
      </form>
    </Dialog.Content>
  </Dialog.Root>
{/if}
