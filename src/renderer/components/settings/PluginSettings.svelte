<script lang="ts">
  import * as Tabs from '$lib/components/ui/tabs/index.js';
  import Fuse from 'fuse.js';
  import { installedKey, pluginStore } from '../../stores/plugins.svelte.js';
  import { agentsStore } from '../../stores/agents.svelte.js';
  import PluginCard from '../PluginCard.svelte';
  import { moveFocus } from '../../lib/return-focus.js';
  import { heldFocus, nearestLeft, type HeldFocus } from '../../lib/list-focus.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';

  let search = $state('');
  let view = $state('installed');

  const filteredInstalled = $derived.by(() => {
    if (!search.trim()) return pluginStore.installed;
    const fuse = new Fuse(pluginStore.installed, { keys: ['id'], threshold: 0.4 });
    return fuse.search(search).map((r) => r.item);
  });

  const filteredAvailable = $derived.by(() => {
    const notInstalled = pluginStore.available.filter(
      (a) => !pluginStore.isInstalled(a.pluginId)
    );
    if (!search.trim()) return notInstalled;
    const fuse = new Fuse(notInstalled, { keys: ['name', 'description'], threshold: 0.4 });
    return fuse.search(search).map((r) => r.item);
  });

  /** There are hundreds: search finds the rest. */
  const MOST_SHOWN = 100;
  const shownAvailable = $derived(filteredAvailable.slice(0, MOST_SHOWN));

  const busy = $derived(pluginStore.running !== null);
  /** Nothing to show yet. A later refresh leaves the list in place, and the
   *  keyboard on it. */
  const firstLoad = $derived(pluginStore.loading && pluginStore.installed.length === 0 && pluginStore.available.length === 0);

  // A card goes once its plugin is removed, or from Discover once installed:
  // on to the card that takes its place, else the list's tab.
  let root = $state<HTMLElement | null>(null);
  let held: HeldFocus | null = null;
  $effect.pre(() => {
    void filteredInstalled;
    void filteredAvailable;
    held = heldFocus(root, '[data-plugin]');
  });
  $effect(() => {
    void filteredInstalled;
    void filteredAvailable;
    if (held?.item && !held.item.isConnected) {
      const next = nearestLeft(held);
      void moveFocus(() => next?.querySelector('button'), () => root?.querySelector('[role="tab"][aria-selected="true"]'));
    }
    held = null;
  });

  /** The list couldn't be read, so an empty one says nothing. */
  const unknown = $derived(
    pluginStore.error !== null && pluginStore.installed.length === 0 && pluginStore.available.length === 0,
  );

  /** What this plugin's card shows: the action running on it, or why the
   *  last one failed. */
  function cardState(key: string) {
    return {
      action: pluginStore.running?.key === key ? pluginStore.running.action : null,
      error: pluginStore.failed?.key === key ? pluginStore.failed.message : null,
    };
  }

  function findAvailable(installedId: string) {
    return pluginStore.available.find((a) => a.pluginId === installedId);
  }

  // Plugins configure the built-in agent, whatever the default agent is (the
  // IPC calls don't name an agent).
  const pluginAgent = $derived(agentsStore.get(agentsStore.builtInDefaultId));
  const agentNote = $derived(
    agentsStore.list.length > 1 && pluginAgent ? `These plugins are for ${pluginAgent.displayName} threads.` : '',
  );
</script>

<div bind:this={root} data-setting="plugins" class="flex flex-col gap-3">
  {#if agentNote}
    <p class="text-xs text-muted-foreground">{agentNote}</p>
  {/if}
  {#if pluginStore.error}
    <Notice tone="danger">
      <p>Couldn't load your plugins: {pluginStore.error}</p>
      <p class="mt-1"><Button variant="link" size="inline" onclick={() => pluginStore.refresh()} busy={pluginStore.loading}>Try again</Button></p>
    </Notice>
  {/if}

  <Tabs.Root bind:value={view} class="flex flex-col gap-3">
    <div class="flex items-end gap-2 border-b border-border">
      <Tabs.List class="border-b-0" aria-label="Plugins">
        <Tabs.Trigger value="installed">Installed{unknown ? '' : ` (${pluginStore.installed.length})`}</Tabs.Trigger>
        <Tabs.Trigger value="discover">Discover</Tabs.Trigger>
      </Tabs.List>
      <div class="flex-1"></div>
      <Button variant="quiet" size="xs" class="mb-1" onclick={() => pluginStore.refresh()} busy={pluginStore.loading}>
        {pluginStore.loading ? 'Refreshing…' : 'Refresh'}
      </Button>
    </div>

    <Input type="search" bind:value={search} placeholder="Search plugins" aria-label="Search plugins" class="max-w-xl" />

    {#if firstLoad}
      <div class="flex items-center justify-center py-8 text-muted-foreground">
        <Pulse class="mr-2" />
        <span class="text-sm">Loading plugins...</span>
      </div>
    {:else if !unknown}
      <Tabs.Content value="installed">
        {#if filteredInstalled.length === 0}
          <p class="text-sm text-muted-foreground text-center py-8">
            {#if search}
              No matching installed plugins.
            {:else}
              No plugins installed yet. Find some under
              <Button variant="link" size="inline" onclick={() => (view = 'discover')}>Discover</Button>.
            {/if}
          </p>
        {:else}
          <div class="flex flex-col gap-2">
            {#each filteredInstalled as plugin (installedKey(plugin))}
              <PluginCard
                installed={plugin}
                available={findAvailable(plugin.id)}
                {busy}
                {...cardState(installedKey(plugin))}
                onuninstall={(p) => pluginStore.uninstall(p)}
                onenable={(p) => pluginStore.enable(p)}
                ondisable={(p) => pluginStore.disable(p)}
              />
            {/each}
          </div>
        {/if}
      </Tabs.Content>
      <Tabs.Content value="discover">
        <!-- Drawn only when open: hidden, its hundreds of cards still cost. -->
        {#if view !== 'discover'}
          <!-- nothing -->
        {:else if filteredAvailable.length === 0}
          <p class="text-sm text-muted-foreground text-center py-8">
            {search ? 'No matching plugins found.' : 'All available plugins are already installed.'}
          </p>
        {:else}
          <div class="flex flex-col gap-2">
            {#each shownAvailable as plugin (plugin.pluginId)}
              <PluginCard
                available={plugin}
                {busy}
                {...cardState(plugin.pluginId)}
                oninstall={(id) => pluginStore.install(id)}
              />
            {/each}
            {#if filteredAvailable.length > MOST_SHOWN}
              <p class="text-xs text-muted-foreground text-center py-2">Showing {MOST_SHOWN} of {filteredAvailable.length}. Search to find the others.</p>
            {/if}
          </div>
        {/if}
      </Tabs.Content>
    {/if}
  </Tabs.Root>
</div>
