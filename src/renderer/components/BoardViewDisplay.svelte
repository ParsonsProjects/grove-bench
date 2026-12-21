<script lang="ts">
  /**
   * The Display popover for the Board view in use (docs/sidebar-views-plan.md,
   * phase 4): what the lanes go by, the order of the cards, and the view's
   * icon. The columns are always the stages. Changes go into the view's
   * draft, as the filters do.
   */
  import { BOARD_LANE_FIELDS, type BoardLaneField } from '../../shared/board-views.js';
  import type { ViewIcon as ViewIconName } from '../../shared/sidebar-views.js';
  import { FIELD_LABELS } from '../lib/thread-views.js';
  import { BOARD_SORTS, BOARD_SORT_HINTS, BOARD_SORT_LABELS, isBoardSort } from '../lib/board.js';
  import { boardViewsStore } from '../stores/board.svelte.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import ViewIconPicker from './ViewIconPicker.svelte';

  let view = $derived(boardViewsStore.active);

  const laneOrNull = (value: string): BoardLaneField | null =>
    BOARD_LANE_FIELDS.find((f) => f === value) ?? null;

  const selectClass = 'min-w-0 flex-1 bg-card border border-border px-1.5 py-0.5 text-xs text-foreground focus:outline-none focus:border-primary';
  const labelClass = 'w-16 shrink-0 text-xs text-muted-foreground';
</script>

<div class="flex flex-col gap-2" data-view-display>
  <label class="flex items-center gap-2">
    <span class={labelClass}>Lanes</span>
    <select
      class={selectClass}
      value={view.lanes ?? ''}
      onchange={(e) => { const f = laneOrNull(e.currentTarget.value); boardViewsStore.edit((v) => { v.lanes = f; }); }}
    >
      <option value="">None</option>
      {#each BOARD_LANE_FIELDS as f (f)}
        <option value={f}>{FIELD_LABELS[f]}</option>
      {/each}
    </select>
  </label>

  <div class="flex items-center gap-2">
    <span id="board-view-sort-label" class={labelClass}>Cards</span>
    <Segmented.Root
      value={view.sort}
      onValueChange={(s) => { if (isBoardSort(s)) boardViewsStore.edit((v) => { v.sort = s; }); }}
      aria-labelledby="board-view-sort-label"
    >
      {#each BOARD_SORTS as sort (sort)}
        <Segmented.Item value={sort} title={BOARD_SORT_HINTS[sort]}>{BOARD_SORT_LABELS[sort]}</Segmented.Item>
      {/each}
    </Segmented.Root>
  </div>

  <p class="text-caption text-muted-foreground">Columns are always the stages, from Follow-ups to Done.</p>

  <ViewIconPicker icon={view.icon} onpick={(icon: ViewIconName) => boardViewsStore.edit((v) => { v.icon = icon; })} />
</div>
