<script lang="ts">
  /** A view's icon, picked in its Display popover (sidebar and Board). */
  import { VIEW_ICONS, type ViewIcon as Icon } from '../../shared/sidebar-views.js';
  import ViewIcon from './ViewIcon.svelte';

  let { icon: current, onpick }: { icon: Icon; onpick: (icon: Icon) => void } = $props();
</script>

<div class="flex flex-col gap-1 pt-1 border-t border-border">
  <span class="text-caption text-muted-foreground">Icon</span>
  <div class="flex flex-wrap gap-1" role="group" aria-label="View icon">
    {#each VIEW_ICONS as icon (icon)}
      <button
        type="button"
        aria-pressed={current === icon}
        aria-label={icon}
        onclick={() => onpick(icon)}
        class="p-1 border transition-colors
          {current === icon ? 'border-primary bg-accent text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-accent/50'}"
      ><ViewIcon {icon} /></button>
    {/each}
  </div>
</div>
