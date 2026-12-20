<script lang="ts">
  /**
   * The top of the sidebar list (docs/sidebar-views-plan.md): which view is
   * in use, with its menu of views; the Filter and Display buttons; the
   * Changed line while the view has unsaved changes; and a chip for each of
   * its filters. The list itself is the Sidebar's.
   */
  import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
  import ListFilterIcon from '@lucide/svelte/icons/list-filter';
  import SlidersHorizontalIcon from '@lucide/svelte/icons/sliders-horizontal';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import PencilIcon from '@lucide/svelte/icons/pencil';
  import Trash2Icon from '@lucide/svelte/icons/trash-2';
  import RotateCcwIcon from '@lucide/svelte/icons/rotate-ccw';
  import FolderPlusIcon from '@lucide/svelte/icons/folder-plus';
  import LayersIcon from '@lucide/svelte/icons/layers';
  import XIcon from '@lucide/svelte/icons/x';
  import { tick } from 'svelte';
  import type { ViewFilter } from '../../shared/sidebar-views.js';
  import { FIELD_LABELS, choiceLabel, countView, type ThreadFacts, type ViewContext } from '../lib/thread-views.js';
  import { lazyComponent } from '../lib/lazy-component.js';
  import { addProject } from '../lib/add-project.js';
  import { sidebarViewsStore } from '../stores/sidebarViews.svelte.js';
  import { groupStore } from '../stores/groups.svelte.js';
  import { menuItem, menuLabel, menuSeparator } from '$lib/components/ui/menu/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import StatusBarPopover from './StatusBarPopover.svelte';
  import SidebarViewIcon from './SidebarViewIcon.svelte';

  let { facts, ctx }: { facts: ThreadFacts[]; ctx: ViewContext } = $props();

  const loadFilter = lazyComponent(() => import('./SidebarViewFilter.svelte'));
  const loadDisplay = lazyComponent(() => import('./SidebarViewDisplay.svelte'));
  // Both start loading when the pointer or focus reaches their button, so
  // they are there by the click. A failed load is said in the popover.

  let view = $derived(sidebarViewsStore.active);
  let changed = $derived(sidebarViewsStore.isChanged(view.id));
  let ruleCount = $derived(view.filters.filter((r) => r.values.length > 0).length);

  let menuOpen = $state(false);
  let filterOpen = $state(false);
  let displayOpen = $state(false);

  /** What the views menu shows: the list, or a name field, or a question. */
  let mode = $state<'list' | 'new' | 'rename' | 'delete'>('list');
  let nameValue = $state('');
  let nameInput = $state<HTMLInputElement | null>(null);

  /** Save as new, from the Changed line: the name field in its place. */
  let savingAs = $state(false);
  let saveAsName = $state('');
  let saveAsInput = $state<HTMLInputElement | null>(null);

  let pickerButton = $state<HTMLButtonElement | null>(null);
  let filterButton = $state<HTMLElement | null>(null);
  let menuList = $state<HTMLDivElement | null>(null);
  let deleteBox = $state<HTMLDivElement | null>(null);

  $effect(() => {
    if (!menuOpen) mode = 'list';
  });

  // Opened, focus goes to the view in use, so the arrow keys start there.
  $effect(() => {
    if (!menuOpen || mode !== 'list' || !menuList) return;
    menuList.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
  });

  // Asked before deleting: focus goes to Cancel, the safe answer.
  $effect(() => {
    if (mode === 'delete') deleteBox?.querySelector<HTMLElement>('button')?.focus();
  });

  /** The menu's rows, top to bottom: views, then actions. */
  function menuRows(): HTMLElement[] {
    return [...(menuList?.querySelectorAll<HTMLElement>('[data-menu-row]') ?? [])];
  }

  /** Up and Down move through the menu's rows, Home and End to its ends. */
  function menuKeydown(e: KeyboardEvent) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const rows = menuRows();
    if (rows.length === 0) return;
    e.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0
      : e.key === 'End' ? rows.length - 1
      : e.key === 'ArrowDown' ? (at + 1) % rows.length
      : (at <= 0 ? rows.length : at) - 1;
    rows[next].focus();
  }

  /** Close the menu and put focus back on the view's name, where it was
   *  opened from, rather than lose it with the row that was pressed. */
  async function closeMenu() {
    menuOpen = false;
    await tick();
    pickerButton?.focus();
  }

  async function askName(next: 'new' | 'rename') {
    mode = next;
    nameValue = next === 'rename' ? view.name : '';
    await tick();
    nameInput?.focus();
    nameInput?.select();
  }

  function confirmName() {
    if (mode === 'new') sidebarViewsStore.create(nameValue);
    else if (mode === 'rename') sidebarViewsStore.rename(view.id, nameValue);
    void closeMenu();
  }

  function nameKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') { e.preventDefault(); confirmName(); }
  }

  function pick(id: string) {
    sidebarViewsStore.select(id);
    void closeMenu();
  }

  async function startSaveAs() {
    savingAs = true;
    saveAsName = `${view.name} copy`;
    await tick();
    saveAsInput?.focus();
    saveAsInput?.select();
  }

  function confirmSaveAs() {
    sidebarViewsStore.saveAsNew(saveAsName);
    savingAs = false;
  }

  function saveAsKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') { e.preventDefault(); confirmSaveAs(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); savingAs = false; }
  }

  $effect(() => {
    if (!changed) savingAs = false;
  });

  /** A chip's words: "Status is not Closed", with values no longer there
   *  marked so. */
  function chipText(rule: ViewFilter): string {
    const values = rule.values.map((v) => choiceLabel(rule.field, v, facts, ctx) ?? `${v} (removed)`);
    return `${FIELD_LABELS[rule.field]} ${rule.op === 'is' ? 'is' : 'is not'} ${values.join(', ')}`;
  }

  /** From a chip, outside the popover: opened once this click is over, or
   *  the popover would take the click as one outside and close again. */
  function openFilter() {
    displayOpen = false;
    setTimeout(() => { filterOpen = true; });
  }

  /** Take a filter off from its chip. The chip goes, so focus moves to the
   *  next chip's ✕, or to Filter when it was the last. */
  async function removeRule(index: number) {
    const chips = [...document.querySelectorAll<HTMLElement>('[data-filter-chip-remove]')];
    const at = chips.findIndex((c) => c === document.activeElement);
    sidebarViewsStore.edit((v) => { v.filters.splice(index, 1); });
    if (at < 0) return;
    await tick();
    const left = [...document.querySelectorAll<HTMLElement>('[data-filter-chip-remove]')];
    (left[Math.min(at, left.length - 1)] ?? filterButton)?.focus();
  }

  const inputClass = 'w-full text-xs bg-card border border-border px-2 py-1 text-foreground focus:outline-none focus:border-primary';
</script>

<div class="px-3 pt-2 flex flex-col gap-1.5" data-view-bar>
  <div class="flex items-center gap-1">
    <StatusBarPopover bind:open={menuOpen} side="below" surface="list" panelClass="w-64 max-h-[70vh] overflow-auto" class="min-w-0 flex-1" label="Views" testid="view-menu">
      {#snippet trigger()}
        <button
          type="button"
          bind:this={pickerButton}
          onclick={() => { menuOpen = !menuOpen; }}
          aria-expanded={menuOpen}
          aria-haspopup="dialog"
          aria-label="View: {view.name}, {countView(view, facts, ctx)} threads. Choose a view"
          class="w-full min-w-0 flex items-center gap-1.5 px-2 py-1 text-left hover:bg-sidebar-accent/50 transition-colors"
          data-popover-trigger
          data-view-picker
        >
          <SidebarViewIcon icon={view.icon} class="size-3.5 shrink-0 text-muted-foreground" />
          <span class="text-sm font-medium truncate min-w-0">{view.name}</span>
          {#if changed}<span class="size-1.5 shrink-0 rounded-full bg-muted-foreground" title="Changed, not saved"></span>{/if}
          <span class="text-caption text-muted-foreground shrink-0">{countView(view, facts, ctx)}</span>
          <ChevronDownIcon class="size-3 shrink-0 text-muted-foreground ml-auto" />
        </button>
      {/snippet}

      {#if mode === 'new' || mode === 'rename'}
        <div class="px-2 py-1.5 flex flex-col gap-1.5">
          <span class={menuLabel.replace('px-2 ', '')}>{mode === 'new' ? 'New view' : 'Rename view'}</span>
          <input
            bind:this={nameInput}
            bind:value={nameValue}
            onkeydown={nameKeydown}
            maxlength="80"
            placeholder="View name"
            aria-label="View name"
            class={inputClass}
          />
          <div class="flex gap-1.5 justify-end">
            <Button variant="subtle" size="xs" onclick={() => { mode = 'list'; }}>Cancel</Button>
            <Button size="xs" onclick={confirmName} disabled={mode === 'rename' && !nameValue.trim()}>{mode === 'new' ? 'Create' : 'Rename'}</Button>
          </div>
        </div>
      {:else if mode === 'delete'}
        <div class="px-2 py-1.5" bind:this={deleteBox}>
          <Confirm
            message={`Delete the view "${view.name}"? Threads stay as they are.`}
            confirm="Delete view"
            stretch
            onconfirm={() => { sidebarViewsStore.remove(view.id); void closeMenu(); }}
            oncancel={() => { mode = 'list'; }}
          />
        </div>
      {:else}
        <div class={menuLabel} id="sidebar-views-label">Views</div>
        <!-- Rows are buttons, so Tab goes through them too; Up and Down move
             between them, as in a menu. -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div bind:this={menuList} onkeydown={menuKeydown} class="contents" data-menu-keys>
        <div role="group" aria-labelledby="sidebar-views-label">
          {#each sidebarViewsStore.views as v (v.id)}
            {@const shown = sidebarViewsStore.current(v.id) ?? v}
            {@const selected = v.id === view.id}
            <button
              type="button"
              aria-current={selected ? 'true' : undefined}
              onclick={() => pick(v.id)}
              class={menuItem({ selected })}
              data-view-option={v.id}
              data-menu-row
            >
              <SidebarViewIcon icon={shown.icon} class="size-3.5 text-muted-foreground" />
              <span class="truncate min-w-0 flex-1">{shown.name}</span>
              {#if sidebarViewsStore.isChanged(v.id)}<span class="size-1.5 shrink-0 rounded-full bg-muted-foreground" title="Changed, not saved"></span>{/if}
              <span class="text-caption text-muted-foreground shrink-0">{countView(shown, facts, ctx)}</span>
            </button>
          {/each}
        </div>
        <div class={menuSeparator}></div>
        <button type="button" class={menuItem()} onclick={() => askName('new')} data-menu-row><PlusIcon />New view</button>
        <button type="button" class={menuItem()} onclick={() => askName('rename')} data-menu-row><PencilIcon />Rename view</button>
        {#if sidebarViewsStore.views.length > 1}
          <button type="button" class={menuItem({ tone: 'destructive' })} onclick={() => { mode = 'delete'; }} data-menu-row><Trash2Icon />Delete view</button>
        {/if}
        <button type="button" class={menuItem()} onclick={() => { sidebarViewsStore.resetStarters(); void closeMenu(); }} data-menu-row title="Put Open, Projects, Groups, Needs me and Pull requests back as they came. Your own views stay">
          <RotateCcwIcon />Reset starter views
        </button>
        <div class={menuSeparator}></div>
        <button type="button" class={menuItem()} onclick={() => { menuOpen = false; void addProject(); }} data-menu-row><FolderPlusIcon />Add a project</button>
        <button type="button" class={menuItem()} onclick={() => { menuOpen = false; groupStore.nameRequest = { kind: 'new' }; }} title="Threads in different projects that belong to one piece of work" data-menu-row>
          <LayersIcon />New group
        </button>
        </div>
      {/if}
    </StatusBarPopover>

    <StatusBarPopover bind:open={filterOpen} side="below" align="right" panelClass="w-72 max-h-[70vh] overflow-auto" label="Filter" testid="view-filter">
      {#snippet trigger()}
        <Button
          bind:ref={filterButton}
          variant="quiet"
          size="icon-2xs"
          onclick={() => { filterOpen = !filterOpen; displayOpen = false; }}
          onpointerenter={() => void loadFilter().catch(() => {})}
          onfocus={() => void loadFilter().catch(() => {})}
          aria-expanded={filterOpen}
          aria-label={ruleCount ? `Filter, ${ruleCount} on` : 'Filter'}
          title="Filter"
          class="relative {ruleCount ? 'text-foreground' : ''}"
          data-popover-trigger
        >
          <ListFilterIcon />
          {#if ruleCount}<span class="absolute -top-0.5 -right-0.5 text-micro leading-none text-foreground">{ruleCount}</span>{/if}
        </Button>
      {/snippet}
      {#await loadFilter()}
        <p class="text-xs text-muted-foreground">Loading…</p>
      {:then Filter}
        <Filter {facts} {ctx} />
      {:catch}
        <p class="text-xs text-destructive">The filter could not load. Restart Grove Bench to try again.</p>
      {/await}
    </StatusBarPopover>

    <StatusBarPopover bind:open={displayOpen} side="below" align="right" panelClass="w-64" label="Display" testid="view-display">
      {#snippet trigger()}
        <Button
          variant="quiet"
          size="icon-2xs"
          onclick={() => { displayOpen = !displayOpen; filterOpen = false; }}
          onpointerenter={() => void loadDisplay().catch(() => {})}
          onfocus={() => void loadDisplay().catch(() => {})}
          aria-expanded={displayOpen}
          aria-label="Display"
          title="Display: headings, order and what rows show"
          data-popover-trigger
        >
          <SlidersHorizontalIcon />
        </Button>
      {/snippet}
      {#await loadDisplay()}
        <p class="text-xs text-muted-foreground">Loading…</p>
      {:then Display}
        <Display />
      {:catch}
        <p class="text-xs text-destructive">Display could not load. Restart Grove Bench to try again.</p>
      {/await}
    </StatusBarPopover>
  </div>

  {#if changed}
    <div class="flex flex-wrap items-center gap-1 pl-2 text-caption text-muted-foreground" data-view-changed>
      {#if savingAs}
        <input
          bind:this={saveAsInput}
          bind:value={saveAsName}
          onkeydown={saveAsKeydown}
          maxlength="80"
          aria-label="New view name"
          class="{inputClass} flex-1 min-w-0 py-0.5"
        />
        <Button size="2xs" onclick={confirmSaveAs}>Save</Button>
        <Button variant="subtle" size="2xs" onclick={() => { savingAs = false; }}>Cancel</Button>
      {:else}
        <span class="mr-auto">Changed</span>
        <Button variant="subtle-primary" size="2xs" onclick={() => sidebarViewsStore.save()}>Save</Button>
        <Button variant="subtle" size="2xs" onclick={startSaveAs}>Save as new</Button>
        <Button variant="subtle" size="2xs" onclick={() => sidebarViewsStore.revert()}>Revert</Button>
      {/if}
    </div>
  {/if}

  {#if ruleCount}
    <div class="flex flex-wrap gap-1 pl-2" role="list" aria-label="Filters">
      {#each view.filters as rule, i (i)}
        {#if rule.values.length}
          <span role="listitem" class="inline-flex items-center max-w-full border border-border text-caption text-muted-foreground" data-filter-chip>
            <button type="button" class="truncate min-w-0 px-1.5 py-0.5 hover:text-foreground" onclick={openFilter} title={chipText(rule)}>
              {chipText(rule)}
            </button>
            <button type="button" class="px-1 py-0.5 hover:text-destructive" onclick={() => removeRule(i)} data-filter-chip-remove aria-label="Remove filter: {chipText(rule)}">
              <XIcon class="size-3" />
            </button>
          </span>
        {/if}
      {/each}
    </div>
  {/if}
</div>
