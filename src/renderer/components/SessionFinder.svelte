<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import ArrowRightIcon from '@lucide/svelte/icons/arrow-right';
  import GitBranchIcon from '@lucide/svelte/icons/git-branch';
  import { store } from '../stores/sessions.svelte.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { sessionPreviewStore } from '../stores/sessionPreviews.svelte.js';
  import { goalStore } from '../stores/goals.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { followUpsStore } from '../stores/followUps.svelte.js';
  import { memoryStore } from '../stores/memory.svelte.js';
  import { bookmarkStore } from '../stores/bookmarks.svelte.js';
  import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
  import { boardStore } from '../stores/board.svelte.js';
  import { helpStore } from '../stores/help.svelte.js';
  import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
  import { SETTINGS_SECTIONS } from '../lib/settings-search.js';
  import { matchPages, type FinderPage } from '../lib/finder-pages.js';
  import { returnFocus } from '../lib/return-focus.js';
  import { sortSessions } from '../lib/session-sort.js';
  import { createFinderIndex, finderSearch, detailLine, focusOnMatch, type FinderEntry } from '../lib/finder-search.js';
  import { firstPromptSnippet } from '../lib/session-subtitle.js';
  import { sessionSpriteState } from '../lib/session-sprite-state.js';
  import type { AgentSpriteState } from '../lib/agent-sprite.js';
  import HighlightedText from './HighlightedText.svelte';
  import StatusDot from './StatusDot.svelte';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import { menuItemActive, menuPanel } from '$lib/components/ui/menu/index.js';
  import type { CrossSessionSearchHit } from '../../shared/types.js';

  let { onclose }: { onclose: (selectedId?: string) => void } = $props();

  let query = $state('');
  let selectedIndex = $state(0);
  let inputEl: HTMLInputElement;
  let listEl: HTMLDivElement;
  const uid = $props.id();
  /** What the box names as its list, and as the row the arrow keys are on. */
  const listId = `${uid}-list`;
  const rowId = (index: number) => `${uid}-row-${index}`;

  /** Message hits kept per conversation, and in total. */
  const HITS_PER_CONVERSATION = 3;
  const MAX_CONTENT_HITS = 30;
  /** A first prompt's length, matching the main-process preview (PREVIEW_MAX_LEN). */
  const PROMPT_MAX_LEN = 160;

  // The keyboard goes to the message box of the thread you open, or back to
  // where it was when you open none.
  const before = document.activeElement;
  let opened = false;
  onDestroy(() => {
    if (!opened) void tick().then(() => returnFocus(before));
  });

  function open(sessionId: string) {
    opened = true;
    store.messageBoxFocus = sessionId;
    onclose(sessionId);
  }

  onMount(() => {
    inputEl?.focus();
    const ids = store.sessions.map((s) => s.id);
    // Previews give stopped sessions (no loaded messages) a searchable first prompt.
    void sessionPreviewStore.ensure(ids);
    // Goals are searched only where the sidebar shows them.
    if (settingsStore.current.showConversationGoal) void goalStore.loadMany(ids);
  });

  /** Each thread's place when the finder opened, most recent first: the list
   *  before a query, and the winner of a tie. Kept as it was, so a turn
   *  ending (which replaces store.sessions) doesn't move rows under the
   *  highlighted one or rebuild the index. Threads added since go first. */
  const openedRank = new Map(
    sortSessions(store.sessions, { key: 'age', dir: 'desc' }).map((s, i) => [s.id, i]),
  );

  // Re-read on every message (the first prompt comes from the messages), but
  // kept as a string: the index below is only rebuilt when the searchable
  // text changes, not each time any conversation gets a message.
  let entriesKey = $derived.by(() => {
    const showGoals = settingsStore.current.showConversationGoal;
    const ordered = [...store.sessions].sort((a, b) => (openedRank.get(a.id) ?? -1) - (openedRank.get(b.id) ?? -1));
    return JSON.stringify(ordered.map((s): FinderEntry => {
      const goal = goalStore.get(s.id);
      // The same plain text (and length) as the main-process preview, so a
      // conversation reads the same whether or not its messages are loaded.
      const firstPrompt =
        firstPromptSnippet(messageStore.getMessages(s.id), PROMPT_MAX_LEN) ||
        sessionPreviewStore.get(s.id)?.firstPrompt ||
        '';
      return {
        id: s.id,
        name: s.displayName || s.branch || 'New thread',
        branch: s.displayName ? s.branch : '',
        repoName: store.repoDisplayName(s.repoPath),
        repoPath: s.repoPath,
        firstPrompt,
        goal: showGoals && !goal.hidden ? goal.text ?? '' : '',
      };
    }));
  });
  let entries = $derived(JSON.parse(entriesKey) as FinderEntry[]);

  /** Same state, so the same dot, as the conversation's sidebar row. */
  function spriteStateOf(id: string): AgentSpriteState {
    return sessionSpriteState(store.sessions.find((s) => s.id === id) ?? { id, status: 'stopped' });
  }

  let fuse = $derived(createFinderIndex(entries));

  let sessionResults = $derived.by(() => {
    if (!query.trim()) return entries;
    return finderSearch(fuse, query);
  });

  // ─── Cross-session content search (main-process, over full event histories) ───
  let contentHits = $state<CrossSessionSearchHit[]>([]);
  let contentLoading = $state(false);
  let reqToken = 0;

  // The threads to search. Kept as a string so session updates that don't
  // add or remove one (status, rename, a turn ending) don't re-run the search.
  let searchedIds = $derived(JSON.stringify(store.sessions.map((s) => s.id).sort()));

  $effect(() => {
    const q = query.trim();
    void searchedIds;
    // Newest first, so the capped hit list favours them. Read untracked: a
    // thread finishing a turn moves it up, and searching again then would
    // swap the hits under the highlighted row.
    const ids = untrack(() => sortSessions(store.sessions, { key: 'age', dir: 'desc' }).map((s) => s.id));
    if (q.length < 2 || ids.length === 0) {
      reqToken++; // a search still in flight is for a query that's gone
      contentHits = [];
      contentLoading = false;
      return;
    }
    contentLoading = true;
    const token = ++reqToken;
    const search = async () => {
      try {
        const hits = await window.groveBench.searchAllEventHistory(ids, q, HITS_PER_CONVERSATION, MAX_CONTENT_HITS);
        if (token !== reqToken) return; // superseded by a newer query
        contentHits = hits;
      } finally {
        if (token === reqToken) contentLoading = false;
      }
    };
    const timer = setTimeout(() => void search(), 150);
    return () => clearTimeout(timer);
  });

  /** Every page there is to go to. A project's opens with the project picked
   *  in the sidebar's tiles, as picking it there first would. */
  function allPages(): FinderPage[] {
    const many = store.repos.length > 1;
    const inProject = (repo: string, label: string, openPage: () => void): FinderPage => ({
      label,
      project: many ? store.repoDisplayName(repo) : undefined,
      open: () => { if (many) pickedProjectStore.pick(repo); openPage(); },
    });
    return [
      ...store.repos.flatMap((repo) => [
        inProject(repo, 'Follow-ups', () => followUpsStore.toggleDrawer(true)),
        inProject(repo, 'Memory', () => { memoryStore.panelOpen = true; }),
        inProject(repo, 'Skills', () => skillsPanelStore.showScheduled(repo)),
      ]),
      ...(settingsStore.current.boardView ? [{ label: 'Board', open: () => boardStore.show() }] : []),
      { label: 'Bookmarks', open: () => { if (!bookmarkStore.drawerOpen) bookmarkStore.toggleDrawer(); } },
      { label: 'Help', open: () => helpStore.show() },
      ...SETTINGS_SECTIONS.map((s) => ({ label: `Settings: ${s.label}`, open: () => settingsStore.openAt(s.id) })),
    ];
  }
  let pageResults = $derived(matchPages(allPages(), query));

  function selectPage(page: FinderPage) {
    opened = true; // the page takes the keyboard
    // From where it was before the finder, so closing the page gives it back
    // there: this box is gone by then.
    if (before instanceof HTMLElement && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
    onclose();
    page.open();
  }

  /** Flat selection list: pages, then threads, then message hits. */
  let totalResults = $derived(pageResults.length + sessionResults.length + contentHits.length);

  // Back to the top when the query changes. Not on every result update: live
  // status changes and late message hits shouldn't move the selection.
  $effect(() => {
    const _q = query;
    selectedIndex = 0;
    if (listEl) listEl.scrollTop = 0;
  });

  /** How many rows Page Up and Page Down go: about what the list shows. */
  const PAGE_ROWS = 8;

  /** The keys move the highlighted row, and the list scrolls to keep it in
   *  view (the pointer's row already is). */
  async function moveTo(index: number) {
    selectedIndex = Math.max(0, Math.min(index, totalResults - 1));
    await tick();
    // The first row's heading too.
    if (selectedIndex === 0) listEl.scrollTop = 0;
    else document.getElementById(rowId(selectedIndex))?.scrollIntoView?.({ block: 'nearest' });
  }

  /** The row under a pointer that moved. Not one the keys scrolled under a
   *  resting pointer, which the browser also reports as entered. */
  function pointAt(e: MouseEvent, index: number) {
    if (e.movementX || e.movementY) selectedIndex = index;
  }

  /** The mouse picks as the button goes down; a click with no button (a
   *  screen reader's) picks too, once. */
  function rowActions(select: () => void) {
    return {
      onmousedown: (e: MouseEvent) => { e.preventDefault(); select(); },
      onclick: () => { if (!opened) select(); },
    };
  }

  const rowClass = (index: number) => (index === selectedIndex ? `${menuItemActive} text-accent-foreground` : 'text-popover-foreground/80 hover:bg-accent/50');

  function sessionLabelFor(sessionId: string): { repoName: string; label: string } {
    const s = store.sessions.find((x) => x.id === sessionId);
    if (!s) return { repoName: '?', label: sessionId };
    return { repoName: store.repoDisplayName(s.repoPath), label: s.displayName || s.branch || 'New thread' };
  }

  function selectSession(entry: FinderEntry) {
    store.activeSessionId = entry.id;
    store.clearNeedsAttention(entry.id);
    open(entry.id);
  }

  function selectHit(hit: CrossSessionSearchHit) {
    store.activeSessionId = hit.sessionId;
    store.clearNeedsAttention(hit.sessionId);
    // Reuse the cross-session jump path (same one bookmarks use): the active
    // pane pages in to the hit's event index and scrolls to the message. For a
    // stopped session this waits for auto-resume + history replay.
    messageStore.requestJump(hit.sessionId, { eventIndex: hit.eventIndex, uuid: null, bookmarkId: '' });
    open(hit.sessionId);
  }

  function selectAt(index: number) {
    if (index < 0) return;
    const thread = index - pageResults.length;
    if (thread < 0) {
      selectPage(pageResults[index]);
    } else if (thread < sessionResults.length) {
      selectSession(sessionResults[thread]);
    } else {
      const hit = contentHits[thread - sessionResults.length];
      if (hit) selectHit(hit);
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      void moveTo(selectedIndex + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      void moveTo(selectedIndex - 1);
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      void moveTo(selectedIndex + PAGE_ROWS);
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      void moveTo(selectedIndex - PAGE_ROWS);
    } else if ((e.key === 'Home' || e.key === 'End') && !e.shiftKey && !e.ctrlKey) {
      // With Shift or Ctrl they still move in the text.
      e.preventDefault();
      void moveTo(e.key === 'Home' ? 0 : totalResults - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (totalResults > 0) selectAt(selectedIndex);
    } else if (e.key === 'Tab') {
      // The arrows pick a result from the box; Tab would leave the finder
      // for the app behind it.
      e.preventDefault();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onclose();
    }
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) onclose();
  }

  const KIND_COLORS: Record<string, string> = {
    user: 'text-primary',
    assistant: 'text-foreground',
    thinking: 'text-purple-400',
    tool: 'text-yellow-400',
    permission: 'text-amber-500',
    result: 'text-muted-foreground',
    system: 'text-muted-foreground',
  };
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="fixed inset-0 z-50 bg-black/50 flex justify-center pt-[15vh]"
  onmousedown={handleBackdropClick}
  onkeydown={handleKeydown}
>
  <div class={menuPanel({ class: 'w-full max-w-lg h-fit py-0 flex flex-col' })} role="dialog" aria-modal="true" aria-label="Find a thread">
    <div class="px-3 py-2 border-b border-border">
      <input
        bind:this={inputEl}
        bind:value={query}
        type="text"
        role="combobox"
        aria-label="Search threads, messages and pages"
        aria-autocomplete="list"
        aria-expanded={totalResults > 0}
        aria-controls={listId}
        aria-activedescendant={totalResults > 0 ? rowId(selectedIndex) : undefined}
        placeholder="Search threads, messages and pages..."
        class="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
    </div>

    {#if totalResults === 0 && !contentLoading}
      <div class="px-3 py-4 text-xs text-muted-foreground text-center" role="status">No matches found</div>
    {/if}
    <div bind:this={listEl} id={listId} class="max-h-96 overflow-y-auto overflow-x-hidden scroll-py-1" role="listbox" aria-label="Results">
      {#if pageResults.length > 0}
        <div role="group" aria-label="Go to">
          <SectionLabel class="px-3 pt-2 pb-1">Go to</SectionLabel>
          <!-- By place: two projects' folders can share a name. -->
          {#each pageResults as page, i (i)}
            <button
              id={rowId(i)}
              role="option"
              aria-selected={i === selectedIndex}
              tabindex="-1"
              class="w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 transition-colors {rowClass(i)}"
              {...rowActions(() => selectPage(page))}
              onmousemove={(e) => pointAt(e, i)}
              data-finder-page
            >
              <ArrowRightIcon class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="font-medium">{page.label}</span>
              {#if page.project}<span class="truncate text-muted-foreground">{page.project}</span>{/if}
            </button>
          {/each}
        </div>
      {/if}
      {#if sessionResults.length > 0}
        <div role="group" aria-label="Threads">
          <SectionLabel class="px-3 pt-2 pb-1">Threads</SectionLabel>
          {#each sessionResults as entry, n (entry.id)}
            {@const i = pageResults.length + n}
            {@const isActive = store.activeSessionId === entry.id}
            {@const detail = detailLine(entry, query)}
            <button
              id={rowId(i)}
              role="option"
              aria-selected={i === selectedIndex}
              tabindex="-1"
              class="w-full text-left px-3 py-2 text-xs flex flex-col gap-0.5 transition-colors {rowClass(i)}"
              {...rowActions(() => selectSession(entry))}
              onmousemove={(e) => pointAt(e, i)}
            >
              <div class="flex items-center gap-2">
                <StatusDot state={spriteStateOf(entry.id)} />
                <span class="text-muted-foreground shrink-0"><HighlightedText text={entry.repoName} {query} words /></span>
                <span class="text-muted-foreground/40 shrink-0">/</span>
                <span class="font-medium truncate min-w-0"><HighlightedText text={entry.name} {query} words /></span>
                {#if entry.branch}
                  <span class="flex items-center gap-1 min-w-0 shrink-[2] text-muted-foreground" title={entry.branch}>
                    <GitBranchIcon class="size-3 shrink-0" aria-hidden="true" />
                    <span class="truncate"><HighlightedText text={entry.branch} {query} words /></span>
                  </span>
                {/if}
                {#if isActive}
                  <span class="ml-auto shrink-0 text-muted-foreground text-micro">active</span>
                {/if}
              </div>
              {#if detail}
                <span class="text-muted-foreground truncate pl-3.5">
                  {#if detail.label}<span class="mr-1.5 text-micro uppercase font-semibold">{detail.label}</span>{/if}<HighlightedText text={focusOnMatch(detail.text, query)} {query} words />
                </span>
              {/if}
            </button>
          {/each}
        </div>
      {/if}

      {#if query.trim().length >= 2 && (contentHits.length > 0 || contentLoading)}
        <div role="group" aria-label="In messages">
          <SectionLabel class="px-3 pt-2 pb-1 border-t border-border/50 flex items-center gap-2">
            In messages
            {#if contentLoading}
              <span class="normal-case tracking-normal font-normal">searching…</span>
            {/if}
          </SectionLabel>
          {#each contentHits as hit, j (hit.sessionId + ':' + hit.eventIndex)}
            {@const i = pageResults.length + sessionResults.length + j}
            {@const src = sessionLabelFor(hit.sessionId)}
            <button
              id={rowId(i)}
              role="option"
              aria-selected={i === selectedIndex}
              tabindex="-1"
              class="w-full text-left px-3 py-2 text-xs flex flex-col gap-0.5 transition-colors {rowClass(i)}"
              {...rowActions(() => selectHit(hit))}
              onmousemove={(e) => pointAt(e, i)}
            >
              <div class="flex items-center gap-2 min-w-0">
                <span class="text-micro uppercase font-semibold shrink-0 {KIND_COLORS[hit.kind] ?? 'text-muted-foreground'}">{hit.kind}</span>
                <span class="text-muted-foreground shrink-0">{src.repoName}</span>
                <span class="text-muted-foreground/40 shrink-0">/</span>
                <span class="font-medium truncate min-w-0">{src.label}</span>
              </div>
              <span class="text-muted-foreground truncate min-w-0 max-w-full pl-3.5"><HighlightedText text={hit.snippet} {query} words={!!hit.wordsApart} /></span>
            </button>
          {/each}
        </div>
      {/if}
    </div>

    <div class="px-3 py-1.5 border-t border-border text-micro text-muted-foreground flex gap-3">
      <span class="flex items-center gap-1"><Kbd variant="key">↑</Kbd><Kbd variant="key">↓</Kbd> navigate</span>
      <span class="flex items-center gap-1"><Kbd variant="key">↵</Kbd> open</span>
      <span class="flex items-center gap-1"><Kbd variant="key">esc</Kbd> close</span>
    </div>
  </div>
</div>
