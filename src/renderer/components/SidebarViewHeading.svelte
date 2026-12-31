<script lang="ts">
  /**
   * A heading in the sidebar's list (docs/sidebar-views-plan.md): it folds
   * the threads under it, counts them, and keeps what the old sections'
   * headings had. A project's has its colour, Remove project, Scheduled
   * skills and New thread; a group's has its menu (right-click), Ungroup and
   * New thread. Other fields' headings fold and count.
   */
  import { NO_GROUP } from '../../shared/sidebar-views.js';
  import type { HeadingField } from '../lib/thread-views.js';
  import type { TriageCounts } from '../lib/session-triage.js';
  import { getRepoColor } from '../lib/repo-colors.js';
  import { store } from '../stores/sessions.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { groupStore } from '../stores/groups.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { schedulesStore } from '../stores/schedules.svelte.js';
  import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import AttentionCounts from './AttentionCounts.svelte';
  import ContextMenu from './ContextMenu.svelte';

  let {
    field,
    value,
    label,
    count,
    counts,
    folded,
    level = 1,
    navKey,
    tabStop,
    ontoggle,
    onremoveproject,
    onnewthread,
    onclosethreads,
    onprojectmenu,
  }: {
    field: HeadingField;
    value: string;
    label: string;
    /** The threads listed under it. */
    count: number;
    /** Its threads' attention counts, as the status chips count them. */
    counts: TriageCounts;
    folded: boolean;
    level?: 1 | 2;
    /** Its place in the list for the arrow keys (Sidebar). */
    navKey: string;
    /** It is the list's Tab stop. Tab then goes on to its own buttons,
     *  which the other headings leave out. */
    tabStop: boolean;
    ontoggle: () => void;
    /** The sidebar's Remove project (asks first). */
    onremoveproject: (repo: string) => void;
    /** The sidebar's New thread in a project. */
    onnewthread: (repo: string) => void;
    /** The sidebar's Close thread: stops them and keeps them. */
    onclosethreads: (ids: string[]) => void;
    /** Right-click on a project's heading: the menu its tile has. */
    onprojectmenu: (repo: string, e: MouseEvent) => void;
  } = $props();

  let isProject = $derived(field === 'project' && store.repos.includes(value));
  let group = $derived(field === 'group' && value !== NO_GROUP ? groupStore.get(value) : null);
  let repoColor = $derived(isProject ? getRepoColor(store.repos, value, settingsStore.current.repoColors) : null);

  /** A status heading's colour, as the status chips and dots have it. */
  const STATUS_DOT: Record<string, string> = {
    'needs-you': 'bg-status-attention',
    working: 'bg-status-working',
    unread: 'bg-status-unread',
    idle: 'bg-foreground/60',
    error: 'bg-status-error',
    closed: 'border border-muted-foreground',
  };

  let menu = $state<{ x: number; y: number } | null>(null);

  function newThreadInGroup(groupId: string) {
    draftStore.open(groupStore.nextProject(groupId), { group: { groupId } });
  }

  function groupMenuItems(groupId: string) {
    const open = groupStore.members(groupId).filter((s) => store.isOpenTab(s));
    return [
      { label: 'New thread in group', icon: 'add', action: () => newThreadInGroup(groupId) },
      { label: 'Rename group', icon: 'rename', action: () => { groupStore.nameRequest = { kind: 'rename', groupId }; } },
      // Done with the piece of work: every thread leaves the working set.
      ...(open.length > 0
        ? [{ id: 'close-all', label: open.length === 1 ? 'Close 1 thread' : `Close all ${open.length} threads`, icon: 'close', action: () => onclosethreads(open.map((s) => s.id)) }]
        : []),
      { label: 'Ungroup', icon: 'ungroup', action: () => groupStore.ungroup(groupId), separator: true },
    ];
  }

  let noun = $derived(isProject ? 'project' : group ? 'group' : 'heading');
</script>

<div
  class="flex items-center justify-between group {level === 2 ? 'pl-3 pr-1 py-0.5' : 'px-1 py-1'}"
  oncontextmenu={(e) => {
    if (!group && !isProject) return;
    e.preventDefault();
    if (isProject) onprojectmenu(value, e);
    else menu = { x: e.clientX, y: e.clientY };
  }}
  role="presentation"
  data-nav-key={navKey}
  data-view-heading={field}
  data-heading-value={value}
>
  <button
    type="button"
    onclick={ontoggle}
    tabindex={tabStop ? 0 : -1}
    data-region-focus={tabStop || undefined}
    aria-expanded={!folded}
    class="flex items-center gap-1.5 min-w-0 flex-1 text-left hover:text-foreground transition-colors"
    title={folded ? `Expand ${noun}` : `Collapse ${noun}`}
  >
    <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0 text-muted-foreground transition-transform" style={folded ? 'transform: rotate(-90deg)' : ''} aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    {#if repoColor}
      <span class="w-2 h-2 shrink-0" style="background-color: {repoColor}"></span>
    {:else if field === 'status' && STATUS_DOT[value]}
      <span class="w-1.5 h-1.5 shrink-0 {STATUS_DOT[value]}"></span>
    {/if}
    <span dir="auto" class="{level === 2 ? 'text-xs' : 'text-xs font-medium'} {field === 'status' && value === 'needs-you' ? 'text-status-attention' : 'text-muted-foreground'} truncate" title={isProject ? value : label}>{label}</span>
    {#if count}
      <span class="text-xs text-muted-foreground shrink-0">{count}</span>
    {/if}
    {#if field !== 'status'}<AttentionCounts {counts} />{/if}
  </button>

  {#if isProject}
    {@const name = store.repoDisplayName(value)}
    <div class="flex items-center gap-0.5">
      <!-- A bin: removing a project deletes its threads too (it asks first).
           Before the +: it only shows on hover. -->
      <Button
        variant="quiet-destructive"
        size="icon-2xs"
        tabindex={tabStop ? 0 : -1}
        onclick={() => onremoveproject(value)}
        class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        title="Remove project"
        aria-label="Remove project {name}"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
      </Button>
      <!-- Shown when the project has scheduled skills, else on hover like the bin. -->
      <Button
        variant="quiet"
        size="icon-2xs"
        tabindex={tabStop ? 0 : -1}
        onclick={() => skillsPanelStore.showScheduled(value)}
        class={schedulesStore.forRepo(value).length ? '' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'}
        title="Scheduled skills in {name}"
        aria-label="Scheduled skills in {name}"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
      </Button>
      <Button
        variant="quiet"
        size="icon-2xs"
        tabindex={tabStop ? 0 : -1}
        onclick={() => onnewthread(value)}
        title="New thread in {name}"
        aria-label="New thread in {name}"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>
      </Button>
    </div>
  {:else if group}
    <div class="flex items-center gap-0.5">
      <!-- Ungroup keeps the threads, so it's not a bin, and not an ✕ either:
           a row's ✕ just below closes its thread. -->
      <Button
        variant="quiet"
        size="icon-2xs"
        tabindex={tabStop ? 0 : -1}
        onclick={() => groupStore.ungroup(group.id)}
        class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        title="Ungroup (the threads stay)"
        aria-label="Ungroup {group.name}"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="8" height="6" x="5" y="4" rx="1"/><rect width="8" height="6" x="11" y="14" rx="1"/></svg>
      </Button>
      <Button
        variant="quiet"
        size="icon-2xs"
        tabindex={tabStop ? 0 : -1}
        onclick={() => newThreadInGroup(group.id)}
        title="New thread in {group.name}"
        aria-label="New thread in {group.name}"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>
      </Button>
    </div>
  {/if}
</div>

<!-- Keyed, so a right-click while it is open opens it afresh. -->
{#key menu}
  {#if menu && group}
    <ContextMenu
      x={menu.x}
      y={menu.y}
      items={groupMenuItems(group.id)}
      label="Group"
      onclose={() => menu = null}
    />
  {/if}
{/key}
