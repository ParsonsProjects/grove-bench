<script lang="ts">
  /**
   * The line above a thread: its name and its projects (ThreadProjects), then Done, what opens beside it
   * (Changes, Branch, Terminal, Preview, and Files once it has some) and the menu with everything else about it.
   * While one of those is open its panel has them all as tabs, so the buttons here go and leave the name their room.
   * With no room for a button, it is a line of the menu instead, which always stays, as does the way back to a chat
   * under the work.
   */
  import { untrack } from 'svelte';
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { goalStore } from '../stores/goals.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { linkedStore } from '../stores/linked.svelte.js';
  import { terminalStore } from '../stores/terminal.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { previewStore } from '../stores/preview.svelte.js';
  import { threadItemsStore } from '../stores/threadItems.svelte.js';
  import { threadActionsStore, type ThreadAction } from '../stores/threadActions.svelte.js';
  import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
  import { hasAgentReply } from '../lib/message-view.js';
  import { threadLabel } from '../lib/thread-label.js';
  import type { WorkspaceTab } from '../lib/keyboard-shortcuts.js';
  import PrButton from './PrButton.svelte';
  import ThreadProjects from './ThreadProjects.svelte';
  import ThreadViewSelect from './ThreadViewSelect.svelte';
  import StatusBarMcp from './StatusBarMcp.svelte';
  import StatusBarSkills from './StatusBarSkills.svelte';
  import StatusBarPopover from './StatusBarPopover.svelte';
  import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
  import CheckIcon from '@lucide/svelte/icons/check';
  import FileDiffIcon from '@lucide/svelte/icons/file-diff';
  import SquareTerminalIcon from '@lucide/svelte/icons/square-terminal';
  import GlobeIcon from '@lucide/svelte/icons/globe';
  import FolderIcon from '@lucide/svelte/icons/folder';
  import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { menuItem, menuSeparator } from '$lib/components/ui/menu/index.js';

  let { sessionId, workOpen, covered = false, onopen, class: className = '' }: {
    sessionId: string;
    /** Its work is on show beside or over the thread, with tabs of its own. */
    workOpen: boolean;
    /** The chat is under that work, so the header offers the way back. */
    covered?: boolean;
    onopen: (tab: WorkspaceTab) => void;
    class?: string;
  } = $props();

  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  let title = $derived(session ? threadLabel(session) : '');
  let project = $derived(session ? store.repoDisplayName(session.repoPath) : '');
  let changedLinked = $derived(linkedStore.uncommitted(sessionId));
  let changed = $derived(gitStatusStore.getChanged(sessionId).length + changedLinked);
  let terminalRunning = $derived(terminalStore.isAlive(sessionId));
  let previewLoading = $derived(!!previewStore.getUser(sessionId)?.loading || !!previewStore.getAgent(sessionId)?.loading);
  let previewUnseen = $derived(previewStore.hasUnseenAgentActivity(sessionId));
  let fileCount = $derived(threadItemsStore.get(sessionId)?.files.length ?? 0);
  let agentName = $derived(agentsStore.get(session?.agentType ?? agentsStore.defaultId)?.displayName ?? null);
  let goalOffer = $derived(goalStore.offer(sessionId));
  let replied = $derived(hasAgentReply(messageStore.getMessages(sessionId)));
  let needsInput = $derived(messageStore.needsInput(sessionId));
  let isRunning = $derived(messageStore.getIsRunning(sessionId));

  let menuOpen = $state(false);
  /** The goal and the thread's actions as the menu opened: a row that came or
   *  went as the agent works would move the others under the pointer. */
  let listed = $state.raw<{ actions: ThreadAction[]; goalOffer: typeof goalOffer; replied: boolean } | null>(null);

  function toggleMenu() {
    if (!menuOpen) listed = { actions: threadActionsStore.for(sessionId), goalOffer, replied };
    menuOpen = !menuOpen;
  }

  // ── The agent's tools ──
  let mcpCount = $state(0);
  let mcpConnected = $state(0);
  let mcpHealth = $state<'ok' | 'partial' | 'down'>('ok');
  let mcpDrawerOpen = $state(false);
  let skillCount = $state(0);
  let skillsOn = $state(0);
  let skillsListed = $state<'loading' | 'loaded' | 'failed'>('loading');
  let skillSuggestions = $state(0);
  const HEALTH_DOT = { ok: 'bg-green-500', partial: 'bg-amber-500', down: 'bg-red-500' } as const;
  const HEALTH_TEXT = { ok: 'text-muted-foreground', partial: 'text-amber-500', down: 'text-red-400' } as const;
  let mcpStatus = $derived(
    mcpHealth === 'ok' ? `${mcpCount} connected` : mcpHealth === 'down' ? 'none connected' : `${mcpConnected} of ${mcpCount} connected`,
  );

  // Another thread opened over this one: its menu is for this one.
  $effect(() => { if (store.activeSessionId !== sessionId) menuOpen = false; });

  let menuEl = $state<HTMLElement | null>(null);

  // ── Buttons with no room ──
  let headerEl = $state<HTMLElement | null>(null);
  let buttonsEl = $state<HTMLElement | null>(null);
  /** The buttons (data-fold) that are lines of the menu for now. */
  let folded = $state.raw<string[]>([]);
  /** As little of a cut-off name as says which thread this is (px). */
  const NAME_MIN = 32;
  /** In the corner of the way back once that is an icon, as on the others. */
  const backPulse = 'group-data-narrow/header:absolute group-data-narrow/header:top-1 group-data-narrow/header:right-1';

  /** Hides the last button, then the one before, until the rest fit. What the
   *  menu can't have shrinks after that (data-narrow): `compact` leaves the way
   *  back its icon and the projects their arrow, `bare` leaves only the way
   *  back and the menu. All in one go, so nothing is drawn in between. */
  function foldButtons() {
    const header = headerEl;
    const buttons = buttonsEl;
    // Hidden with its thread: as it was, until that shows.
    if (!header?.clientWidth || !buttons) return;
    const all = [...buttons.querySelectorAll<HTMLElement>('[data-fold]')];
    for (const el of all) el.hidden = false;
    delete header.dataset.narrow;
    const name = header.querySelector('h1')!;
    const edge = header.getBoundingClientRect().right - (parseFloat(getComputedStyle(header).paddingRight) || 0) + 0.5;
    const crowded = () => buttons.getBoundingClientRect().right > edge || (name.clientWidth < NAME_MIN && name.scrollWidth > name.clientWidth);
    const gone: string[] = [];
    /** The keyboard goes on to the menu from what is about to go. */
    const handOn = (el: Element | null) => {
      if (el?.contains(document.activeElement)) menuEl?.querySelector<HTMLElement>('[data-popover-trigger]')?.focus();
    };
    while (all.length > 0 && crowded()) {
      const el = all.pop()!;
      handOn(el);
      el.hidden = true;
      gone.unshift(el.dataset.fold!);
    }
    if (crowded()) header.dataset.narrow = 'compact';
    if (crowded()) {
      handOn(header.querySelector('[data-thread-projects]'));
      header.dataset.narrow = 'bare';
    }
    if (gone.join() !== folded.join()) folded = gone;
  }
  $effect(() => {
    if (!headerEl || !buttonsEl || typeof ResizeObserver === 'undefined') return;
    // The buttons too: a count or a warning makes them wider.
    const observer = new ResizeObserver(foldButtons);
    observer.observe(headerEl);
    observer.observe(buttonsEl);
    return () => observer.disconnect();
  });
  // A hidden button that goes for good changes no width.
  $effect(() => {
    void mcpHealth;
    untrack(foldButtons);
  });

  /** Those buttons' lines in the menu: the work's own have tabs while it's open. */
  let foldedRows = $derived(([
    { name: 'done', label: 'Done', note: '', run: () => run(() => threadActionsStore.finish(sessionId)) },
    ...(workOpen ? [] : [
      { name: 'changes', label: 'Changes', note: changed ? `${changed} file${changed === 1 ? '' : 's'}` : '', run: () => openWork('changes') },
      { name: 'pr', label: 'Branch', note: session?.noGit ? '' : prStore.branchShip(sessionId).summary ?? '', run: () => openWork('pr') },
      { name: 'terminal', label: 'Terminal', note: terminalRunning ? 'running' : '', run: () => openWork('terminal') },
      { name: 'preview', label: 'Preview', note: previewUnseen ? 'the agent used the browser' : '', run: () => openWork('preview') },
      { name: 'files', label: 'Files', note: `${fileCount}`, run: () => openWork('files') },
    ]),
  ]).filter((row) => folded.includes(row.name)));

  /** The line goes with the menu, and the keyboard to the panel's tab. */
  function openWork(tab: WorkspaceTab) {
    menuOpen = false;
    onopen(tab);
  }

  /** The row that was pressed goes with the menu, so the keyboard goes back
   *  to the menu's button first: a dialog the action opens returns it there. */
  function run(action: () => void) {
    if (menuEl?.contains(document.activeElement)) menuEl.querySelector<HTMLElement>('[data-popover-trigger]')?.focus();
    menuOpen = false;
    action();
  }

  /** One of the thread's own actions, unless it no longer applies. */
  function runAction({ label, action }: ThreadAction) {
    run(() => { if (threadActionsStore.for(sessionId).some((a) => a.label === label)) action(); });
  }

  /** Tabbed out of: it closes, as it would lie over what has the keyboard.
   *  The view's own list, which is drawn over the page, is still part of it. */
  function menuFocusOut(e: FocusEvent) {
    const to = e.relatedTarget;
    if (to instanceof Element && !menuEl?.contains(to) && !to.closest('[data-slot="select-content"]')) menuOpen = false;
  }

  /** The goal's card is over the chat, so bring that back if it's covered. */
  function runGoal(action: () => void) {
    run(() => {
      if (covered) messageStore.setActiveTab(sessionId, 'activity');
      action();
    });
  }
</script>

<!-- Always mounted: they keep the counts, and the MCP drawer's sign-ins must
     outlive the menu. -->
<StatusBarMcp {sessionId} bind:count={mcpCount} bind:health={mcpHealth} bind:connected={mcpConnected} bind:drawerOpen={mcpDrawerOpen} />
<StatusBarSkills {sessionId} bind:count={skillCount} bind:enabled={skillsOn} bind:suggestions={skillSuggestions} bind:listed={skillsListed} />

<header bind:this={headerEl} class="group/header flex items-center gap-3 h-11 pl-4 pr-2 data-[narrow=bare]:px-1 border-b border-border shrink-0 min-w-0 {className}" data-thread-header>
  <h1 dir="auto" class="text-sm font-medium text-foreground truncate min-w-0 group-data-[narrow=bare]/header:sr-only" {title}>{title}</h1>
  <div class="contents group-data-[narrow=bare]/header:hidden" data-thread-projects><ThreadProjects {sessionId} {onopen} /></div>
  <div bind:this={buttonsEl} class="ml-auto flex items-center gap-0.5 shrink-0">
    {#if covered}
      <!-- What the chat is up to, while it can't be seen. -->
      <Button variant="quiet" size="sm" class="relative px-2 gap-1.5" onclick={() => messageStore.setActiveTab(sessionId, 'activity')} title="Back to the thread (Alt+1)">
        <ArrowLeftIcon class="hidden group-data-narrow/header:block" />
        <span class="group-data-narrow/header:sr-only">Thread</span>
        {#if needsInput}<Pulse tone="attention" size="sm" class={backPulse} />{:else if isRunning}<Pulse size="sm" class={backPulse} />{/if}
      </Button>
    {/if}
    {#if mcpCount > 0 && mcpHealth !== 'ok'}
      <!-- Only when something is wrong: the agent is missing tools you gave it. -->
      <div class="contents" data-fold="mcp">
        <Button variant="quiet" size="sm" class="px-2 gap-1.5 {HEALTH_TEXT[mcpHealth]}" onclick={() => (mcpDrawerOpen = true)} title="MCP servers: {mcpStatus}. Click to sign in or reconnect" data-testid="mcp-down">
          <span class="size-1.5 shrink-0 {HEALTH_DOT[mcpHealth]}"></span>MCP {mcpConnected}/{mcpCount}
        </Button>
      </div>
    {/if}
    <div class="contents" data-fold="done">
      <Button
        variant="quiet"
        size="sm"
        class="px-2 gap-1.5"
        onclick={() => threadActionsStore.finish(sessionId)}
        title="Close this thread and go to the next one that needs you. Open it again any time."
      >
        <CheckIcon />Done
      </Button>
    </div>
    <!-- Hidden, not gone: PrButton keeps the thread's PRs read. -->
    <div class="{workOpen ? 'hidden' : 'flex'} items-center gap-0.5" data-open-work>
      <div class="contents" data-fold="changes">
        <Button
          variant="quiet"
          size="sm"
          class="px-2 gap-1.5"
          onclick={() => onopen('changes')}
          aria-label={changed ? `Changes, ${changed} file${changed === 1 ? '' : 's'}` : 'Changes'}
          title="Changes (Alt+2). By turn: Alt+3{changedLinked ? `. ${changedLinked} of the files ${changedLinked === 1 ? 'is' : 'are'} in linked projects, not committed` : ''}"
        >
          <FileDiffIcon />
          {#if changed}<Badge tone="muted" count>{changed}</Badge>{/if}
        </Button>
      </div>
      <div class="contents" data-fold="pr">
        <PrButton {sessionId} onopen={() => onopen('pr')} />
      </div>
      <div class="contents" data-fold="terminal">
        <Button
          variant="quiet"
          size="sm"
          class="relative px-2"
          onclick={() => onopen('terminal')}
          aria-label={terminalRunning ? 'Terminal, running' : 'Terminal'}
          title="Terminal (Alt+4)"
        >
          <SquareTerminalIcon />
          {#if terminalRunning}<span class="absolute top-1 right-1 size-1.5 bg-status-working" aria-hidden="true"></span>{/if}
        </Button>
      </div>
      <div class="contents" data-fold="preview">
        <Button
          variant="quiet"
          size="sm"
          class="relative px-2"
          onclick={() => onopen('preview')}
          aria-label={previewUnseen ? 'Preview, the agent used the browser' : 'Preview'}
          title="Preview (Alt+5): browse your app, and watch the agent's page when it checks its work"
        >
          <GlobeIcon />
          {#if previewUnseen}
            <span class="absolute top-1 right-1 size-1.5 bg-primary" aria-hidden="true"></span>
          {:else if previewLoading}
            <Pulse size="xs" class="absolute top-1 right-1" />
          {/if}
        </Button>
      </div>
      {#if fileCount}
        <!-- Only once the thread has some: many never do. -->
        <div class="contents" data-fold="files">
          <Button
            variant="quiet"
            size="sm"
            class="px-2"
            onclick={() => onopen('files')}
            aria-label="Files, {fileCount}"
            title="Files (Alt+7): what you attached, what the agent made, and images from its tools"
          >
            <FolderIcon />
          </Button>
        </div>
      {/if}
    </div>
    <div class="contents" bind:this={menuEl} onfocusout={menuFocusOut}>
    <StatusBarPopover bind:open={menuOpen} side="below" align="right" surface="list" panelClass="w-72 max-h-[70vh] overflow-y-auto" label="About this thread" testid="thread-menu">
      {#snippet trigger()}
        <Button
          variant="quiet"
          size="sm"
          class="relative px-2 {menuOpen ? 'bg-accent text-foreground' : ''}"
          onclick={toggleMenu}
          aria-expanded={menuOpen}
          aria-haspopup="dialog"
          aria-label="About this thread"
          title="About this thread, and what you can do with it"
          data-popover-trigger
        >
          <EllipsisIcon />
          {#if folded.includes('mcp') && mcpHealth !== 'ok'}<span class="absolute top-1 right-1 size-1.5 {HEALTH_DOT[mcpHealth]}" aria-hidden="true"></span>{/if}
        </Button>
      {/snippet}
      {#if foldedRows.length > 0}
        {#each foldedRows as row (row.name)}
          <button type="button" class={menuItem({ class: 'justify-between' })} onclick={row.run}>{row.label}{#if row.note}<span class="truncate text-muted-foreground">{row.note}</span>{/if}</button>
        {/each}
        <div class={menuSeparator}></div>
      {/if}
      <dl class="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 px-2 py-1.5 text-xs">
        <dt class="text-muted-foreground">Project</dt>
        <dd dir="auto" class="truncate" title={session?.repoPath}>{project}</dd>
        {#if session?.branch}
          <dt class="text-muted-foreground">Branch</dt>
          <dd class="break-all">{session.branch}</dd>
        {/if}
        {#if agentName}
          <dt class="text-muted-foreground">Agent</dt>
          <dd class="truncate">{agentName}</dd>
        {/if}
        <dt class="text-muted-foreground self-center">View</dt>
        <dd class="-ml-1 flex py-0.5"><ThreadViewSelect {sessionId} /></dd>
      </dl>
      {#if mcpCount > 0 || skillCount > 0 || skillsListed !== 'loaded'}
        <div class={menuSeparator}></div>
        {#if mcpCount > 0}
          <button type="button" onclick={() => run(() => (mcpDrawerOpen = true))} class={menuItem({ class: 'justify-between' })} title="Manage this thread's MCP server connections">
            <span class="flex items-center gap-2"><span class="size-1.5 shrink-0 {HEALTH_DOT[mcpHealth]}"></span>MCP servers</span>
            <span class={HEALTH_TEXT[mcpHealth]}>{mcpStatus}</span>
          </button>
        {/if}
        {#if skillCount > 0 || skillsListed !== 'loaded'}
          <!-- Turning skills off is a choice, not a fault: grey with none on. -->
          <button type="button" onclick={() => run(() => skillsPanelStore.showThread())} class={menuItem({ class: 'justify-between' })} title="Run, schedule or manage skills">
            <span class="flex items-center gap-2"><span class="size-1.5 shrink-0 {skillsOn === 0 ? 'bg-muted-foreground/40' : 'bg-green-500'}"></span>Skills</span>
            <span class="text-muted-foreground">
              {#if skillCount > 0}{skillsOn} of {skillCount} on{:else if skillsListed === 'loading'}Reading…{:else}<span class="text-amber-400">Couldn't be read</span>{/if}{#if skillSuggestions > 0}<span class="text-blue-400" title="{skillSuggestions} suggested skill{skillSuggestions === 1 ? '' : 's'} from your threads">, +{skillSuggestions} suggested</span>{/if}
            </span>
          </button>
        {/if}
      {/if}
      {#if listed?.goalOffer}
        <div class={menuSeparator}></div>
        {#if listed.goalOffer === 'show'}
          <button type="button" class={menuItem()} onclick={() => runGoal(() => void goalStore.setHidden(sessionId, false))}>Show the thread goal</button>
        {:else}
          <button type="button" class={menuItem()} onclick={() => runGoal(() => { goalStore.editRequest = sessionId; })}>Add a goal…</button>
          {#if listed.replied}
            <button type="button" class={menuItem()} onclick={() => runGoal(() => void goalStore.refresh(sessionId))} title="Written by the agent from the thread so far (one background model call)">Write a goal from the thread</button>
          {/if}
        {/if}
      {/if}
      <!-- By place: two groups can share a name, and so their actions. -->
      {#each listed?.actions ?? [] as item, i (i)}
        {#if item.separator || i === 0}<div class={menuSeparator}></div>{/if}
        <button type="button" class={menuItem({ tone: item.variant ?? 'default' })} disabled={item.disabled} title={item.title} onclick={() => runAction(item)}>{item.label}</button>
      {/each}
    </StatusBarPopover>
    </div>
  </div>
</header>
