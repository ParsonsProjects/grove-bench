<script lang="ts">
  /**
   * The foot of the message box: one line of lozenges, each a word or two
   * that opens a popup with the detail (lib/lozenge.ts): the agent's
   * settings, what the agent is doing, and the context meter. (The branch
   * and its PR are the header's PR button and tab; MCP and Skills are in the
   * thread's own menu: ThreadHeader.) Each part is its own component (StatusBar*.svelte), and
   * every popup in it is
   * a StatusBarPopover, so they all open, close and take Escape the same
   * way. This file lays the parts out and owns what they share: the model
   * list and the Alt+M / Alt+T / Alt+E shortcuts.
   */
  import { onMount, onDestroy } from 'svelte';
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { CONTROL_IDS } from '../../shared/types.js';
  import { matchesKey, modalOpen } from '../lib/keyboard-shortcuts.js';
  import { contextUsage } from '../lib/context-usage.js';
  import SessionControlsPopover from './SessionControlsPopover.svelte';
  import ContextGrove from './ContextGrove.svelte';
  import StatusBarActivity from './StatusBarActivity.svelte';
  import StatusBarContext from './StatusBarContext.svelte';

  let { sessionId }: { sessionId: string } = $props();

  /** Model list for the agent-settings popover and the context-window fallback. */
  let modelOptions = $state<Array<{ value: string; label: string; contextWindow?: number }>>([]);

  // The model picker lists this conversation's own agent's models; a Codex
  // conversation must not be offered Claude models. Unknown agent type falls
  // back to the default agent, as before.
  let sessionAgentType = $derived(store.sessions.find((s) => s.id === sessionId)?.agentType);
  $effect(() => {
    const agentType = sessionAgentType;
    let cancelled = false;
    const load = () => {
      window.groveBench.getModels(agentType).then((models) => {
        if (!cancelled) modelOptions = models.map((m) => ({ value: m.id, label: m.label, contextWindow: m.contextWindow }));
      }).catch(() => { /* keep the last list */ });
    };
    load();
    // The agent reports its current list when a conversation starts.
    const unsubscribe = window.groveBench.onModelsChanged((adapterId) => {
      if (!agentType || adapterId === agentType) load();
    });
    return () => { cancelled = true; unsubscribe(); };
  });

  let model = $derived(messageStore.getModel(sessionId));
  // SDK-reported window wins; before the first result, fall back to the
  // selected model's known window (e.g. 1M for Opus), then 200k.
  let contextWindow = $derived(
    messageStore.contextWindowBySession[sessionId]
      ?? modelOptions.find((o) => o.value === model)?.contextWindow
      ?? 200_000
  );
  /** For the grove along the top, which grows as the context fills. */
  let usedPercent = $derived(contextUsage(messageStore.getUsage(sessionId), contextWindow).usedPercent);

  function handleKeydown(e: KeyboardEvent) {
    // Every conversation's StatusBar is mounted at once (inactive panes hidden
    // via CSS), so ignore shortcuts unless this is the active conversation.
    // Otherwise Alt+M/T/E cycles the control on every open conversation.
    if (store.activeSessionId !== sessionId) return;
    // Not behind a dialog: the mode decides what the agent may do without
    // asking, and the user couldn't see it change.
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || modalOpen()) return;
    if (matchesKey(e, 'm')) {
      e.preventDefault();
      messageStore.cycleControl(sessionId, CONTROL_IDS.permissionMode);
    }
    if (matchesKey(e, 't')) {
      e.preventDefault();
      messageStore.cycleControl(sessionId, CONTROL_IDS.thinking);
    }
    if (matchesKey(e, 'e')) {
      e.preventDefault();
      messageStore.cycleControl(sessionId, CONTROL_IDS.effort);
    }
  }

  onMount(() => window.addEventListener('keydown', handleKeydown));
  onDestroy(() => window.removeEventListener('keydown', handleKeydown));
</script>

{#if settingsStore.current.groveCharacters}
  <!-- Stands on the message box's top border (PromptEditor's root is the
       nearest positioned box), so the border is the grove's ground. Only
       the open conversation's grove plays out its growth. -->
  <ContextGrove seed={sessionId} percent={usedPercent} animate={store.activeSessionId === sessionId} class="absolute inset-x-0 top-0" />
{/if}
<!-- Beside an open panel in a small window this row is about 200px wide.
     Everything stays; narrow, the parts shrink instead: the model's name is
     cut shorter, the activity keeps only its square and the context only
     its number. -->
<div data-status-bar class="@container flex items-center gap-1.5 min-w-0 text-xs text-muted-foreground">
  <SessionControlsPopover {sessionId} {modelOptions} />
  <StatusBarActivity {sessionId} />
  <span class="flex-1"></span>
  <StatusBarContext {sessionId} {contextWindow} />
</div>
