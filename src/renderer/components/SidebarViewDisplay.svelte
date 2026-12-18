<script lang="ts">
  /**
   * The Display popover for the view in use (docs/sidebar-views-plan.md):
   * headings, a second level of them, the order, and what each row shows.
   * Changes go into the view's draft, as the filters do.
   */
  import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
  import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
  import {
    ROW_DETAILS, VIEW_FIELDS, VIEW_ICONS, VIEW_ORDERS,
    type RowDetail, type ViewField, type ViewOrder,
  } from '../../shared/sidebar-views.js';
  import { FIELD_LABELS } from '../lib/thread-views.js';
  import { sidebarViewsStore } from '../stores/sidebarViews.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import SidebarViewIcon from './SidebarViewIcon.svelte';

  let view = $derived(sidebarViewsStore.active);

  const ORDER_LABELS: Record<ViewOrder, string> = {
    lastActive: 'Last active',
    created: 'Created',
    name: 'Name',
    status: 'Status',
    project: 'Project',
  };

  const ROW_LABELS: Record<RowDetail, string> = {
    project: 'Project',
    group: 'Group',
    agent: 'Agent',
    pr: 'Pull request',
    age: 'Age',
    changes: 'Changes',
    doing: 'What it is doing',
  };

  const selectClass = 'min-w-0 flex-1 bg-card border border-border px-1.5 py-0.5 text-xs text-foreground focus:outline-none focus:border-primary disabled:opacity-50';
  const rowClass = 'flex items-center gap-2';
  const labelClass = 'w-16 shrink-0 text-xs text-muted-foreground';

  const fieldOrNull = (value: string): ViewField | null =>
    (VIEW_FIELDS as readonly string[]).includes(value) ? (value as ViewField) : null;
</script>

<div class="flex flex-col gap-2" data-view-display>
  <label class={rowClass}>
    <span class={labelClass}>Group by</span>
    <select
      class={selectClass}
      value={view.groupBy ?? ''}
      onchange={(e) => { const f = fieldOrNull(e.currentTarget.value); sidebarViewsStore.edit((v) => { v.groupBy = f; }); }}
    >
      <option value="">None</option>
      {#each VIEW_FIELDS as f (f)}
        <option value={f}>{FIELD_LABELS[f]}</option>
      {/each}
    </select>
  </label>

  <label class={rowClass}>
    <span class={labelClass}>Then by</span>
    <select
      class={selectClass}
      value={view.thenBy ?? ''}
      disabled={!view.groupBy}
      onchange={(e) => { const f = fieldOrNull(e.currentTarget.value); sidebarViewsStore.edit((v) => { v.thenBy = f; }); }}
    >
      <option value="">None</option>
      {#each VIEW_FIELDS.filter((f) => f !== view.groupBy) as f (f)}
        <option value={f}>{FIELD_LABELS[f]}</option>
      {/each}
    </select>
  </label>

  <div class={rowClass}>
    <label for="sidebar-view-order" class={labelClass}>Order by</label>
    <select
      id="sidebar-view-order"
      class={selectClass}
      value={view.order}
      onchange={(e) => { const o = e.currentTarget.value as ViewOrder; sidebarViewsStore.edit((v) => { v.order = o; }); }}
    >
      {#each VIEW_ORDERS as o (o)}
        <option value={o}>{ORDER_LABELS[o]}</option>
      {/each}
    </select>
    <Button
      variant="subtle"
      size="icon-2xs"
      onclick={() => sidebarViewsStore.edit((v) => { v.dir = v.dir === 'asc' ? 'desc' : 'asc'; })}
      aria-label={view.dir === 'asc' ? 'Ascending. Switch to descending' : 'Descending. Switch to ascending'}
      title={view.dir === 'asc' ? 'Ascending' : 'Descending'}
    >
      {#if view.dir === 'asc'}<ArrowUpIcon />{:else}<ArrowDownIcon />{/if}
    </Button>
  </div>

  <label class="flex items-center gap-2 text-xs text-foreground">
    <Checkbox
      checked={view.showEmptyGroups}
      disabled={!view.groupBy}
      onCheckedChange={(c) => sidebarViewsStore.edit((v) => { v.showEmptyGroups = c === true; })}
    />
    Show empty headings
  </label>

  <div class="flex flex-col gap-1 pt-1 border-t border-border">
    <span class="text-caption text-muted-foreground">Rows show</span>
    <div class="flex flex-wrap gap-1" role="group" aria-label="Rows show">
      {#each ROW_DETAILS as d (d)}
        {@const on = view.rows[d]}
        <button
          type="button"
          aria-pressed={on}
          onclick={() => sidebarViewsStore.edit((v) => { v.rows[d] = !v.rows[d]; })}
          class="px-1.5 py-0.5 text-caption border transition-colors
            {on ? 'border-primary bg-accent text-foreground' : 'border-border text-muted-foreground hover:text-foreground hover:bg-accent/50'}"
        >{ROW_LABELS[d]}</button>
      {/each}
    </div>
  </div>

  <div class="flex flex-col gap-1 pt-1 border-t border-border">
    <span class="text-caption text-muted-foreground">Icon</span>
    <div class="flex flex-wrap gap-1" role="group" aria-label="View icon">
      {#each VIEW_ICONS as icon (icon)}
        <button
          type="button"
          aria-pressed={view.icon === icon}
          aria-label={icon}
          onclick={() => sidebarViewsStore.edit((v) => { v.icon = icon; })}
          class="p-1 border transition-colors
            {view.icon === icon ? 'border-primary bg-accent text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-accent/50'}"
        ><SidebarViewIcon {icon} /></button>
      {/each}
    </div>
  </div>
</div>
