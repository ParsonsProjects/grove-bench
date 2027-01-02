<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { mcpConfigStore } from '../../stores/mcpConfig.svelte.js';
  import { store } from '../../stores/sessions.svelte.js';
  import { agentsStore } from '../../stores/agents.svelte.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import * as Select from '$lib/components/ui/select/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import SettingsGroup from './SettingsGroup.svelte';
  import McpAddDialog from './McpAddDialog.svelte';
  import { keepFocus, moveFocus } from '../../lib/return-focus.js';
  import { heldFocus, nearestLeft, type HeldFocus } from '../../lib/list-focus.js';
  import type { McpConfigScope } from '../../../shared/types.js';
  import PlusIcon from '@lucide/svelte/icons/plus';

  /** Agents whose MCP config Grove can edit, and the one the section shows
   *  (undefined in the store: the default agent). */
  let mcpAgents = $derived(agentsStore.supporting('mcpConfig'));
  let mcpAgent = $derived(agentsStore.get(mcpConfigStore.adapterType ?? agentsStore.defaultId));

  // Listing health-checks every server (slow, e.g. `claude mcp list`), so it
  // loads on the first visit here rather than whenever Settings opens.
  // Keyed on `attempted`, not `loaded`: a listing that fails (no CLI on PATH,
  // a deleted project) would otherwise start another straight away.
  $effect(() => {
    if (mcpConfigStore.attempted || mcpConfigStore.loading) return;
    untrack(() => {
      // Start with the open conversation's agent (if it can edit MCP config),
      // else the default agent, else the first that can, and the open
      // project: project and local servers only list for one project.
      const active = store.activeSession;
      mcpConfigStore.adapterType ??= mcpAgents.find((a) => a.id === active?.agentType)?.id
        ?? mcpAgents.find((a) => a.id === agentsStore.defaultId)?.id ?? mcpAgents[0]?.id;
      void mcpConfigStore.showProject(mcpConfigStore.cwd ?? active?.repoPath ?? store.repos[0]);
    });
  });

  let mcpRepos = $state<string[]>([]);
  onMount(() => {
    window.groveBench.listRepos().then((repos) => { mcpRepos = repos; }).catch(() => {});
  });
  /** Projects to pick from: those with conversations plus any opened this run. */
  let projectOptions = $derived([...new Set([...mcpRepos, ...store.repos])]);
  const NO_PROJECT = '__none__';

  /** The Add server dialog is open. */
  let adding = $state(false);
  /** What was just added, shown for a few seconds. */
  let added = $state<string | null>(null);
  /** Server whose Remove is waiting for a second click. */
  let confirmingRemove = $state<string | null>(null);
  // A pending Remove is for one row of one list: drop it when the list
  // changes (another project or agent, or a refresh).
  $effect(() => {
    void mcpConfigStore.servers;
    void mcpConfigStore.cwd;
    void mcpConfigStore.adapterType;
    confirmingRemove = null;
  });

  function endConfirm(name: string) {
    confirmingRemove = null;
    void moveFocus(() => list?.querySelector(`[data-mcp-remove="${CSS.escape(name)}"]`));
  }

  /** What the list on screen was read for. A refresh of the same agent and
   *  project leaves it, and the keyboard on it, in place; another's servers
   *  never show under the one picked now. */
  const listFor = $derived(JSON.stringify([mcpConfigStore.adapterType, mcpConfigStore.cwd]));
  let shownFor = $state<string | null>(null);
  $effect(() => {
    if (!mcpConfigStore.loading && mcpConfigStore.loaded) shownFor = listFor;
  });
  const showLoading = $derived(mcpConfigStore.loading && (mcpConfigStore.servers.length === 0 || shownFor !== listFor));

  // A removed server's row goes: on to the one that takes its place.
  let list = $state<HTMLElement | null>(null);
  let addButton = $state<HTMLElement | null>(null);
  let held: HeldFocus | null = null;
  $effect.pre(() => {
    void mcpConfigStore.servers;
    held = heldFocus(list, 'li');
  });
  $effect(() => {
    void mcpConfigStore.servers;
    if (held?.item && !held.item.isConnected) {
      const next = nearestLeft(held);
      void moveFocus(() => next?.querySelector('button'), () => addButton);
    }
    held = null;
  });

  /** Load another list. Its picker is off meanwhile, which drops the
   *  keyboard: give it back after. */
  async function pick(load: Promise<void>, pickerId: string) {
    await load;
    void keepFocus(() => document.getElementById(pickerId));
  }

  /** The agent's own wording for configured servers. */
  let rules = $derived(mcpAgent?.mcp?.config);

  /** Add errors show in the Add server dialog. */
  const listError = $derived(mcpConfigStore.errorKind !== 'add' ? mcpConfigStore.error : null);

  function showAdded(names: string, scope: McpConfigScope) {
    // A worktree has only what is committed, so a restart alone isn't enough.
    const label = scope === 'project'
      ? `Added ${names} to the project. Commit .mcp.json for threads in a worktree: they get it once it is on their branch. Restart threads in the project folder itself to connect.`
      : `Added ${names}. Restart threads to connect.`;
    added = label;
    setTimeout(() => { if (added === label) added = null; }, 8000);
  }

  function statusLabel(status: string): string {
    return status === 'needs-approval' ? 'needs approval' : status === 'not-checked' ? 'not checked' : status;
  }

  function statusDot(status: string): string {
    return status === 'connected' ? 'bg-green-500'
      : status === 'pending' ? 'bg-status-working animate-pulse'
      : status === 'needs-auth' || status === 'needs-approval' ? 'bg-amber-500'
      : status === 'disabled' || status === 'rejected' || status === 'not-checked' ? 'bg-muted-foreground'
      : 'bg-red-500';
  }
</script>

{#snippet projectItems()}
  {#each projectOptions as option (option)}
    <Select.Item value={option} label={store.repoDisplayName(option)}>
      <div class="flex flex-col min-w-0">
        <span class="truncate">{store.repoDisplayName(option)}</span>
        <span class="text-xs text-muted-foreground truncate">{option}</span>
      </div>
    </Select.Item>
  {/each}
{/snippet}

<SettingsGroup>
  <div data-setting="mcp-servers" class="flex flex-col gap-3">
    <div class="flex items-start justify-between gap-3">
      <div>
        <h4 class="text-sm font-semibold text-foreground">Configured servers</h4>
        <p class="text-xs text-muted-foreground leading-relaxed mt-1">
          New and restarted threads pick them up. A project's reach threads in a worktree once <code>.mcp.json</code> is committed and on their branch.
        </p>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <Button variant="quiet" size="xs" onclick={() => mcpConfigStore.refresh()} busy={mcpConfigStore.loading}>
          {mcpConfigStore.loading ? 'Refreshing...' : 'Refresh'}
        </Button>
        <span data-setting="mcp-add">
          <Button bind:ref={addButton} variant="subtle-primary" size="xs" onclick={() => (adding = true)}>
            <PlusIcon class="size-3.5" aria-hidden="true" />
            Add server
          </Button>
        </span>
      </div>
    </div>

    {#if added}
      <p class="text-xs text-green-400" role="status">{added}</p>
    {/if}

    <!-- Each agent keeps its own MCP configuration. -->
    {#if mcpAgents.length > 1}
      <div class="flex items-center gap-2 max-w-xl">
        <Label for="settings-mcp-agent" class="text-xs w-16 shrink-0">Agent</Label>
        <Select.Root type="single" value={mcpAgent?.id ?? ''} onValueChange={(v) => { if (v) void pick(mcpConfigStore.showAgent(v), 'settings-mcp-agent'); }}>
          <Select.Trigger id="settings-mcp-agent" class="w-full" disabled={mcpConfigStore.loading}>
            <span class="truncate">{mcpAgent?.displayName ?? 'Select an agent...'}</span>
          </Select.Trigger>
          <Select.Content>
            {#each mcpAgents as agent (agent.id)}
              <Select.Item value={agent.id} label={agent.displayName} />
            {/each}
          </Select.Content>
        </Select.Root>
      </div>
    {/if}

    <!-- Project and local servers belong to one project, so the list is for one project at a time. -->
    <div class="flex items-center gap-2 max-w-xl">
      <Label for="settings-mcp-project" class="text-xs w-16 shrink-0">Project</Label>
      <Select.Root
        type="single"
        value={mcpConfigStore.cwd ?? NO_PROJECT}
        onValueChange={(v) => { if (v) void pick(mcpConfigStore.showProject(v === NO_PROJECT ? undefined : v), 'settings-mcp-project'); }}
      >
        <Select.Trigger id="settings-mcp-project" class="w-full" disabled={mcpConfigStore.loading} title={mcpConfigStore.cwd}>
          <span class="truncate">{mcpConfigStore.cwd ? store.repoDisplayName(mcpConfigStore.cwd) : 'None (user servers only)'}</span>
        </Select.Trigger>
        <Select.Content>
          <Select.Item value={NO_PROJECT} label="None (user servers only)" />
          {@render projectItems()}
        </Select.Content>
      </Select.Root>
    </div>

    {#if listError}
      <Notice tone="danger"><p class="whitespace-pre-wrap">{listError}</p></Notice>
    {/if}

    {#if mcpConfigStore.projectLeftOut && !showLoading}
      <Notice tone="info">
        <p>Only your own servers are listed. Listing this project's starts them, and you haven't said to use all of the project's settings. To be asked about them, start a thread that works in the project folder itself.</p>
      </Notice>
    {/if}

    {#if showLoading}
      <div class="flex items-center justify-center py-6 text-muted-foreground">
        <Pulse class="mr-2" />
        <span class="text-sm">Checking MCP server health. This can take a few seconds...</span>
      </div>
    {:else if mcpConfigStore.servers.length === 0}
      {#if mcpConfigStore.loaded}
        <p class="text-sm text-muted-foreground text-center py-4">No MCP servers configured yet.</p>
      {/if}
    {:else}
      <ul bind:this={list} class="flex flex-col gap-1.5" aria-label="Configured MCP servers">
        {#each mcpConfigStore.servers as server (server.name)}
          {@const unapproved = server.status === 'needs-approval' || server.status === 'rejected'}
          {@const pickScope = mcpConfigStore.pickScope?.name === server.name ? mcpConfigStore.pickScope.scopes : null}
          <li class="flex flex-wrap items-center gap-2.5 border border-border px-2.5 py-2">
            <span class="w-2 h-2 shrink-0 {statusDot(server.status)}" aria-hidden="true"></span>
            <div class="flex-1 min-w-0">
              <div class="font-mono text-xs text-foreground truncate">{server.name}</div>
              <div class="text-xs text-muted-foreground truncate" title={server.target}>
                {server.target}{server.transport ? ` · ${server.transport}` : ''} · {statusLabel(server.status)}
              </div>
              {#if server.managedBy}
                <div class="text-xs text-muted-foreground">{server.managedBy.hint}</div>
              {:else if server.statusHint}
                <div class="text-xs text-muted-foreground">{server.statusHint}</div>
              {:else if server.status === 'needs-approval'}
                <div class="text-xs text-muted-foreground">
                  {rules?.approvalHint ?? "Threads won't connect it until it is approved."}
                </div>
              {:else if server.status === 'rejected'}
                <div class="text-xs text-muted-foreground">
                  Turned down for this project. Approve it to let threads connect it.
                </div>
              {/if}
            </div>
            {#if server.managedBy}
              <!-- Owned by something else (e.g. a plugin): the agent can't remove it -->
              <Badge tone="muted">{server.managedBy.label}</Badge>
            {:else if confirmingRemove === server.name}
              <Confirm
                class="shrink-0 justify-end text-right"
                message="Remove {server.name}?"
                confirm="Remove"
                disabled={mcpConfigStore.actionInProgress !== null}
                onconfirm={() => { endConfirm(server.name); void mcpConfigStore.remove(server.name); }}
                oncancel={() => endConfirm(server.name)}
              />
            {:else}
              {#if unapproved && mcpConfigStore.cwd && rules?.approvalHint}
                <Button
                  variant="subtle"
                  size="xs"
                  busy={mcpConfigStore.actionInProgress !== null}
                  onclick={() => mcpConfigStore.approve(server.name)}
                  title="Approve for this project and its threads"
                >
                  {mcpConfigStore.actionInProgress === server.name && mcpConfigStore.actionKind === 'approve' ? 'Approving...' : 'Approve'}
                </Button>
              {/if}
              <Button
                variant="outline-destructive"
                size="xs"
                data-mcp-remove={server.name}
                busy={mcpConfigStore.actionInProgress !== null}
                onclick={() => (confirmingRemove = server.name)}
              >
                {mcpConfigStore.actionInProgress === server.name && mcpConfigStore.actionKind === 'remove' ? 'Removing...' : 'Remove'}
              </Button>
            {/if}
            {#if pickScope}
              <div class="basis-full flex flex-wrap items-center gap-2 text-xs" role="group" aria-label="Where to remove {server.name} from">
                <span class="text-muted-foreground" role="status">{server.name} is set up in {pickScope.length} places. Remove it from:</span>
                {#each pickScope as scope (scope)}
                  {@const known = rules?.scopes.find((s) => s.value === scope)}
                  <Button
                    variant="outline-destructive"
                    size="xs"
                    title={known?.description}
                    busy={mcpConfigStore.actionInProgress !== null}
                    onclick={() => mcpConfigStore.remove(server.name, scope)}
                  >{known?.label ?? scope}</Button>
                {/each}
                <Button variant="quiet" size="xs" onclick={() => { mcpConfigStore.pickScope = null; endConfirm(server.name); }}>Cancel</Button>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</SettingsGroup>

{#if adding}
  <McpAddDialog {projectItems} onclose={() => (adding = false)} onadded={showAdded} />
{/if}
