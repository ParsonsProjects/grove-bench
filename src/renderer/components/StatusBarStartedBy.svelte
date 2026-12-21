<script lang="ts">
  /**
   * The automation that started this thread, in the status bar
   * (docs/inbox-plan.md): its skill and what starts it, the issue or
   * follow-up the thread is for, and Pause, which stops new threads from it
   * and leaves this one running. Shown only on a thread an automation (a
   * skill schedule) started.
   */
  import ZapIcon from '@lucide/svelte/icons/zap';
  import StatusBarPopover from './StatusBarPopover.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import { lozenge } from '../lib/lozenge.js';
  import { schedulesStore } from '../stores/schedules.svelte.js';
  import { followUpsStore } from '../stores/followUps.svelte.js';
  import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { describeTrigger } from '../../shared/skill-schedules.js';

  let { sessionId }: { sessionId: string } = $props();

  let open = $state(false);
  let saving = $state(false);

  let schedule = $derived(schedulesStore.startedBy(sessionId));
  let followUp = $derived(followUpsStore.startedFrom(sessionId));
  let label = $derived(schedule ? `Started by the automation ${schedule.skill}${schedule.paused ? ' (paused)' : ''}` : '');

  async function setPaused(paused: boolean) {
    if (!schedule) return;
    saving = true;
    try {
      await schedulesStore.setPaused(schedule, paused);
    } catch (e) {
      store.setError(e instanceof Error ? e.message : String(e));
    } finally {
      saving = false;
    }
  }

  function openScheduled() {
    if (!schedule) return;
    open = false;
    skillsPanelStore.showScheduled(schedule.repoPath);
  }
</script>

{#if schedule}
  <StatusBarPopover bind:open panelClass="w-72" label="Started by an automation">
    {#snippet trigger()}
      <button
        onclick={() => (open = !open)}
        class={lozenge({ open })}
        title="{label}. Click to see it, or pause it"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="started-by"
      >
        <ZapIcon class="size-3 {schedule.paused ? 'opacity-50' : ''}" />
        <span class="hidden @3xl:inline max-w-32 truncate font-mono">{schedule.skill}</span>
      </button>
    {/snippet}

    <div class="flex flex-col gap-3 text-xs">
      <div class="flex flex-col gap-1">
        <SectionLabel>Started by an automation</SectionLabel>
        <span class="font-mono text-foreground">{schedule.skill}</span>
        <span class="text-muted-foreground">{describeTrigger(schedule)}{schedule.paused ? ' · paused' : ''}</span>
      </div>

      {#if followUp?.source}
        <div class="flex flex-col gap-1">
          <SectionLabel>For</SectionLabel>
          <span class="text-muted-foreground">
            <Button variant="external" size="inline" class="text-xs" onclick={() => window.groveBench.openExternal(followUp.source!.url)}>Issue #{followUp.source.number}</Button>
            by @{followUp.source.author}, labelled by @{followUp.source.labelledBy}
          </span>
        </div>
      {:else if followUp}
        <div class="flex flex-col gap-1">
          <SectionLabel>For</SectionLabel>
          <span class="text-foreground">{followUp.title}</span>
        </div>
      {/if}

      <div class="flex flex-col gap-1.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-foreground">{schedule.paused ? 'It is paused' : 'It runs'}</span>
          <Button size="xs" variant={schedule.paused ? 'subtle-primary' : 'subtle'} disabled={saving} onclick={() => setPaused(!schedule.paused)}>
            {schedule.paused ? 'Resume' : 'Pause'}
          </Button>
        </div>
        <span class="text-muted-foreground">Paused, it starts no new threads. This thread keeps going.</span>
      </div>

      <Button size="xs" variant="link" class="self-start px-0" onclick={openScheduled}>Open in Scheduled</Button>
    </div>
  </StatusBarPopover>
{/if}
