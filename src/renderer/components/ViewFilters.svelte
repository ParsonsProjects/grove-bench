<script lang="ts" generics="V extends BaseView">
  /**
   * The Filter popover's rules for the view in use (docs/sidebar-views-plan.md):
   * each rule is a field, is or is not, and the values to match. Changes go
   * into the view's draft, so they show as "Changed" until saved.
   */
  import XIcon from '@lucide/svelte/icons/x';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import { FILTER_FIELDS, type FilterField } from '../../shared/sidebar-views.js';
  import { FIELD_LABELS, fieldChoices, type ThreadFacts, type ViewContext } from '../lib/thread-views.js';
  import type { BaseView, ViewsStore } from '../stores/views.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { keepFocus } from '../lib/return-focus.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';

  let { store, facts, ctx, hiddenValues = {}, everything }: {
    store: ViewsStore<V>;
    facts: ThreadFacts[];
    ctx: ViewContext;
    /** Values not offered (the Board's Closed status: it shows open threads). */
    hiddenValues?: Partial<Record<FilterField, readonly string[]>>;
    /** What it says with no filter yet. */
    everything: string;
  } = $props();

  let view = $derived(store.active);

  const offered = (field: FilterField) =>
    fieldChoices(field, facts, ctx).filter((c) => !hiddenValues[field]?.includes(c.value));

  const selectClass = 'min-w-0 bg-card border border-border px-1.5 py-0.5 text-xs text-foreground focus:outline-none focus:border-primary';

  function addRule() {
    const used = new Set(view.filters.map((r) => r.field));
    const field = FILTER_FIELDS.find((f) => !used.has(f)) ?? 'status';
    store.edit((v) => { v.filters.push({ field, op: 'is', values: [] }); });
  }

  function setField(i: number, field: FilterField) {
    // Values belong to the field they were picked for.
    store.edit((v) => { v.filters[i] = { field, op: v.filters[i].op, values: [] }; });
  }

  function setOp(i: number, op: 'is' | 'not') {
    store.edit((v) => { v.filters[i].op = op; });
  }

  function toggleValue(i: number, value: string) {
    store.edit((v) => {
      const values = v.filters[i].values;
      v.filters[i].values = values.includes(value) ? values.filter((x) => x !== value) : [...values, value];
    });
  }

  let box = $state<HTMLElement | null>(null);
  const removeButton = (i: number) => [...(box?.querySelectorAll('[data-remove-rule]') ?? [])].at(i);

  /** The rule goes with its button: on to the next one's, or Add filter. */
  function removeRule(i: number) {
    store.edit((v) => { v.filters.splice(i, 1); });
    void keepFocus(() => removeButton(i), () => removeButton(-1), () => box?.querySelector('[data-add-rule]'));
  }

  /** A value no longer there goes from the list once taken out. */
  function dropValue(i: number, value: string) {
    toggleValue(i, value);
    void keepFocus(() => removeButton(i));
  }
</script>

<div class="flex flex-col gap-2" data-view-filter bind:this={box}>
  {#if view.filters.length > 1}
    <div class="flex items-center gap-1.5 text-xs text-muted-foreground">
      <span>Show threads that match</span>
      <Segmented.Root
        value={view.match}
        onValueChange={(m) => store.edit((v) => { v.match = m === 'any' ? 'any' : 'all'; })}
        aria-label="Match"
      >
        <Segmented.Item value="all">all</Segmented.Item>
        <Segmented.Item value="any">any</Segmented.Item>
      </Segmented.Root>
    </div>
  {/if}

  {#each view.filters as rule, i (i)}
    {@const choices = offered(rule.field)}
    <div class="flex flex-col gap-1.5 border border-border p-2" data-filter-rule={rule.field}>
      <div class="flex items-center gap-1.5">
        <select
          value={rule.field}
          onchange={(e) => setField(i, e.currentTarget.value as FilterField)}
          aria-label="Filter field"
          class="{selectClass} flex-1"
        >
          {#each FILTER_FIELDS as f (f)}
            <option value={f}>{FIELD_LABELS[f]}</option>
          {/each}
        </select>
        <Segmented.Root
          value={rule.op}
          onValueChange={(op) => setOp(i, op === 'not' ? 'not' : 'is')}
          aria-label="{FIELD_LABELS[rule.field]} is or is not"
        >
          <Segmented.Item value="is">is</Segmented.Item>
          <Segmented.Item value="not">is not</Segmented.Item>
        </Segmented.Root>
        <Button variant="quiet-destructive" size="icon-2xs" onclick={() => removeRule(i)} data-remove-rule aria-label="Remove the {FIELD_LABELS[rule.field]} filter" title="Remove this filter">
          <XIcon />
        </Button>
      </div>
      <div class="flex flex-wrap gap-1" role="group" aria-label="{FIELD_LABELS[rule.field]} values">
        {#each choices as c (c.value)}
          {@const on = rule.values.includes(c.value)}
          <button
            type="button"
            aria-pressed={on}
            onclick={() => toggleValue(i, c.value)}
            class="px-1.5 py-0.5 text-caption border transition-colors
              {on ? 'border-primary bg-accent text-foreground' : 'border-border text-muted-foreground hover:text-foreground hover:bg-accent/50'}"
          >{c.label}</button>
        {/each}
        <!-- Values picked before, that no thread or list has now (a removed project). -->
        {#each rule.values.filter((v) => !choices.some((c) => c.value === v)) as gone (gone)}
          <button
            type="button"
            aria-pressed="true"
            onclick={() => dropValue(i, gone)}
            class="px-1.5 py-0.5 text-caption border border-primary bg-accent text-muted-foreground line-through"
            title="No longer there. Click to take it out of the filter"
          >{gone}</button>
        {/each}
        {#if choices.length === 0}
          <span class="text-caption text-muted-foreground">No values yet</span>
        {/if}
      </div>
      {#if rule.values.length === 0}
        <p class="text-caption text-muted-foreground">Pick a value or more. Until then this filter hides nothing.</p>
      {/if}
      {#if rule.field === 'pr' || rule.field === 'review'}
        <p class="text-caption text-muted-foreground">Pull requests are checked for open threads only, so a closed one can show an old state.</p>
      {/if}
    </div>
  {/each}

  {#if view.filters.length === 0}
    <p class="text-xs text-muted-foreground">{everything}</p>
  {/if}

  <Button variant="subtle" size="xs" class="self-start" onclick={addRule} data-add-rule disabled={view.filters.length >= 20}>
    <PlusIcon />Add filter
  </Button>
</div>
