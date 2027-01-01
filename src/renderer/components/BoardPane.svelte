<script lang="ts">
  import { onMount } from 'svelte';
  import { PanelHeader } from '$lib/components/ui/panel-header/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import ArrowLeftIcon from '@lucide/svelte/icons/arrow-left';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import AlphaBadge from './AlphaBadge.svelte';
  import BoardCard from './BoardCard.svelte';
  import BoardFollowUpCard from './BoardFollowUpCard.svelte';
  import { store } from '../stores/sessions.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { boardStore, boardViewsStore } from '../stores/board.svelte.js';
  import { threadFacts, viewContext } from '../stores/sidebarViews.svelte.js';
  import { matchesView } from '../lib/thread-views.js';
  import { lazyComponent } from '../lib/lazy-component.js';
  import ProjectTiles from './ProjectTiles.svelte';
  import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
  import ViewBar from './ViewBar.svelte';
  import { followUpsStore } from '../stores/followUps.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { sessionSpriteState } from '../lib/session-sprite-state.js';
  import { getRepoColor } from '../lib/repo-colors.js';
  import { threadSubtitle } from '../lib/thread-subtitle.js';
  import { threadLabel } from '../lib/thread-label.js';
  import { openNewFollowUp } from '../lib/new-follow-up.js';
  import { ipcErrorText } from '../lib/mcp-errors.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { heldFocus, nearestLeft, takeFocusOnShow, type HeldFocus } from '../lib/list-focus.js';
  import {
    BOARD_COLUMNS,
    BOARD_COLUMN_LABELS,
    BOARD_COLUMN_HINTS,
    boardStage,
    boardFollowUps,
    boardLanes,
    followUpMatchesView,
    matchesBoardQuery,
    prNeedsYou,
    sortBoardThreads,
    viewShowsFollowUps,
    type BoardColumn,
  } from '../lib/board.js';
  import type { FollowUp, FollowUpPriority } from '../../shared/follow-ups.js';
  import type { SessionStatus } from '../../shared/types.js';

  /**
   * The board (alpha): work for later as follow-ups, then every open thread
   * as a card, in a column by stage. The Board view in use (its own saved
   * views, picked in the header) says which open threads it shows, what
   * lanes split it into rows by (a project, a group, an agent...) and the
   * order of the thread cards; follow-ups go highest priority first. A
   * thread's card opens it; a follow-up's Start thread opens the new thread
   * with it as the first message. Either closes the board. Shown in the main
   * pane in place of a thread (App.svelte), from the sidebar's board
   * button.
   */

  /** What a column says when it has no card (with lanes off). */
  const EMPTY: Record<BoardColumn, string> = {
    'follow-ups': 'Nothing for later. Agents add follow-ups here, and + adds one yourself.',
    working: 'No agent is working.',
    'needs-you': 'Nothing is waiting for you.',
    review: 'Nothing to review.',
    done: 'No merged or closed pull requests.',
  };

  /** Column headings' marks and counts wear the status colour for the two
   *  stages that are a status; the rest stay quiet. */
  const COLUMN_TONE: Partial<Record<BoardColumn, { mark: string; text: string }>> = {
    working: { mark: 'bg-status-working motion-safe:animate-pulse', text: 'text-status-working' },
    'needs-you': { mark: 'bg-status-attention motion-safe:animate-pulse', text: 'text-status-attention' },
  };

  type ThreadItem = {
    kind: 'thread';
    id: string;
    repoPath: string;
    column: BoardColumn;
    branch: string;
    name: string;
    projectName: string;
    state: ReturnType<typeof sessionSpriteState>;
    pr: ReturnType<typeof prStore.getPr>;
    /** For the card's own line under the name (threadSubtitle), worked out
     *  in the card so a stream in one thread updates that card alone. */
    status: SessionStatus;
    /** The follow-up it was started from, if it was. */
    followUp: FollowUp | null;
    /** Unread: a turn finished, or a pull request alert came, since you last looked. */
    unread: boolean;
    /** Its open pull request has changes asked for, failing checks or conflicts. */
    prNeedsYou: boolean;
    lastActiveAt: number;
  };
  type FollowUpItem = {
    kind: 'follow-up';
    id: string;
    repoPath: string;
    column: BoardColumn;
    followUp: FollowUp;
    startedBefore: boolean;
    projectName: string;
  };
  type Item = ThreadItem | FollowUpItem;

  const loadDisplay = lazyComponent(() => import('./BoardViewDisplay.svelte'));

  const view = $derived(boardViewsStore.active);

  // Date lanes and filters move on as the day does.
  let now = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => { now = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });
  const viewCtx = $derived(viewContext(now));
  /** The open threads of the project picked in the tiles, or of all of them. */
  const openThreads = $derived(store.openConversations.filter((s) => pickedProjectStore.includes(s)));
  /** What the views know of each: the Board shows no other. */
  const facts = $derived(openThreads.map(threadFacts));
  const factsById = $derived(new Map(facts.map((f) => [f.id, f])));

  /** Every one of them with a stage, before the view's filters. */
  const allThreads = $derived(sortBoardThreads(openThreads.flatMap((session): ThreadItem[] => {
    const pr = prStore.getPr(session.id);
    const state = sessionSpriteState(session);
    const stage = boardStage(state, pr, prStore.moreSinceEnded(session.id));
    if (!stage) return [];
    return [{
      kind: 'thread',
      id: session.id,
      repoPath: session.repoPath,
      column: stage,
      branch: session.branch,
      name: threadLabel(session),
      projectName: store.repoDisplayName(session.repoPath),
      state,
      pr,
      status: session.status,
      followUp: followUpsStore.startedFrom(session.id) ?? null,
      unread: state === 'unread',
      prNeedsYou: prNeedsYou(pr),
      lastActiveAt: session.lastActiveAt ?? session.createdAt ?? 0,
    }];
  }), view.sort));

  /** The ones the view shows. */
  const threads = $derived(allThreads.filter((t) => {
    const f = factsById.get(t.id);
    return !!f && matchesView(view, f, viewCtx);
  }));

  /** Follow-ups only have a project, so a view filtering on anything else
   *  hides them all (the column says so). */
  const followUpsHidden = $derived(!viewShowsFollowUps(view));

  const openThreadIds = $derived(new Set(store.sessions.filter((s) => store.isOpenTab(s)).map((s) => s.id)));

  const allFollowUps = $derived(boardFollowUps(followUpsStore.list.filter((f) => !draftStore.isStarting(f.id)), pickedProjectStore.path ? [pickedProjectStore.path] : store.repos, (id) => openThreadIds.has(id)).map(
    ({ followUp, startedBefore }): FollowUpItem => ({
      kind: 'follow-up',
      id: `follow-up:${followUp.id}`,
      repoPath: followUp.repoPath,
      column: 'follow-ups',
      followUp,
      startedBefore,
      projectName: store.repoDisplayName(followUp.repoPath),
    }),
  ));

  const followUps = $derived(followUpsHidden ? [] : allFollowUps.filter((f) => followUpMatchesView(view, f.repoPath)));

  // With no filter, no card's line is worked out here: only the cards do that.
  const shown = $derived.by((): Item[] => {
    const all = [...followUps, ...threads];
    const query = boardStore.query.trim();
    if (!query) return all;
    return all.filter((item) => matchesBoardQuery(query, item.kind === 'thread'
      ? [item.name, item.branch, item.projectName, threadSubtitle(item)?.text, item.pr ? `#${item.pr.number}` : null, item.followUp?.title]
      : [item.followUp.title, item.followUp.details, item.projectName]));
  });

  const lanes = $derived(boardLanes(shown, view.lanes, { facts: factsById, ctx: viewCtx }));

  const counts = $derived(Object.fromEntries(BOARD_COLUMNS.map((c) => [c, shown.filter((i) => i.column === c).length])) as Record<BoardColumn, number>);

  const repoColor = (path: string) => getRepoColor(store.repos, path, settingsStore.current.repoColors);
  const showProject = $derived(view.lanes !== 'project' && store.repos.length > 1);
  /** Nothing to draw: no open thread, and no follow-up once they are read
   *  (until then the column says it is loading, or that it couldn't read them).
   *  Before the view's filters: a view that hides everything still shows the
   *  board, so it can be changed. */
  const empty = $derived(allThreads.length === 0 && allFollowUps.length === 0 && followUpsStore.ready);
  /** The view's filters hide something. */
  const filtered = $derived(threads.length < allThreads.length || followUps.length < allFollowUps.length);
  /** A follow-up belongs to a project, so there has to be one to add it to. */
  const canAddFollowUp = $derived(store.repos.length > 0);

  let boardEl = $state<HTMLDivElement>();
  onMount(() => void takeFocusOnShow(() => boardEl));

  // A card that changes column (its agent finished a turn) is drawn again
  // there, and one marked done goes: the keyboard follows the first, and
  // moves to the next card in the column from the second.
  let held: (HeldFocus & { onFollowUp: boolean }) | null = null;
  $effect.pre(() => {
    void lanes;
    const column = document.activeElement?.closest('[data-board-column]');
    const at = boardEl?.contains(column ?? null) ? heldFocus(column, '[data-board-item]') : null;
    held = at?.item ? { ...at, onFollowUp: at.el.hasAttribute('data-board-card-follow-up') } : null;
  });
  $effect(() => {
    void lanes;
    const was = held;
    held = null;
    if (!was) return;
    const cardButton = (item: Element | null | undefined) => item?.querySelector('[data-board-card]') ?? item;
    const again = () => boardEl?.querySelector(`[data-board-item="${CSS.escape(was.item?.getAttribute('data-board-item') ?? '')}"]`);
    void keepFocus(
      () => was.el,
      () => (was.onFollowUp ? again()?.querySelector('[data-board-card-follow-up]') : null),
      () => cardButton(again()),
      () => cardButton(nearestLeft(was)),
      () => boardEl?.querySelector('[data-board-card]'),
      () => boardEl?.querySelector('[data-board-back]'),
    );
  });

  /** What the Follow-ups column says with no card in it. */
  const followUpsEmpty = $derived(
    followUpsHidden ? 'Hidden by this view: follow-ups only have a project, and it filters on more than that.'
    : followUpsStore.ready ? EMPTY['follow-ups']
      : followUpsStore.loadFailed ? "Couldn't read your follow-ups."
        : 'Loading follow-ups…',
  );

  /** Why the last follow-up action didn't happen, until the next one. */
  let notice = $state<{ tone: 'warning' | 'danger'; text: string } | null>(null);

  function startFollowUp(f: FollowUp) {
    // A new thread being written is only shown, so the follow-up would be
    // lost from view: say so here instead, as the drawer does.
    if (draftStore.hasMessage) {
      notice = { tone: 'warning', text: "You're already writing a new thread. Send or discard it, then start this follow-up." };
      return;
    }
    notice = null;
    draftStore.openFollowUp(f);
  }

  async function save(change: () => Promise<void>) {
    try {
      await change();
      notice = null;
    } catch (e) {
      notice = { tone: 'danger', text: ipcErrorText(e, "That couldn't be saved.") };
    }
  }

  const markDone = (f: FollowUp) => save(() => followUpsStore.setDone(f.id, true));
  const close = (f: FollowUp) => save(() => followUpsStore.close(f.id));
  const setPriority = (f: FollowUp, priority: FollowUpPriority) => save(() => followUpsStore.setPriority(f.id, priority));
</script>

<div bind:this={boardEl} class="flex flex-col h-full min-h-0 bg-background" data-board>
  <!-- wrap: the text filter goes to a row of its own when the pane is too
       narrow for it beside the title. -->
  <PanelHeader wrap>
    <Button variant="subtle" size="xs" class="shrink-0" onclick={() => boardStore.showList()} data-board-back><ArrowLeftIcon />Back to the list</Button>
    <!-- Not PanelHeader's title, which gives way first: the count does here. -->
    <span class="shrink-0 font-medium text-foreground">Board</span>
    <AlphaBadge />
    <span class="text-caption text-muted-foreground truncate" data-board-count>
      {#if threads.length < allThreads.length}{threads.length} of {allThreads.length}{:else}{threads.length}{/if}
      open {allThreads.length === 1 ? 'thread' : 'threads'},
      {#if followUpsHidden}follow-ups hidden{:else}{followUps.length} {followUps.length === 1 ? 'follow-up' : 'follow-ups'}{/if}
    </span>
    {#snippet actions()}
      <input
        type="search"
        bind:value={boardStore.query}
        placeholder="Filter cards"
        aria-label="Filter cards"
        class="h-6 w-44 px-2 bg-transparent border border-input text-xs text-foreground placeholder:text-muted-foreground
          outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
      />
    {/snippet}
  </PanelHeader>
  <ProjectTiles class="px-3 py-1.5 border-b border-border" />
  <!-- The Board view in use, its filters and changes: part of the header. -->
  <div class="px-3 py-1.5 border-b border-border" data-board-views>
    <ViewBar
      store={boardViewsStore}
      {facts}
      ctx={viewCtx}
      {loadDisplay}
      displayTitle="Display: lanes and card order"
      displayWidth="w-80"
      hiddenValues={{ status: ['closed'] }}
      everything="This view shows every open thread. Add a filter to narrow it."
      layout="inline"
    />
  </div>

  {#if empty}
    <div class="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-center">
      {#if store.snoozedConversations.some((s) => pickedProjectStore.includes(s))}
        <p class="font-pixel text-base text-foreground/90">All snoozed</p>
        <p class="text-xs text-muted-foreground">Every open thread here is snoozed. The count at the foot of the sidebar lists them.</p>
      {:else}
        <p class="font-pixel text-base text-foreground/90">No open threads</p>
        <p class="text-xs text-muted-foreground">Start one with New thread in the sidebar (Ctrl+N), or add a follow-up for later. Their cards show up here.</p>
      {/if}
      {#if canAddFollowUp}
        <Button variant="subtle" size="xs" onclick={openNewFollowUp}>
          <PlusIcon />New follow-up
        </Button>
      {/if}
    </div>
  {:else}
    <!-- scroll-pt: a card the keyboard comes to stops below the headings. -->
  <div class="flex-1 min-h-0 overflow-auto px-3 pb-3 scroll-pt-16">
      {#if notice}
        <Notice tone={notice.tone} class="mt-3 break-words">
          {notice.text}
          {#snippet actions()}
            {#if notice?.tone === 'warning'}
              <Button variant="link" size="2xs" onclick={() => draftStore.show()}>Show it</Button>
            {/if}
          {/snippet}
        </Notice>
      {/if}
      {#if !followUpsStore.ready && followUpsStore.loadFailed}
        <Notice tone="danger" class="mt-3 break-words">
          Couldn't read your follow-ups. Another program may be holding the file.
          {#snippet actions()}
            <Button variant="link" size="2xs" onclick={() => void followUpsStore.load()}>Try again</Button>
          {/snippet}
        </Notice>
      {/if}
      {#if shown.length === 0 && boardStore.query.trim()}
        <p class="pt-3 text-xs text-muted-foreground" role="status">No cards match "{boardStore.query.trim()}".</p>
      {:else if threads.length === 0 && allThreads.length > 0}
        <p class="pt-3 text-xs text-muted-foreground" role="status">No open thread matches this view's filters.</p>
      {/if}
      <div
        class="grid grid-cols-[repeat(5,minmax(13rem,1fr))] gap-1.5 min-w-[67rem]
          {view.lanes === null ? 'grid-rows-[auto_1fr] min-h-full' : ''}"
      >
        <!-- Column headings, kept in view while the lanes scroll. -->
        {#each BOARD_COLUMNS as column (column)}
          {@const tone = COLUMN_TONE[column]}
          <div class="sticky top-0 z-10 bg-background pt-3 pb-1 px-1 flex flex-col gap-0.5" title={BOARD_COLUMN_HINTS[column]}>
            <!-- One height for every heading, the Follow-ups one with its + included. -->
            <span class="flex items-center gap-1.5 h-5">
              {#if tone}<span class="w-1.5 h-1.5 shrink-0 {tone.mark}" aria-hidden="true"></span>{/if}
              <SectionLabel as="h2">{BOARD_COLUMN_LABELS[column]}</SectionLabel>
              <span class="text-micro font-bold {tone?.text ?? 'text-muted-foreground'}">{counts[column]}</span>
              {#if column === 'follow-ups'}
                <Button
                  variant="quiet"
                  size="icon-2xs"
                  class="ml-auto"
                  onclick={openNewFollowUp}
                  disabled={!canAddFollowUp}
                  title={canAddFollowUp ? 'New follow-up: work for a later thread' : 'Add a project first: a follow-up belongs to one'}
                  aria-label="New follow-up"
                ><PlusIcon /></Button>
              {/if}
            </span>
            {#if column === 'follow-ups' && followUpsHidden}
              <span class="text-caption text-status-attention truncate" title={followUpsEmpty} data-follow-ups-hidden>Hidden by this view's filters</span>
            {:else}
              <span class="text-caption text-muted-foreground truncate">{BOARD_COLUMN_HINTS[column]}</span>
            {/if}
          </div>
        {/each}

        {#each lanes as lane (lane.key)}
          {#if lane.label !== null}
            <div class="col-span-5 flex items-center gap-1.5 pt-2 min-w-0" data-board-lane={lane.key}>
              {#each lane.repoPaths as path (path)}
                {@const color = repoColor(path)}
                {#if color}<span class="w-2 h-2 shrink-0" style="background-color: {color}" aria-hidden="true"></span>{/if}
              {/each}
              <h3 class="text-xs font-medium truncate {lane.quiet ? 'text-muted-foreground' : 'text-foreground'}">{lane.label}</h3>
              <span class="text-caption text-muted-foreground shrink-0">{lane.cards.length} {lane.cards.length === 1 ? 'card' : 'cards'}</span>
              <span class="flex-1 h-px bg-border" aria-hidden="true"></span>
            </div>
          {/if}
          {#each BOARD_COLUMNS as column (column)}
            {@const inCell = lane.cards.filter((c: Item) => c.column === column)}
            <section
              aria-label={lane.label ? `${lane.label}: ${BOARD_COLUMN_LABELS[column]}` : BOARD_COLUMN_LABELS[column]}
              class="flex flex-col gap-1 p-1 min-h-11 min-w-0 bg-sidebar border border-border"
              data-board-column={column}
            >
              {#each inCell as item (item.id)}
                {#if item.kind === 'follow-up'}
                  <BoardFollowUpCard
                    followUp={item.followUp}
                    startedBefore={item.startedBefore}
                    projectName={item.projectName}
                    projectColor={repoColor(item.repoPath)}
                    {showProject}
                    onstart={() => startFollowUp(item.followUp)}
                    ondone={() => void markDone(item.followUp)}
                    onclose={() => void close(item.followUp)}
                    onpriority={(p: FollowUpPriority) => void setPriority(item.followUp, p)}
                  />
                {:else}
                  <BoardCard
                    id={item.id}
                    name={item.name}
                    branch={item.branch}
                    projectName={item.projectName}
                    projectColor={repoColor(item.repoPath)}
                    {showProject}
                    state={item.state}
                    status={item.status}
                    pr={item.pr}
                    waiting={column === 'needs-you'}
                    unread={item.unread}
                    prNeedsYou={item.prNeedsYou}
                    followUp={item.followUp}
                    onopen={() => boardStore.openThread(item.id)}
                    onfollowup={() => { if (item.followUp) followUpsStore.reveal(item.followUp.id); }}
                  />
                {/if}
              {:else}
                {#if view.lanes === null && !boardStore.query.trim() && (column === 'follow-ups' || !filtered)}
                  <p class="px-1 py-2 text-caption text-muted-foreground">{column === 'follow-ups' ? followUpsEmpty : EMPTY[column]}</p>
                {/if}
              {/each}
            </section>
          {/each}
        {/each}
      </div>
    </div>
  {/if}
</div>
