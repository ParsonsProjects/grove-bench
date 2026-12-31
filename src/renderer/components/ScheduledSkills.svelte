<script lang="ts">
  /**
   * The Skills drawer's Scheduled tab: every project's scheduled skills,
   * grouped by project, with when each runs next and what its last run did,
   * and the form to add or edit one. A removed project's schedules stay
   * listed, so they can still be deleted.
   */
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { schedulesStore } from '../stores/schedules.svelte.js';
  import { skillsPanelStore, type ScheduleFormState } from '../stores/skillsPanel.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { getRepoColor } from '../lib/repo-colors.js';
  import { stripIpcErrorPrefix } from '../lib/mcp-errors.js';
  import { focusWhenDone, moveFocus } from '../lib/return-focus.js';
  import { describeTiming, scheduleNextRun, type SkillSchedule, type SkillScheduleInput } from '../../shared/skill-schedules.js';
  import ScheduleForm from './ScheduleForm.svelte';
  import SkillCard from './SkillCard.svelte';
  import PlusIcon from '@lucide/svelte/icons/plus';

  let root = $state<HTMLElement | null>(null);
  /** The buttons the keyboard goes back to, found by the schedule or project
   *  they are for. */
  const buttons = (kind: 'edit' | 'delete' | 'new') => [...(root?.querySelectorAll<HTMLElement>(`[data-schedule-${kind}]`) ?? [])];
  const button = (kind: 'edit' | 'delete' | 'new', of: string | undefined) => buttons(kind).find((b) => b.getAttribute(`data-schedule-${kind}`) === of);

  // Saved or cancelled, the form gives way to the list: back to the Edit
  // button it was opened from, or its project's Schedule a skill.
  let lastForm: ScheduleFormState | null = null;
  $effect(() => {
    const form = skillsPanelStore.form;
    const from = lastForm;
    lastForm = form;
    if (form || !from || !skillsPanelStore.open || skillsPanelStore.tab !== 'scheduled') return;
    void moveFocus(() => button('edit', from.initial?.id), () => button('new', from.repoPath), () => buttons('new')[0]);
  });

  // The delete question's Cancel (or Escape) goes back to the bin.
  let lastAsked: string | null = null;
  $effect(() => {
    const id = skillsPanelStore.confirmDeleteId;
    const from = lastAsked;
    lastAsked = id;
    if (!id && from && skillsPanelStore.open) void moveFocus(() => button('delete', from));
  });

  /** The project you came from first, then the rest in sidebar order, then
   *  removed projects that still have schedules. The open thread's project
   *  shows even with none, for its Schedule a skill. */
  const groups = $derived.by(() => {
    const active = store.sessions.find((s) => s.id === store.activeSessionId)?.repoPath;
    const withSchedules = new Set(schedulesStore.list.map((s) => s.repoPath));
    const order = [
      ...(skillsPanelStore.focusRepo ? [skillsPanelStore.focusRepo] : []),
      ...(active ? [active] : []),
      ...store.repos.filter((r) => withSchedules.has(r)),
      ...[...withSchedules].filter((r) => !store.repos.includes(r)),
    ];
    return [...new Set(order)].map((repoPath) => ({
      repoPath,
      removed: !store.repos.includes(repoPath),
      schedules: schedulesStore.forRepo(repoPath),
    }));
  });

  /** An error from main, without Electron's "Error invoking remote method" wrapper. */
  const message = (e: unknown) => stripIpcErrorPrefix(e instanceof Error ? e.message : String(e));

  /** The fields the form edits, as a plain copy: the store's schedules are
   *  state proxies, which can't be cloned or sent to main as they are. */
  function fieldsOf(schedule: SkillSchedule): SkillScheduleInput {
    const { scheduledFrom: _f, checkedThrough: _c, lastOutcome: _o, sessionIds: _s, ...fields } = $state.snapshot(schedule);
    return fields;
  }

  async function togglePaused(schedule: SkillSchedule) {
    await schedulesStore.save({ ...fieldsOf(schedule), paused: !schedule.paused }).catch((e) => store.setError(message(e)));
  }

  let removing = $state<string | null>(null);
  async function remove(id: string, repoPath: string) {
    // Its own bin has given way to the question, so the first schedule after
    // it, else the last before, is the one that takes its place.
    const row = root?.querySelector('[data-slot="confirm"]');
    const others = buttons('delete');
    const after = others.find((b) => row && row.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const next = after ?? others.at(-1);
    removing = id;
    const focus = focusWhenDone();
    try {
      await schedulesStore.remove(id);
    } catch (e) {
      store.setError(message(e));
    }
    removing = null;
    skillsPanelStore.confirmDeleteId = null;
    if (!schedulesStore.list.some((s) => s.id === id)) {
      void focus(() => next, () => button('new', repoPath), () => buttons('new')[0]);
    }
  }

  async function runNow(schedule: SkillSchedule) {
    // The new thread takes the screen; the drawer would sit over it.
    if (await schedulesStore.run(schedule)) skillsPanelStore.close();
  }

  function when(ts: number): string {
    return new Date(ts).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function outcomeText(schedule: SkillSchedule): string {
    const o = schedule.lastOutcome;
    if (!o) return 'Not run yet';
    if (o.error) return `Failed ${when(o.at)}: ${o.error}`;
    if (o.skipped) return `Skipped ${when(o.at)}: ${o.skipped}`;
    return `Started a thread ${when(o.at)}`;
  }

  function agentName(id: string): string {
    return agentsStore.get(id)?.displayName ?? id;
  }
</script>

<div bind:this={root}>
{#if skillsPanelStore.form}
  {@const form = skillsPanelStore.form}
  {#key form}
    <ScheduleForm repoPath={form.repoPath} initial={form.initial ?? null} onclose={() => { skillsPanelStore.form = null; }} />
  {/key}
{:else}
  <p class="text-xs text-muted-foreground mb-3">
    Run a skill in a new thread every few hours or each day. Schedules run only while Grove Bench is open.
  </p>
  {#if schedulesStore.listState === 'loading' && schedulesStore.list.length === 0}
    <p class="flex items-center gap-2 mb-3 text-xs text-muted-foreground" role="status"><Pulse size="xs" /> Reading your schedules…</p>
  {:else if schedulesStore.listState === 'failed'}
    <Notice tone="danger" class="mb-3">
      {#snippet actions()}
        <Button variant="subtle" size="2xs" onclick={() => schedulesStore.load()}>Try again</Button>
      {/snippet}
      Couldn't read your schedules. Another program may have the file open.
    </Notice>
  {/if}
  {#each groups as group (group.repoPath)}
    {@const color = getRepoColor(store.repos, group.repoPath, settingsStore.current.repoColors)}
    {@const label = group.removed ? `${group.repoPath} (removed project)` : store.repoDisplayName(group.repoPath)}
    <section class="mb-4 min-w-0" aria-label="Scheduled skills in {label}">
      <div class="flex items-center gap-2 mb-1.5">
        {#if color}
          <span class="inline-block w-2 h-2 shrink-0" style="background-color: {color}"></span>
        {/if}
        <span class="text-xs font-medium text-muted-foreground truncate flex-1" title={group.repoPath}>{label}</span>
        {#if !group.removed}
          <Button size="2xs" variant="subtle-primary" data-schedule-new={group.repoPath} onclick={() => skillsPanelStore.editSchedule(group.repoPath)}><PlusIcon />Schedule a skill</Button>
        {/if}
      </div>
      <div class="flex flex-col gap-2 min-w-0">
        {#each group.schedules as schedule (schedule.id)}
          {@const next = scheduleNextRun(schedule)}
          {@const openCount = schedulesStore.openThreads(schedule)}
          <SkillCard name={schedule.skill} active={!schedule.paused && !group.removed}>
            {#snippet aside()}{agentName(schedule.agentId)}{/snippet}
            {#if schedule.note.trim()}
              <div class="text-foreground/90 line-clamp-2" title={schedule.note}>{schedule.note}</div>
            {/if}
            <div class="mt-0.5">
              {describeTiming(schedule.timing)}{schedule.paused ? ' · paused' : next ? ` · next ${when(next)}` : ''}
            </div>
            <div>{outcomeText(schedule)}{openCount ? ` · ${openCount} open` : ''}</div>
            {#if schedulesStore.turnedOff(schedule)}
              <div class="text-amber-400">The skill is turned off, so its runs are skipped. Turn it back on in This thread to run it.</div>
            {/if}
            {#snippet actions()}
              {#if skillsPanelStore.confirmDeleteId === schedule.id}
                <Confirm
                  size="2xs"
                  message="Delete the schedule for {schedule.skill}? Threads it started stay."
                  confirm="Delete"
                  busy={removing === schedule.id}
                  onconfirm={() => remove(schedule.id, schedule.repoPath)}
                  oncancel={() => { skillsPanelStore.confirmDeleteId = null; }}
                />
              {:else}
                <Button
                  size="2xs"
                  variant="subtle-primary"
                  busy={!!schedulesStore.starting[schedule.id]}
                  disabled={group.removed || schedulesStore.turnedOff(schedule)}
                  title={group.removed ? 'Its project was removed' : schedulesStore.turnedOff(schedule) ? 'The skill is turned off' : 'Run it now in a new thread'}
                  onclick={() => runNow(schedule)}
                >Run now</Button>
                <Button size="2xs" variant="subtle" onclick={() => togglePaused(schedule)}>{schedule.paused ? 'Resume' : 'Pause'}</Button>
                {#if !group.removed}
                  <Button size="2xs" variant="subtle" data-schedule-edit={schedule.id} onclick={() => skillsPanelStore.editSchedule(schedule.repoPath, fieldsOf(schedule))}>Edit</Button>
                {/if}
              {/if}
            {/snippet}
            {#snippet end()}
              {#if skillsPanelStore.confirmDeleteId !== schedule.id}
                <Button
                  size="icon-2xs"
                  variant="quiet-destructive"
                  data-schedule-delete={schedule.id}
                  onclick={() => { skillsPanelStore.confirmDeleteId = schedule.id; }}
                  title="Delete schedule"
                  aria-label="Delete the schedule for {schedule.skill}"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                </Button>
              {/if}
            {/snippet}
          </SkillCard>
        {:else}
          {#if schedulesStore.listState === 'loaded'}
            <p class="text-caption text-muted-foreground">No scheduled skills in this project.</p>
          {/if}
        {/each}
      </div>
    </section>
  {:else}
    {#if schedulesStore.listState === 'loaded'}
      <p class="text-xs text-muted-foreground mt-4 text-center">
        No scheduled skills yet. Use Schedule on a skill in This thread.
      </p>
    {/if}
  {/each}
{/if}
</div>
