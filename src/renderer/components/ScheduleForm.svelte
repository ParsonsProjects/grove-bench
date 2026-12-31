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
  import { moveFocus } from '../lib/return-focus.js';
  import { MAX_NOTE_LENGTH, MAX_OPEN_LIMIT, parseTime, skillMissingReason, type ScheduleTiming, type SkillMissing, type SkillScheduleInput } from '../../shared/skill-schedules.js';
  import { projectSettings, savedPermissionMode } from '../../shared/project-settings.js';
  import { CONTROL_IDS, type ControlOption, type PermissionMode, type SkillInfo } from '../../shared/types.js';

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
  /** The picked agent's own modes on the model a run gets (its Mode
   *  control), and the one it falls back to. */
  let modeOptions = $state<ControlOption[]>([]);
  let fallbackMode = $state('');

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
  /** Whether the skill is a file Grove found, now or when it was picked. */
  const fromFile = $derived(
    (skills.list ?? []).some((s) => s.name === editing.skill)
    || (!!initial?.fromFile && initial.skill === editing.skill && initial.agentId === editing.agentId),
  );
  const skillsLoaded = $derived(skills.agentId === editing.agentId && skills.list !== null);

  /** Why Save is off, in the words main would use (skill-schedule-schema.ts),
   *  so nothing waits for a click to say what is missing. */
  const saveBlocker = $derived.by(() => {
    if (!editing.agentId) return 'Pick an agent';
    if (!editing.skill) {
      if (!skillsLoaded) return "Loading the agent's skills…";
      if (skills.failed) return "Couldn't read the agent's skills";
      // The picker says why the list is empty.
      return offered.length === 0 ? 'No skill to schedule' : 'Pick a skill above';
    }
    const { timing } = editing;
    if (timing.kind === 'every' && !(Number.isInteger(timing.hours) && timing.hours >= 1 && timing.hours <= 24 * 7)) {
      return 'Enter how many hours apart, from 1 to 168';
    }
    if (timing.kind === 'daily' && parseTime(timing.time) === null) return 'Use a 24-hour time such as 09:00';
    if (!(Number.isInteger(editing.maxOpen) && editing.maxOpen >= 1 && editing.maxOpen <= MAX_OPEN_LIMIT)) {
      return `Allow from 1 to ${MAX_OPEN_LIMIT} open threads`;
    }
    return null;
  });

  /** The Select's value for "the default": an empty value reads as nothing picked. */
  const DEFAULT = '_default';
  const modeLabel = (mode: string) => modeOptions.find((o) => o.value === mode)?.label;
  /** The default by name, the project's own included: a run asks about
   *  nothing in some modes, so which one it gets mustn't be a guess. As main
   *  picks it (startingPermissionMode). */
  const defaultLabel = $derived.by(() => {
    const { agentId } = editing;
    const mode = modeLabel(savedPermissionMode(settingsStore.current, repoPath, agentId) || 'default') ?? modeLabel(fallbackMode);
    const whose = projectSettings(settingsStore.current, repoPath).permissionModes?.[agentId] ? "Project's default" : "Agent's default";
    return mode ? `${whose} (${mode})` : whose;
  });
  const modes = $derived([{ value: DEFAULT, label: defaultLabel }, ...modeOptions.map((o) => ({ value: o.value, label: o.label }))]);

  /** The fields as the form opened with them, once the agent is filled in:
   *  leaving with others asks first (skillsPanelStore.unlessUnsaved). */
  let baseline = $state<string | null>(null);
  $effect(() => {
    const now = JSON.stringify(editing);
    skillsPanelStore.formDirty = baseline !== null && now !== baseline;
  });
  onDestroy(() => { skillsPanelStore.formDirty = false; });

  let cancelButton = $state<HTMLElement | null>(null);
  /** What had the keyboard when "Discard your changes?" took it. */
  let askedFrom: Element | null = null;
  $effect.pre(() => {
    if (skillsPanelStore.pendingDiscard) askedFrom = document.activeElement;
  });
  // Cancel or Escape goes back there, or to Cancel if that has gone.
  $effect(() => {
    if (skillsPanelStore.pendingDiscard || !askedFrom) return;
    const from = askedFrom === document.body ? null : askedFrom;
    askedFrom = null;
    void moveFocus(() => from, () => cancelButton);
  });

  onMount(() => {
    // The button that opened the form went with the list it replaces.
    void moveFocus(() => document.getElementById('schedule-agent'));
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
    loadSkills(agentId);
    // A run gets the agent's default model, which may have fewer modes.
    window.groveBench.getAdapterControls(agentId, untrack(() => settingsStore.current.defaultModels?.[agentId]) || null)
      .then((controls) => {
        if (editing.agentId !== agentId) return;
        const control = controls.find((c) => c.id === CONTROL_IDS.permissionMode);
        modeOptions = control?.options ?? [];
        fallbackMode = control?.default ?? '';
        // A mode this agent doesn't have would quietly start in Ask instead.
        if (editing.permissionMode && !modeOptions.some((o) => o.value === editing.permissionMode)) editing.permissionMode = '';
      })
      .catch(() => { modeOptions = []; });
  });

  function loadSkills(agentId: string) {
    skills = { agentId, list: null, failed: false };
    window.groveBench.listAgentSkills(agentId, repoPath)
      .then((list) => { if (skills.agentId === agentId) skills = { agentId, list, failed: false }; })
      .catch(() => { if (skills.agentId === agentId) skills = { agentId, list: [], failed: true }; });
  }

  /** Why the runs as set now wouldn't have the skill; undefined until it's
   *  checked, which can take a fetch from GitHub. */
  let missing = $state<SkillMissing | null | undefined>(undefined);
  let checking: Promise<SkillMissing | null> | null = null;
  $effect(() => {
    const { agentId, skill, start } = editing;
    missing = undefined;
    checking = null;
    if (!skill || !skillsLoaded) return;
    const check = schedulesStore.missing({ repoPath, agentId, skill, start, fromFile });
    checking = check;
    void check.then((found) => { if (checking === check) missing = found; });
  });

  function setAgent(agentId: string) {
    if (agentId === editing.agentId) return;
    editing.agentId = agentId;
    // Skills belong to an agent: another agent may not have this one.
    editing.skill = '';
  }

  /** What each kind of timing holds while the other shows, so a look at the
   *  other doesn't lose what was typed. */
  const timings: { [K in ScheduleTiming['kind']]: Extract<ScheduleTiming, { kind: K }> } = {
    every: { kind: 'every', hours: 4 },
    daily: { kind: 'daily', time: '09:00', weekdaysOnly: true },
  };
  function setTimingKind(kind: string) {
    if (kind === editing.timing.kind || (kind !== 'every' && kind !== 'daily')) return;
    Object.assign(timings, { [editing.timing.kind]: $state.snapshot(editing.timing) });
    editing.timing = timings[kind];
  }

  async function save() {
    if (saving) return;
    saving = true;
    formError = '';
    try {
      const { fromFile: _, ...fields } = editing;
      await schedulesStore.save({ ...fields, ...(fromFile ? { fromFile } : {}) });
      // Saved before the check was done: said once it is.
      if (missing === undefined) {
        const { skill } = fields;
        void checking?.then((found) => { if (found) store.setError(`Runs of "${skill}" will be skipped for now: ${skillMissingReason(found)}.`); });
      }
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
          {editing.skill || (!skillsLoaded ? 'Loading…' : skillChoices.length ? 'Pick a skill' : skills.failed ? "Couldn't read them" : 'No skills found')}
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
    <Notice tone="warning">
      {#snippet actions()}
        <Button variant="subtle" size="2xs" onclick={() => loadSkills(editing.agentId)}>Try again</Button>
      {/snippet}
      <p>Couldn't read {agentName(editing.agentId)}'s skills in this project.</p>
    </Notice>
  {:else if skillsLoaded && skillChoices.length === 0}
    <Notice tone="info">
      <p>{agentName(editing.agentId)} has no skills in this project{managed ? ' that are turned on' : ''}. Add a <code>SKILL.md</code> to one of its skills folders, then open this again.</p>
    </Notice>
  {/if}

  {#if missing}
    <Notice tone="warning">
      <p>Runs will be skipped for now: {skillMissingReason(missing)}{missing.why === 'base' ? ', or run it in the project folder, which has it' : ''}.</p>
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
        <Select.Trigger id="schedule-mode" class="w-60"><span class="truncate">{modes.find((m) => m.value === (editing.permissionMode || DEFAULT))?.label ?? editing.permissionMode}</span></Select.Trigger>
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
      <Segmented.Root value={editing.timing.kind} onValueChange={(v) => { if (v) setTimingKind(v); }} aria-label="When" class="h-9">
        <Segmented.Item value="every">Every</Segmented.Item>
        <Segmented.Item value="daily">Daily</Segmented.Item>
      </Segmented.Root>
      {#if editing.timing.kind === 'every'}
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
      <span class="text-xs text-muted-foreground">Skip a run while</span>
      <Input type="number" min="1" max={MAX_OPEN_LIMIT} class="w-16" aria-label="Open threads before a run is skipped" bind:value={editing.maxOpen} />
      <span class="text-xs text-muted-foreground">of its threads are still open</span>
    </div>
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
      <Button bind:ref={cancelButton} variant="subtle" size="sm" onclick={() => skillsPanelStore.unlessUnsaved(onclose)}>Cancel</Button>
      <Button
        size="sm"
        busy={saving}
        disabled={!!saveBlocker}
        onclick={save}
        title={saveBlocker ?? undefined}
        aria-describedby={saveBlocker ? 'schedule-save-blocker' : undefined}
      >Save</Button>
    </div>
  {/if}
</div>
