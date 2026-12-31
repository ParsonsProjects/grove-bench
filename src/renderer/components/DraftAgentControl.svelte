<script lang="ts">
  /**
   * A new thread's Agent settings: the same button and popup as a running
   * thread's (SessionControlsPopover), but another agent is only a pick, as
   * nothing has started. Values live in the draft store and are sent with
   * the first message.
   */
  import { onMount } from 'svelte';
  import { draftStore } from '../stores/draft.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { controlSummary } from '../lib/control-hint.js';
  import { controlForKey, controlSpoken } from '../lib/control-shortcuts.js';
  import AgentSettingsPanel from './AgentSettingsPanel.svelte';
  import DraftAlsoTo from './DraftAlsoTo.svelte';
  import AgentSettingsTrigger from './AgentSettingsTrigger.svelte';
  import StatusBarPopover from './StatusBarPopover.svelte';

  let open = $state(false);

  const draft = $derived(draftStore.draft);
  const agentName = $derived(agentsStore.get(draft?.agentId)?.displayName ?? draft?.agentId ?? 'Agent');
  /** Alpha agents appear once turned on in Settings (enabledAlphaAgents). */
  const offered = $derived(agentsStore.offered(settingsStore.current.enabledAlphaAgents));
  const model = $derived(draftStore.effectiveModel);
  const modelLabel = $derived(draftStore.models.find((m) => m.value === model)?.label ?? model);
  /** The mode, and any other control off its default, for the button. */
  const summary = $derived(controlSummary(draftStore.descriptors, (id) => draftStore.controlValue(id)));

  onMount(() => { void agentsStore.load(); });

  /** What the last Alt+M, Alt+T or Alt+E set, said to a screen reader. */
  let spoken = $state('');
  function handleKeydown(e: KeyboardEvent) {
    const controlId = controlForKey(e);
    if (!controlId) return;
    e.preventDefault();
    const control = draftStore.cycleControl(controlId);
    spoken = controlSpoken(control, control && draftStore.controlValue(control.id));
  }
</script>

<svelte:window onkeydown={handleKeydown} />
<span class="sr-only" role="status">{spoken}</span>
<StatusBarPopover bind:open label="Agent settings" surface="list" panelClass="w-80 max-h-[70vh] overflow-y-auto">
  {#snippet trigger()}
    <AgentSettingsTrigger
      {agentName}
      {modelLabel}
      mode={summary.mode}
      details={summary.details}
      more={draftStore.alsoTo.length}
      {open}
      onclick={() => open = !open}
    />
  {/snippet}
  {#if draft}
    <AgentSettingsPanel
      agentId={draft.agentId}
      {agentName}
      agents={offered}
      onagent={(id: string) => draftStore.setAgent(id)}
      models={draftStore.models}
      {model}
      onmodel={(value: string) => draftStore.setModel(value)}
      controls={draftStore.descriptors}
      valueOf={(id: string) => draftStore.controlValue(id)}
      oncontrol={(id: string, value: string) => draftStore.setControl(id, value)}
    />
    <DraftAlsoTo agents={offered} />
  {/if}
</StatusBarPopover>
