<script lang="ts">
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import { moveFocus } from '../lib/return-focus.js';
  import type { PluginAction } from '../stores/plugins.svelte.js';
  import type { InstalledPlugin, AvailablePlugin } from '../../shared/types.js';

  interface Props {
    installed?: InstalledPlugin;
    available?: AvailablePlugin;
    /** Any plugin action is running: one at a time. */
    busy: boolean;
    /** The one running on this plugin. */
    action?: PluginAction | null;
    /** Why the last one on this plugin failed. */
    error?: string | null;
    oninstall?: (pluginId: string) => void;
    onuninstall?: (plugin: InstalledPlugin) => void;
    onenable?: (plugin: InstalledPlugin) => void;
    ondisable?: (plugin: InstalledPlugin) => void;
  }

  let { installed, available, busy, action = null, error = null, oninstall, onuninstall, onenable, ondisable }: Props = $props();

  const name = $derived(installed ? installed.id.split('@')[0] : available?.name ?? '');
  const description = $derived(available?.description ?? '');
  /** Comes with Claude Code: it can be off, but not removed, and has no version. */
  const builtIn = $derived(installed?.id.endsWith('@builtin') ?? false);
  const marketplace = $derived(builtIn ? 'Comes with Claude Code' : installed ? installed.id.split('@')[1] : available?.marketplaceName ?? '');
  const version = $derived(installed?.version ?? available?.version ?? '');
  const scope = $derived(installed?.scope);
  const enabled = $derived(installed?.enabled ?? true);
  /** A project's plugin Claude Code couldn't be asked about in its folder. */
  const unknown = $derived(!!installed?.projectPath && installed.enabled === undefined);
  const installCount = $derived(available?.installCount);

  /** Remove asks once more before uninstalling. */
  let confirmingRemove = $state(false);
  let removeButton = $state<HTMLElement | null>(null);
  function endConfirm() {
    confirmingRemove = false;
    void moveFocus(() => removeButton);
  }

  function formatCount(n: number): string {
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
  }
</script>

<div data-plugin class="border border-border p-3 flex flex-col gap-2 bg-card">
  <div class="flex items-start justify-between gap-2">
    <div class="min-w-0">
      <div class="flex items-center gap-2">
        <span class="text-sm font-medium text-foreground truncate">{name}</span>
        {#if version && !builtIn}<Badge tone="muted" variant="solid">v{version}</Badge>{/if}
        {#if scope}
          <Badge tone="muted" variant="solid">{scope}</Badge>
        {/if}
        {#if installed && !enabled}
          <Badge tone="warning" variant="soft">disabled</Badge>
        {:else if unknown}
          <Badge tone="muted" variant="soft" title="Its project's folder wasn't found, or took too long to read, so whether it is on isn't known.">not checked</Badge>
        {/if}
      </div>
      {#if description}
        <p class="text-xs text-muted-foreground mt-1 line-clamp-2">{description}</p>
      {/if}
      <div class="flex items-center gap-3 mt-1.5">
        {#if marketplace}
          <span class="text-xs text-muted-foreground">{marketplace}</span>
        {/if}
        {#if installed?.projectPath}
          <span class="text-xs text-muted-foreground truncate" title={installed.projectPath}>{installed.projectPath}</span>
        {/if}
        {#if installCount != null}
          <span class="text-xs text-muted-foreground">{formatCount(installCount)} installs</span>
        {/if}
      </div>
    </div>

    <div class="flex items-center gap-1 shrink-0">
      {#if installed && confirmingRemove}
        <Confirm
          class="justify-end text-right"
          message="Remove {name}?"
          confirm="Remove"
          disabled={busy}
          onconfirm={() => { endConfirm(); onuninstall?.(installed); }}
          oncancel={endConfirm}
        />
      {:else if installed}
        <!-- One button both ways, so it keeps the keyboard when pressed -->
        <Button
          variant={enabled ? 'quiet' : 'subtle-primary'}
          size="xs"
          {busy}
          onclick={() => (enabled ? ondisable : onenable)?.(installed)}
        >{action === 'disable' ? 'Disabling…' : action === 'enable' ? 'Enabling…' : enabled ? 'Disable' : 'Enable'}</Button>
        {#if !builtIn}<Button
          bind:ref={removeButton}
          variant="outline-destructive"
          size="xs"
          {busy}
          onclick={() => (confirmingRemove = true)}
        >{action === 'uninstall' ? 'Removing…' : 'Remove'}</Button>{/if}
      {:else if available}
        <Button
          variant="subtle-primary"
          size="xs"
          {busy}
          onclick={() => oninstall?.(available.pluginId)}
        >{action === 'install' ? 'Installing…' : 'Install'}</Button>
      {/if}
    </div>
  </div>
  {#if error}
    <p class="text-xs text-destructive break-words" role="alert">{error}</p>
  {/if}
</div>
