<script lang="ts">
  /**
   * The thread's project, by its name in the header. For a thread that works
   * in more than one, or could, it is a button: it lists them, says what is
   * left to do in each, opens each one's changes and pull request, and is
   * where one is added or removed (docs/linked-projects-plan.md).
   *
   * Every thread's header stays mounted, so this also keeps the linked
   * projects read.
   */
  import { store } from '../stores/sessions.svelte.js';
  import { linkedStore } from '../stores/linked.svelte.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { prStateWord, projectFacts } from '../lib/linked-summary.js';
  import { checkoutId } from '../../shared/checkout-id.js';
  import type { LinkedProjectStatus } from '../../shared/types.js';
  import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
  import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { menuItem, menuSeparator } from '$lib/components/ui/menu/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import DropdownMenu from './DropdownMenu.svelte';
  import RemoveProjectDialog from './RemoveProjectDialog.svelte';
  import StatusBarPopover from './StatusBarPopover.svelte';

  let { sessionId, onopen = (tab) => messageStore.setActiveTab(sessionId, tab) }: {
    sessionId: string;
    /** Opens the thread's work, and moves the keyboard to it if it's lost. */
    onopen?: (tab: 'changes' | 'pr') => void;
  } = $props();

  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  let project = $derived(session ? store.nameInThread(sessionId, session.repoPath) : '');
  let linked = $derived(session?.linkedRepos ?? []);
  let statuses = $derived(linkedStore.get(sessionId));
  let canAdd = $derived(linkedStore.canLink(sessionId));
  let whyNotAdd = $derived(linkedStore.linkableFor(sessionId).length > 0 ? linkedStore.whyNotLink(sessionId) : null);
  let isRunning = $derived(messageStore.getIsRunning(sessionId));

  $effect(() => {
    if (linked.length === 0) return;
    return linkedStore.watch(sessionId);
  });
  // The agent may have committed or pushed there.
  let wasRunning = false;
  $effect(() => {
    if (wasRunning && !isRunning && linked.length > 0) void linkedStore.refresh(sessionId);
    wasRunning = isRunning;
  });

  let open = $state(false);
  $effect(() => { if (store.activeSessionId !== sessionId) open = false; });

  let removing = $state<string | null>(null);
  let removingStatus = $derived(statuses.find((l) => l.repoPath === removing));

  interface Row {
    repo: string;
    /** Null for the thread's own project. */
    linked: { status: LinkedProjectStatus | undefined } | null;
    branch: string;
    facts: string;
    missing: boolean;
  }
  let rows = $derived.by((): Row[] => {
    if (!open || !session) return [];
    const row = (repo: string, status?: LinkedProjectStatus, isLinked = false): Row => {
      const id = checkoutId(sessionId, isLinked ? repo : null);
      const pr = prStore.getPr(id);
      const sync = isLinked ? status?.sync : prStore.getSync(id);
      const known = !isLinked || !!status;
      return {
        repo,
        linked: isLinked ? { status } : null,
        branch: prStore.branchOf(id),
        missing: status?.missing === true,
        facts: known ? [...projectFacts(prStore.uncommittedIn(id), sync), pr ? `PR #${pr.number} ${prStateWord(pr)}` : 'no PR yet'].join(' · ') : 'Reading…',
      };
    };
    return [row(session.repoPath), ...linked.map((repo) => row(repo, statuses.find((l) => l.repoPath === repo), true))];
  });

  function go(row: Row, tab: 'changes' | 'pr') {
    open = false;
    linkedStore.show(sessionId, row.linked ? row.repo : null);
    onopen(tab);
  }

  let rootEl = $state<HTMLElement | null>(null);

  /** Close the list for a dialog. The keyboard goes back to its button first:
   *  that is where the dialog returns it, as the row that was pressed goes. */
  function leaveFor(dialog: () => void) {
    if (rootEl?.contains(document.activeElement)) rootEl.querySelector<HTMLElement>('[data-popover-trigger]')?.focus();
    open = false;
    dialog();
  }

  /** Tabbed out of: it closes, as it would lie over what has the keyboard. */
  function onfocusout(e: FocusEvent) {
    if (e.relatedTarget instanceof Node && !rootEl?.contains(e.relatedTarget)) open = false;
  }

  function rowMenu(row: Row) {
    return [
      { label: 'Open folder', disabled: row.missing, onclick: () => void window.groveBench.openSessionFolder(sessionId, row.linked ? row.repo : undefined) },
      ...(row.linked?.status ? [{ label: 'Remove from this thread…', tone: 'destructive' as const, separator: true, onclick: () => leaveFor(() => { removing = row.repo; }) }] : []),
    ];
  }
</script>

{#if linked.length === 0 && !canAdd}
  <span dir="auto" class="text-xs text-muted-foreground truncate shrink-[3] min-w-0" title={whyNotAdd ? `${session?.repoPath ?? ''}. ${whyNotAdd}` : session?.repoPath}>{project}</span>
{:else}
  <div class="contents" bind:this={rootEl} {onfocusout}>
  <StatusBarPopover bind:open side="below" align="left" surface="list" panelClass="w-md max-h-[70vh] overflow-y-auto" class="-ml-1.5 min-w-20 shrink-[2] group-data-narrow/header:min-w-7" label="Projects in this thread" testid="thread-projects">
    {#snippet trigger()}
      <Button
        variant="quiet"
        size="xs"
        class="max-w-full min-w-0 px-1.5 gap-1 {open ? 'bg-accent text-foreground' : ''}"
        onclick={() => (open = !open)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={linked.length > 0 ? `This thread works in ${[project, ...linked.map((r) => store.nameInThread(sessionId, r))].join(' and ')}` : `${session?.repoPath ?? ''}. Click to have this thread work in another project too`}
        data-popover-trigger
        data-testid="thread-project-button"
      >
        <span dir="auto" class="truncate">{project}</span>{#if linked.length > 0}<span class="shrink-0 group-data-narrow/header:sr-only">+</span><span dir="auto" class="truncate">{store.nameInThread(sessionId, linked[0])}</span>{/if}{#if linked.length > 1}<span class="shrink-0 group-data-narrow/header:sr-only">+{linked.length - 1}</span>{/if}<ChevronDownIcon class="shrink-0" />
      </Button>
    {/snippet}
    <div class="px-2 pt-1.5 pb-1"><SectionLabel as="h2">Projects in this thread</SectionLabel></div>
    <ul>
      {#each rows as row (row.repo)}
        {@const name = store.nameInThread(sessionId, row.repo)}
        <li class="flex items-center gap-2 px-2 py-1.5 text-xs" data-testid="thread-project">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <div class="flex min-w-0 items-center gap-2">
              <span dir="auto" class="truncate font-medium text-foreground" title={row.repo}>{name}</span>
              {#if !row.linked}<Badge tone="muted" class="shrink-0" title="The project this thread was started in">started here</Badge>{/if}
            </div>
            {#if row.missing}
              <p class="text-status-attention">This thread's worktree of {name} is gone. The next start-up tidy drops it.</p>
            {:else}
              <!-- The usual case is the thread's own branch name. -->
              {#if row.linked && row.branch && row.branch !== session?.branch}<p class="truncate text-muted-foreground" data-testid="linked-branch">{row.branch}</p>{/if}
              <p class="text-muted-foreground">{row.facts}</p>
            {/if}
          </div>
          <div class="flex shrink-0 items-center gap-1">
            {#if !row.missing}
              <Button size="2xs" variant="subtle" onclick={() => go(row, 'changes')} aria-label="{name}: Changes" title="What this thread changed in {name}">Changes</Button>
              <Button size="2xs" variant="subtle" onclick={() => go(row, 'pr')} aria-label="{name}: Branch" title="Push the branch in {name}, and follow its pull request">Branch</Button>
            {/if}
            <DropdownMenu label="More for {name}" align="right" items={rowMenu(row)}><EllipsisIcon /></DropdownMenu>
          </div>
        </li>
      {/each}
    </ul>
    {#if canAdd || whyNotAdd}
      <div class={menuSeparator}></div>
      <button type="button" class={menuItem()} disabled={!canAdd} onclick={() => leaveFor(() => linkedStore.openLinkDialog(sessionId))} title={whyNotAdd ?? "The agent works in it too, on this branch name, in a folder of the thread's own"}>
        <PlusIcon class="size-3.5" />Add a project…
      </button>
    {/if}
  </StatusBarPopover>
  </div>
{/if}

{#if removing && removingStatus}
  <RemoveProjectDialog {sessionId} status={removingStatus} onclose={() => (removing = null)} />
{/if}
