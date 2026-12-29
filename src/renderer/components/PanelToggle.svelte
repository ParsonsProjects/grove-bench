<script lang="ts">
  import { tick } from 'svelte';
  import PanelLeftCloseIcon from '@lucide/svelte/icons/panel-left-close';
  import PanelLeftOpenIcon from '@lucide/svelte/icons/panel-left-open';
  import type { CollapsiblePanel } from '../../shared/types.js';
  import { focusLost } from '../lib/return-focus.js';
  import { panelStore } from '../stores/panels.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';

  /** Folds a sidebar down to its rail, or opens it again. */
  let { panel, label, class: className = '' }: {
    panel: CollapsiblePanel;
    /** What the panel is, for the tooltip: "Collapse {label}". */
    label: string;
    class?: string;
  } = $props();

  let collapsed = $derived(panelStore.isCollapsed(panel));
  let button = $state<HTMLElement | null>(null);

  /** The rail and the open panel each have a toggle, so the one pressed goes
   *  or hides: the keyboard moves to the other. Left alone when it was
   *  elsewhere, or when this one is still there. */
  async function toggle() {
    const pressed = button;
    panelStore.toggle(panel);
    await tick();
    const gone = !pressed?.isConnected || pressed.checkVisibility?.() === false;
    if (!gone || !(focusLost() || document.activeElement === pressed)) return;
    for (const other of document.querySelectorAll<HTMLElement>(`[data-panel-toggle="${panel}"]`)) {
      // Every thread's panes stay mounted, so there can be hidden ones.
      if (other === pressed || other.checkVisibility?.() === false) continue;
      other.focus();
      return;
    }
  }

  let action = $derived(`${collapsed ? 'Expand' : 'Collapse'} ${label}`);
</script>

<Button
  variant="quiet"
  size="icon-xs"
  bind:ref={button}
  onclick={toggle}
  aria-expanded={!collapsed}
  aria-label={action}
  title={action}
  data-panel-toggle={panel}
  class={className}
>
  {#if collapsed}
    <PanelLeftOpenIcon aria-hidden="true" />
  {:else}
    <PanelLeftCloseIcon aria-hidden="true" />
  {/if}
</Button>
