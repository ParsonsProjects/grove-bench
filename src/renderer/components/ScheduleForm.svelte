<script lang="ts">
  /**
   * Add or edit a scheduled skill (shared/skill-schedules.ts): the agent, one
   * of its skills in the project, a note sent with it, the mode, where the
   * thread runs, when, and the open-thread cap. Shown in the Skills drawer's
   * Scheduled tab.
   */
  import { onDestroy, onMount, untrack } from 'svelte';
  import * as Select from '$lib/components/ui/select/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Textarea } from '$lib/components/ui/textarea/index.js';
  import { schedulesStore } from '../stores/schedules.svelte.js';
  import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { stripIpcErrorPrefix } from '../lib/mcp-errors.js';
  import { allowsAutoMode, MAX_LABEL_LENGTH, MAX_NOTE_LENGTH, MAX_OPEN_LIMIT, parseTime, type SkillScheduleInput } from '../../shared/skill-schedules.js';
  import { CONTROL_IDS, type ControlOption, type PermissionMode, type SkillInfo } from '../../shared/types.js';
  import type { FollowUpPriority } from '../../shared/follow-ups.js';

  let { repoPath, initial = null, onclose }: {
    repoPath: string;
    /** A schedule to edit (with its id), or fields for a new one. */
    initial?: Partial<SkillScheduleInput> | null;
    /** Back to the list, saved or not. */
    onclose: () => void;
  } = $props();

  const folderProject = untrack(() => store.isFolderProject(repoPath));
  let editing = $state<SkillScheduleInput>({
    repoPath: untrack(() => repoPath),
    agentId: agentsStore.defaultId ?? '',
    skill: '',
    note: '',
    start: folderProject ? 'folder' : 'new',
    permissionMode: '',
    timing: { kind: 'daily', time: '09:00', weekdaysOnly: true },
    maxOpen: 1,
    paused: false,
    ...untrack(() => initial ?? {}),
  });
  let saving = $state(false);
  let formError = $state('');

  /** The picked agent's skills in this project: loading, loaded or failed. */
  let skills = $state<{ agentId: string; list: SkillInfo[] | null; failed: boolean }>({ agentId: '', list: null, failed: false });
  /** The picked agent's own modes (its Mode control). */
  let modeOptions = $state<ControlOption[]>([]);

  const agents = $derived(agentsStore.offered(settingsStore.current.enabledAlphaAgents));
  /** Claude Code's turned-off skills can't run, so they aren't offered. */
  const managed = $derived(agentsStore.loaded && agentsStore.supports(editing.agentId, 'skills'));
  const offered = $derived((skills.list ?? []).filter((s) => !managed || !(settingsStore.current.disabledSkills ?? []).includes(s.name)));
  /** The skill being edited stays a choice even if it's gone, so opening
   *  the form doesn't quietly drop it. */
  const skillChoices = $derived(
    editing.skill && !offered.some((s) => s.name === editing.skill)
      ? [{ name: editing.skill, description: 'Not found in this project now', source: 'project' as const }, ...offered]
      : offered,
  );
  const skillsLoaded = $derived(skills.agentId === editing.agentId && skills.list !== null);

  /** Why Save is off, in the words main would use (skill-schedule-schema.ts),
   *  so nothing waits for a click to say what is missing. */
  const saveBlocker = $derived.by(() => {
    if (!editing.agentId) return 'Pick an agent';
    if (!editing.skill) {
      if (!skillsLoaded) return "Loading the agent's skills…";
      // The picker says why the list is empty.
      return offered.length === 0 ? 'No skill to schedule' : 'Pick a skill above';
    }
    const { timing, trigger } = editing;
    if (trigger?.kind === 'githubLabel') {
      const label = trigger.label.trim();
      if (!label) return 'Enter the label to watch for';
      if (label.includes(',')) return 'Enter one label, without commas';
      if (label.length > MAX_LABEL_LENGTH) return `Keep the label under ${MAX_LABEL_LENGTH} characters`;
    } else if (trigger?.kind === 'followUp') {
      // The timing isn't used.
    } else if (timing.kind === 'every' && !(Number.isInteger(timing.hours) && timing.hours >= 1 && timing.hours <= 24 * 7)) {
      return 'Enter how many hours apart, from 1 to 168';
    }
    else if (timing.kind === 'daily' && parseTime(timing.time) === null) return 'Use a 24-hour time such as 09:00';
    if (!(Number.isInteger(editing.maxOpen) && editing.maxOpen >= 1 && editing.maxOpen <= MAX_OPEN_LIMIT)) {
      return `Allow from 1 to ${MAX_OPEN_LIMIT} open threads`;
    }
    return null;
  });

  /** The Select's value for "the default": an empty value reads as nothing picked. */
  const DEFAULT = '_default';
  const modes = $derived([{ value: DEFAULT, label: "Agent's default" }, ...modeOptions.filter((o) => o.value !== 'auto' || allowsAutoMode(editing)).map((o) => ({ value: o.value, label: o.label }))]);

  /** The fields as the form opened with them, once the agent is filled in:
   *  leaving with others asks first (skillsPanelStore.unlessUnsaved). */
  let baseline = $state<string | null>(null);
  $effect(() => {
    const now = JSON.stringify(editing);
    skillsPanelStore.formDirty = baseline !== null && now !== baseline;
  });
  onDestroy(() => { skillsPanelStore.formDirty = false; });

  onMount(() => {
    // Agents load on first use, and nothing may have used them yet.
    void agentsStore.load().then(() => {
      if (!editing.agentId) editing.agentId = agentsStore.defaultId ?? '';
      baseline = JSON.stringify(editing);
    });
  });

  // The picked agent's skills and modes, fetched again when it changes.
  $effect(() => {
    const agentId = editing.agentId;
    if (!agentId || skills.agentId === agentId) return;
    skills = { agentId, list: null, failed: false };
    window.groveBench.listAgentSkills(agentId, repoPath)
      .then((list) => { if (skills.agentId === agentId) skills = { agentId, list, failed: false }; })
      .catch(() => { if (skills.agentId === agentId) skills = { agentId, list: [], failed: true }; });
    window.groveBench.getAdapterControls(agentId)
      .then((controls) => {
        if (editing.agentId !== agentId) return;
        modeOptions = controls.find((c) => c.id === CONTROL_IDS.permissionMode)?.options ?? [];
        // A mode this agent doesn't have would quietly start in Ask instead.
        if (editing.permissionMode && !modeOptions.some((o) => o.value === editing.permissionMode)) editing.permissionMode = '';
      })
      .catch(() => { modeOptions = []; });
  });

  function setAgent(agentId: string) {
    if (agentId === editing.agentId) return;
    editing.agentId = agentId;
    // Skills belong to an agent: another agent may not have this one.
    editing.skill = '';
  }

  /** Every and Daily set the timing; Follow-up and Issue labelled set the
   *  trigger, keeping the timing for if you switch back. */
  const whenKind = $derived(editing.trigger && editing.trigger.kind !== 'timing' ? editing.trigger.kind : editing.timing.kind);
  /** Started by follow-ups (left in Grove, or issues found on GitHub). */
  const takesFollowUps = $derived(whenKind === 'followUp' || whenKind === 'githubLabel');

  function setWhenKind(kind: string) {
    if (kind === whenKind) return;
    if (kind === 'followUp') {
      editing.trigger = { kind: 'followUp', priority: 'normal' };
      return;
    }
    if (kind === 'githubLabel') {
      editing.trigger = { kind: 'githubLabel', label: '' };
      if (editing.permissionMode === 'auto') editing.permissionMode = '';
      return;
    }
    delete editing.trigger;
    if (kind === 'every' && editing.timing.kind !== 'every') editing.timing = { kind: 'every', hours: 4 };
    else if (kind === 'daily' && editing.timing.kind !== 'daily') editing.timing = { kind: 'daily', time: '09:00', weekdaysOnly: true };
  }

  const PRIORITIES: { value: FollowUpPriority; label: string }[] = [
    { value: 'high', label: 'High priority' },
    { value: 'normal', label: 'Normal or high' },
    { value: 'low', label: 'Any priority' },
  ];

  async function save() {
    if (saving) return;
    saving = true;
    formError = '';
    try {
      await schedulesStore.save(editing);
      skillsPanelStore.formDirty = false;
      onclose();
    } catch (e) {
      formError = stripIpcErrorPrefix(e instanceof Error ? e.message : String(e));
    } finally {
      saving = false;
    }
  }

  function agentName(id: string): string {
    return agentsStore.get(id)?.displayName ?? id;
  }
</script>

<div class="flex flex-col gap-3 min-w-0">
  <div class="text-xs text-muted-foreground">
    {editing.id ? 'Edit the schedule' : 'Schedule a skill'} in <span class="text-foreground">{store.repoDisplayName(repoPath)}</span>
  </div>

  <div class="flex flex-wrap items-end gap-3">
    <div class="flex flex-col gap-1">
      <Label for="schedule-agent">Agent</Label>
      <Select.Root type="single" value={editing.agentId} onValueChange={(v) => { if (v) setAgent(v); }}>
        <Select.Trigger id="schedule-agent" class="w-44">{editing.agentId ? agentName(editing.agentId) : 'Pick an agent'}</Select.Trigger>
        <Select.Content>
          {#each agents as agent (agent.id)}
            <Select.Item value={agent.id} label={agent.displayName} />
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
    <div class="flex flex-col gap-1 flex-1 min-w-48">
      <Label for="schedule-skill">Skill</Label>
      <Select.Root type="single" value={editing.skill} onValueChange={(v) => { if (v) editing.skill = v; }}>
        <Select.Trigger id="schedule-skill" class="w-full font-mono" disabled={skillChoices.length === 0}>
          {editing.skill || (!skillsLoaded ? 'Loading…' : skillChoices.length ? 'Pick a skill' : 'No skills found')}
        </Select.Trigger>
        <Select.Content>
          {#each skillChoices as skill (skill.name)}
            <Select.Item value={skill.name} label={skill.name} />
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
  </div>
  {#if skillsLoaded && skills.failed}
    <Notice tone="warning"><p>Couldn't read {agentName(editing.agentId)}'s skills in this project.</p></Notice>
  {:else if skillsLoaded && skillChoices.length === 0}
    <Notice tone="info">
      <p>{agentName(editing.agentId)} has no skills in this project{managed ? ' that are turned on' : ''}. Add a <code>SKILL.md</code> to one of its skills folders, then open this again.</p>
    </Notice>
  {/if}

  <div>
    <Label for="schedule-note" class="mb-1 block">Note <span class="text-muted-foreground font-normal">(optional, sent with the skill)</span></Label>
    <Textarea
      id="schedule-note"
      bind:value={editing.note}
      rows={3}
      maxlength={MAX_NOTE_LENGTH}
      placeholder="Take the top issue labelled agent-ready."
    />
  </div>

  <div class="flex flex-wrap items-end gap-3">
    <div class="flex flex-col gap-1">
      <Label for="schedule-mode">Mode</Label>
      <Select.Root type="single" value={editing.permissionMode || DEFAULT} onValueChange={(v) => { editing.permissionMode = !v || v === DEFAULT ? '' : v as PermissionMode; }}>
        <Select.Trigger id="schedule-mode" class="w-44">{modes.find((m) => m.value === (editing.permissionMode || DEFAULT))?.label}</Select.Trigger>
        <Select.Content>
          {#each modes as mode (mode.value)}
            <Select.Item value={mode.value} label={mode.label} />
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
    {#if !folderProject}
      <div class="flex flex-col gap-1">
        <Label>Runs in</Label>
        <Segmented.Root
          value={editing.start}
          onValueChange={(v) => { if (v === 'new' || v === 'folder') editing.start = v; }}
          aria-label="Runs in"
          class="h-9"
        >
          <Segmented.Item value="new" title="Each run gets its own branch and worktree">New branch</Segmented.Item>
          <Segmented.Item value="folder" title="Runs in the project folder, on whatever is checked out">Project folder</Segmented.Item>
        </Segmented.Root>
      </div>
    {/if}
  </div>

  <div class="flex flex-col gap-2">
    <Label>When</Label>
    <div class="flex flex-wrap items-center gap-3">
      <Segmented.Root value={whenKind} onValueChange={(v) => { if (v) setWhenKind(v); }} aria-label="When" class="h-9">
        <Segmented.Item value="every">Every</Segmented.Item>
        <Segmented.Item value="daily">Daily</Segmented.Item>
        <Segmented.Item value="followUp" title="Once for each follow-up left in this project from now on, with the follow-up as its task">Follow-up left</Segmented.Item>
        <Segmented.Item value="githubLabel" title="Once for each issue in this project's GitHub repository that gets a label from now on, with the issue as its task">Issue labelled</Segmented.Item>
      </Segmented.Root>
      {#if editing.trigger?.kind === 'githubLabel'}
        <Input class="w-44 font-mono" aria-label="Label" placeholder="agent-ready" bind:value={editing.trigger.label} />
      {:else if editing.trigger?.kind === 'followUp'}
        {@const trigger = editing.trigger}
        <Select.Root type="single" value={trigger.priority} onValueChange={(v: string) => { if (v === 'high' || v === 'normal' || v === 'low') trigger.priority = v; }}>
          <Select.Trigger class="w-40" aria-label="Which follow-ups">{PRIORITIES.find((p) => p.value === trigger.priority)?.label}</Select.Trigger>
          <Select.Content>
            {#each PRIORITIES as p (p.value)}
              <Select.Item value={p.value} label={p.label} />
            {/each}
          </Select.Content>
        </Select.Root>
      {:else if editing.timing.kind === 'every'}
        <div class="flex items-center gap-1.5">
          <Input type="number" min="1" max="168" class="w-20" aria-label="Hours between runs" bind:value={editing.timing.hours} />
          <span class="text-xs text-muted-foreground">hours</span>
        </div>
      {:else}
        <Input type="time" class="w-32" aria-label="Time of day" bind:value={editing.timing.time} />
        <label class="flex items-center gap-1.5 text-xs">
          <Checkbox bind:checked={editing.timing.weekdaysOnly} />
          Weekdays only
        </label>
      {/if}
    </div>
    <div class="flex items-center gap-1.5">
      <span class="text-xs text-muted-foreground">{takesFollowUps ? 'Wait while' : 'Skip a run while'}</span>
      <Input type="number" min="1" max={MAX_OPEN_LIMIT} class="w-16" aria-label="Open threads before a run is skipped" bind:value={editing.maxOpen} />
      <span class="text-xs text-muted-foreground">of its threads are still open</span>
    </div>
    {#if whenKind === 'followUp'}
      <p class="text-caption text-muted-foreground">
        Each follow-up left from now on starts one thread, with the follow-up as its task, as room allows: this limit, and Automatic work in Settings › Limits.
      </p>
    {:else if whenKind === 'githubLabel'}
      <p class="text-caption text-muted-foreground">
        Grove checks GitHub every 5 minutes, with your gh sign-in. Each open issue given this label from now on, by someone who can triage the repository, becomes a follow-up and starts one thread as room allows: this limit, and Automatic work in Settings › Limits. Issues labelled before are left alone, and so is one that changed after it got the label. Its threads never start in Auto mode, or in an agent mode Grove knows skips asking (such as YOLO). Other agent modes are used as you set them, so pick one that asks.
      </p>
    {/if}
  </div>

  {#if formError}
    <Notice tone="danger"><p>{formError}</p></Notice>
  {/if}

  {#if skillsPanelStore.pendingDiscard}
    <Confirm
      message="Discard your changes to this schedule?"
      confirm="Discard"
      onconfirm={() => skillsPanelStore.discardChanges()}
      oncancel={() => { skillsPanelStore.pendingDiscard = null; }}
    />
  {:else}
    <div class="flex items-center justify-end gap-2 pt-1">
      {#if saveBlocker}
        <span id="schedule-save-blocker" class="text-caption text-muted-foreground mr-auto">{saveBlocker}</span>
      {/if}
      <Button variant="subtle" size="sm" onclick={() => skillsPanelStore.unlessUnsaved(onclose)}>Cancel</Button>
      <Button
        size="sm"
        disabled={saving || !!saveBlocker}
        onclick={save}
        title={saveBlocker ?? undefined}
        aria-describedby={saveBlocker ? 'schedule-save-blocker' : undefined}
      >Save</Button>
    </div>
  {/if}
</div>
