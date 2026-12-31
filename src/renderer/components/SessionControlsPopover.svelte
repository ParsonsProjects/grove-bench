<script lang="ts">
  /**
   * One status-bar trigger for everything that shapes how a session's agent
   * runs: agent (provider), model, and every control the adapter declares for
   * that model (mode, thinking, speed, ...). Opens AgentSettingsPanel above
   * the message box's foot; picking another agent there asks how to switch. Values flow through the messages store so
   * the Alt+M / Alt+T shortcuts and this popover always agree.
   */
  import { onMount } from 'svelte';
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { offeredForNew } from '../stores/agents.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { usageStore } from '../stores/usage.svelte.js';
  import { planAlertStore } from '../stores/planAlerts.svelte.js';
  import { agentModelsStore, type ModelOption } from '../stores/agentModels.svelte.js';
  import type { AgentSummary } from '../../shared/types.js';
  import { goneAgentName } from '../../shared/acp-agents.js';
  import { controlSummary } from '../lib/control-hint.js';
  import AgentSettingsPanel from './AgentSettingsPanel.svelte';
  import AgentSettingsTrigger from './AgentSettingsTrigger.svelte';
  import StatusBarPopover from './StatusBarPopover.svelte';
  import { stripIpcErrorPrefix } from '../lib/mcp-errors.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { backgroundAgentRunning } from '../lib/thread-working.js';
  import { backgroundShells } from '../lib/background-shells.js';
  import { Button } from '$lib/components/ui/button/index.js';

  let { sessionId, modelOptions = [] }: { sessionId: string; modelOptions?: ModelOption[] } = $props();

  const uid = $props.id();
  let open = $state(false);
  /** The line it opens on: the plan usage when an alert sent you here. */
  let initial = $state('model');
  $effect(() => { if (!open) initial = 'model'; });
  let adapters = $state<Array<Pick<AgentSummary, 'id' | 'displayName' | 'stage'> & { asksProjectSettings: boolean }>>([]);

  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  // Sessions always carry an agentType; the first registered adapter is the
  // default for anything that predates it (demo data, old manifests).
  let agentType = $derived(session?.agentType || adapters[0]?.id || '');
  let agentName = $derived(adapters.find((a) => a.id === agentType)?.displayName || goneAgentName(agentType) || 'Agent');
  /** The agents to pick from: this conversation's agent, and the ones a new
   *  conversation can start with (alpha agents once turned on in Settings). */
  let agentChoices = $derived(adapters.filter((a) => a.id === agentType || offeredForNew(a, settingsStore.current.enabledAlphaAgents)));
  let model = $derived(messageStore.getModel(sessionId));
  let modelLabel = $derived(modelOptions.find((o) => o.value === model)?.label ?? model);
  let controls = $derived(messageStore.getControlDescriptors(sessionId));

  /** The mode, and any other control off its default, for the button. */
  let summary = $derived(controlSummary(controls, (id) => messageStore.getControlValue(sessionId, id)));

  $effect(() => { void messageStore.loadControls(sessionId); });

  // ── Plan usage ("runway") for the session's provider ──
  // Opening the popover is the moment the numbers matter — refresh unless
  // they are only seconds old.
  $effect(() => {
    if (open) usageStore.refresh(sessionId, { providerId: agentType, minAgeMs: 15_000 }).catch(() => {});
  });
  // The plan usage alert's View usage asks this thread's popover to open.
  $effect(() => {
    if (planAlertStore.usageRequest === sessionId) {
      planAlertStore.usageRequest = null;
      initial = 'usage';
      open = true;
    }
  });

  function choose(controlId: string, value: string) {
    if (messageStore.getControlValue(sessionId, controlId) === value) return;
    messageStore.setControl(sessionId, controlId, value).catch((e) => console.error(`Failed to set ${controlId}:`, e));
  }

  /** The other agent picked, waiting for the user to choose
   *  how to switch (or to start a new conversation with it instead). */
  let switchTo = $state<{ id: string; displayName: string } | null>(null);
  /** It had this thread before, so it carries on in its own session. */
  let returning = $state(false);
  let switching = $state(false);
  let switchError = $state('');
  $effect(() => { if (!open) { switchTo = null; switchError = ''; } });
  let running = $derived(messageStore.getIsRunning(sessionId));
  let hasQueue = $derived(messageStore.getQueue(sessionId).length > 0 || messageStore.getSteers(sessionId).length > 0);
  /** What else a switch stops: 'agents', 'commands' or both, or nothing. */
  let inBackground = $derived(session ? [
    ...(backgroundAgentRunning(session) ? ['agents'] : []),
    ...(backgroundShells(session).length > 0 ? ['commands'] : []),
  ].join(' and ') : '');

  // The settings and the question take each other's place, and the button
  // that was pressed goes with them.
  let switchEl = $state<HTMLElement | null>(null);
  let settingsEl = $state<HTMLElement | null>(null);
  function askSwitch(id: string) {
    switchTo = agentChoices.find((a) => a.id === id) ?? null;
    returning = false;
    window.groveBench.canReturnToAgent(sessionId, id).then((can) => { if (switchTo?.id === id) returning = can; }).catch(() => {});
    void keepFocus(() => switchEl?.querySelector('[data-cancel]'));
  }
  function cancelSwitch() {
    switchTo = null;
    switchError = '';
    initial = 'agent';
    // The Agent line, which is the one open.
    void keepFocus(() => settingsEl?.querySelector('[aria-expanded="true"]'));
  }

  /** Hand this conversation to another agent (main's switchAgent). */
  async function switchAgent(adapterId: string, transcript: boolean) {
    switching = true;
    switchError = '';
    try {
      await messageStore.switchAgent(sessionId, adapterId, transcript);
      // Said here for a thread that isn't running, which sends no events: one
      // whose agent was gone starts on the new one (App.svelte).
      if (session) session.agentType = adapterId;
      open = false;
    } catch (e) {
      switchError = stripIpcErrorPrefix(e instanceof Error ? e.message : String(e));
    } finally {
      switching = false;
    }
  }

  let asksProjectSettings = $derived(adapters.find((a) => a.id === agentType)?.asksProjectSettings === true);
  /** Drop the answer about the project's own settings, so the thread asks. */
  async function askProjectSettings(): Promise<string> {
    if (!(await window.groveBench.askProjectSettingsAgain(sessionId))) return 'This project has nothing to ask about.';
    if (running) return 'The thread asks when the agent finishes.';
    if (session?.status === 'sleeping') return 'The thread asks with your next message.';
    // The question is in the thread now.
    open = false;
    return '';
  }

  /** Leave this conversation on its agent and start a new one with
   *  `adapterId` in the same project, as a draft. */
  function startWithAgent(adapterId: string) {
    if (!session) return;
    open = false;
    draftStore.open(session.repoPath, { agentId: adapterId });
  }

  onMount(() => {
    window.groveBench.listAdapters().then((list) => {
      adapters = list.map((a) => ({ id: a.id, displayName: a.displayName, stage: a.stage, asksProjectSettings: a.capabilities?.asksProjectSettings === true }));
    }).catch(() => {});
  });
</script>

<StatusBarPopover bind:open label="Agent settings" surface="list" panelClass="w-80 max-h-[70vh] overflow-y-auto">
  {#snippet trigger()}
    <AgentSettingsTrigger
      {agentName}
      {modelLabel}
      mode={summary.mode}
      details={summary.details}
      {open}
      onclick={() => open = !open}
    />
  {/snippet}

  {#if switchTo}
    {@const target = switchTo}
    <!-- In place of the settings until it's answered. Switching sends the
         thread to another provider only if the user picks the transcript
         button, which says so. -->
    <div bind:this={switchEl} class="flex flex-col gap-2 px-3 py-2" role="group" aria-label="Switch agent" aria-describedby="{uid}-switch {uid}-what">
      <p id="{uid}-switch" class="font-medium text-foreground">Switch this thread {returning ? 'back ' : ''}to {target.displayName}?</p>
      <p id="{uid}-what" class="text-muted-foreground">
        The thread, its files and checkpoints stay.
        {#if returning}
          {target.displayName} had this thread before and still remembers its own part. It can get a transcript of what was said since, and of any earlier transcript it never got, with your next message that isn't a slash command:
        {:else}
          {target.displayName} can get a transcript with your next message that isn't a slash command, to carry on where {agentName} left off:
        {/if}
        your messages with the text files attached to them, the replies, the names of the files changed, and where your other attached files are saved, so it can read them.
        It can look up what a long one leaves out.
        That transcript goes to {target.displayName}'s provider.
        {#if running}The turn that is running now stops{inBackground && `, and so do the background ${inBackground} still running`}.
          {#if hasQueue}What is queued then waits for Resume.{/if}
        {:else if inBackground}The background {inBackground} still running stop.{/if}
      </p>
      {#if switchError}<p class="text-destructive" role="alert">{switchError}</p>{/if}
      <div class="flex flex-col items-start gap-1.5">
        <Button size="xs" busy={switching} onclick={() => switchAgent(target.id, true)}>Switch and send the transcript</Button>
        <Button variant="subtle" size="xs" busy={switching} onclick={() => switchAgent(target.id, false)}>Switch without it</Button>
        <span class="flex items-center gap-2">
          <Button variant="link" size="xs" class="px-0" onclick={() => startWithAgent(target.id)}>New thread instead</Button>
          <Button variant="quiet" size="xs" onclick={cancelSwitch} data-cancel>Cancel</Button>
        </span>
      </div>
    </div>
  {:else}
    <div class="contents" bind:this={settingsEl}>
    <AgentSettingsPanel
      agentId={agentType}
      {agentName}
      agents={agentChoices}
      onagent={askSwitch}
      started
      models={modelOptions}
      {model}
      onmodel={(id: string) => void agentModelsStore.switchTo(sessionId, id)}
      {controls}
      valueOf={(id: string) => messageStore.getControlValue(sessionId, id)}
      oncontrol={choose}
      onaskproject={asksProjectSettings ? askProjectSettings : undefined}
      {initial}
    />
    </div>
  {/if}
</StatusBarPopover>
