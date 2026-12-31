<script lang="ts">
  /**
   * More agents and models to send a new thread's message to, as the last
   * line of its Agent settings: each ticked one gets a thread, branch and
   * copy of the project of its own, named after its model.
   */
  import type { AgentSummary } from '../../shared/types.js';
  import { agentReady } from '../../shared/prerequisites.js';
  import { branchFor, MAX_ALSO_TO, sameTarget, threadLabels, type AlsoTo } from '../lib/also-send.js';
  import { agentModelsStore } from '../stores/agentModels.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { prerequisitesStore } from '../stores/prerequisites.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import PopupRow from './PopupRow.svelte';
  import { menuItem } from '$lib/components/ui/menu/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import CheckIcon from '@lucide/svelte/icons/check';

  let { agents }: { agents: AgentSummary[] } = $props();

  let open = $state(false);
  const blocked = $derived(draftStore.oneAgentOnly);
  const picked = $derived(draftStore.alsoTo);
  /** What the others are called, as their threads will be. */
  const labels = $derived(threadLabels([draftStore.ownTarget, ...picked], (id) => agentsStore.get(id)?.displayName ?? id).slice(1));
  const full = $derived(picked.length >= MAX_ALSO_TO);

  /** One that isn't signed in would only start a thread that fails. */
  const isReady = (id: string) => id === draftStore.draft?.agentId || (!!store.prerequisites && agentReady(store.prerequisites, id));
  const ready = $derived(agents.filter((a) => isReady(a.id)));
  const notReady = $derived(agents.filter((a) => !isReady(a.id)));

  function toggle() {
    open = !open;
    if (!open) return;
    for (const a of agents) void agentModelsStore.load(a.id);
    if (notReady.length > 0) void prerequisitesStore.refresh();
  }

  /** What an agent can be sent the message on: its models, or itself when it
   *  lists none. Not what the draft starts on already. */
  function targets(agent: AgentSummary): AlsoTo[] {
    const models = agentModelsStore.get(agent.id);
    const all = models.length > 0
      ? models.map((m) => ({ agentId: agent.id, model: m.value, label: m.label }))
      : [{ agentId: agent.id, model: '', label: agent.displayName }];
    return all.filter((t) => !sameTarget(t, draftStore.ownTarget));
  }

  /** Those picked that load a project's own settings without asking, as
   *  AgentSettingsPanel says of the draft's own agent. */
  const unasked = $derived(agents.filter((a) => a.capabilities.asksProjectSettings === false && picked.some((t) => t.agentId === a.id)));

  /** The branches the others get when this one is named. */
  const branches = $derived.by(() => {
    const start = draftStore.draft?.start;
    const name = start?.kind === 'new' ? start.branchName.trim() : '';
    return name ? labels.map((label) => branchFor(name, label)).join(', ') : '';
  });
</script>

<PopupRow
  label="Also send to"
  value={labels.length > 0 ? labels.join(', ') : 'none'}
  open={open && !blocked}
  ontoggle={blocked ? undefined : toggle}
  title={blocked ?? 'Send the first message to other agents or models too, each in its own thread'}
  testid="draft-also-to"
>
  {#each ready as agent (agent.id)}
    {@const offered = targets(agent)}
    {#if offered.length > 0}
      <SectionLabel class="px-3 pt-1.5 pb-0.5">{agent.displayName}</SectionLabel>
      {#each offered as target (target.model)}
        {@const on = picked.some((t) => sameTarget(t, target))}
        <button
          type="button"
          role="checkbox"
          aria-checked={on}
          disabled={full && !on}
          onclick={() => draftStore.toggleAlsoTo(target)}
          class={menuItem({ selected: on, class: 'pl-3 disabled:opacity-50' })}
        >
          <CheckIcon class="size-3 shrink-0 {on ? '' : 'invisible'}" aria-hidden="true" />
          <span class="truncate">{target.model ? target.label : 'Its own choice of model'}</span>
        </button>
      {/each}
    {/if}
  {/each}
  {#if unasked.length > 0}
    <p class="px-3 pt-1.5 text-caption text-muted-foreground">{unasked.map((a) => a.displayName).join(' and ')} {unasked.length > 1 ? 'load' : 'loads'} a project's own settings without asking you first. They can run programs.</p>
  {/if}
  {#if notReady.length > 0}
    <p class="px-3 pt-1.5 text-caption text-muted-foreground">Not set up or signed in: {notReady.map((a) => a.displayName).join(', ')}. Pick one under Agent to set it up.</p>
  {/if}
  <p class="px-3 pt-1.5 text-caption text-muted-foreground">
    Up to {MAX_ALSO_TO}. Each gets its own thread, branch and copy of the project, and uses its own tokens. They start in the mode picked here, or their agent's default if it doesn't have it.
    {#if branches}Their branches: {branches}.{/if}
  </p>
</PopupRow>
