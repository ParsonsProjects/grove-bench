<script module lang="ts">
  import { lazyComponent } from '../lib/lazy-component.js';

  const loadSubagentPanel = lazyComponent(() => import('./SubagentPanel.svelte'));
  const loadFollowUpsDrawer = lazyComponent(() => import('./FollowUpsDrawer.svelte'));
</script>

<script lang="ts">
  /**
   * The dock beside a thread (stores/dock.svelte): the thread's work
   * (Changes, PR, Terminal, Preview: WorkspacePane gives it as `work`), the Focus
   * panel, a subagent's thread, Bookmarks or Follow-ups. The thread and its
   * message box stay beside it and usable while you read. With no room for
   * both, `cover` puts the work over the thread. The Focus panel and a subagent's thread dock in the
   * thread they came from and stay there while another thread is open.
   * Bookmarks and Follow-ups, from every thread, dock wherever you are:
   * `shared` says this is the place. Without a `sessionId` (beside the draft
   * or the landing) only those two can dock here.
   */
  import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';
  import { subagentPanelStore } from '../stores/subagentPanel.svelte.js';
  import { bookmarkStore } from '../stores/bookmarks.svelte.js';
  import { followUpsStore } from '../stores/followUps.svelte.js';
  import { dockStore, lastOpened, DOCK_MIN_WIDTH, DOCK_THREAD_MIN_WIDTH, type DockPanel } from '../stores/dock.svelte.js';
  import type { Snippet } from 'svelte';
  import MarkdownPreviewPanel from './MarkdownPreviewPanel.svelte';
  import BookmarksDrawer from './BookmarksDrawer.svelte';
  import { resizeByKey } from '../lib/resize-keys.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Button } from '$lib/components/ui/button/index.js';

  let {
    sessionId = null,
    shared = false,
    work,
    workOpen = false,
    workOpening = 0,
    cover = false,
    room = 0,
    class: className = '',
    showing = $bindable(null),
  }: {
    sessionId?: string | null;
    shared?: boolean;
    /** The thread's work. Mounted while given, so a terminal lives on closed. */
    work?: Snippet;
    workOpen?: boolean;
    /** The opening it last had (nextOpening), like the other panels'. */
    workOpening?: number;
    /** The work goes over the thread: no width of its own, nothing to drag. */
    cover?: boolean;
    /** The pane's width (px), once measured. */
    room?: number;
    class?: string;
    /** Out: the panel showing here. */
    showing?: DockPanel | null;
  } = $props();

  let focusHere = $derived(markdownPreviewStore.open && sessionId !== null && markdownPreviewStore.threadId === sessionId);
  let subagentHere = $derived(subagentPanelStore.open && sessionId !== null && subagentPanelStore.sessionId === sessionId);
  let bookmarksHere = $derived(shared && bookmarkStore.drawerOpen);
  let followUpsHere = $derived(shared && followUpsStore.drawerOpen);
  let top = $derived(lastOpened([
    ...(work && workOpen ? [{ panel: 'work' as const, opening: workOpening }] : []),
    ...(focusHere ? [{ panel: 'focus' as const, opening: markdownPreviewStore.opening }] : []),
    ...(subagentHere ? [{ panel: 'subagent' as const, opening: subagentPanelStore.opening }] : []),
    ...(bookmarksHere ? [{ panel: 'bookmarks' as const, opening: bookmarkStore.opening }] : []),
    ...(followUpsHere ? [{ panel: 'followups' as const, opening: followUpsStore.opening }] : []),
  ]));

  let covering = $derived(cover && top === 'work');

  $effect(() => {
    showing = top;
  });

  /** Until dragged: up to 720px for reading (Bookmarks and Follow-ups 24rem), never more
   *  than half the room, which leaves about 490px of thread in a 1280px
   *  window with the sidebar open. */
  const DEFAULT_WIDTH: Record<DockPanel, number> = { work: 960, focus: 720, subagent: 720, bookmarks: 384, followups: 384 };
  let width = $derived.by(() => {
    if (!top || covering) return undefined;
    const dragged = dockStore.widths[top];
    // Never wider than there is: in a small window with the sidebar open,
    // its close button would be past the window's edge.
    // Pixels once the pane is measured: in WorkspacePane's grid a percentage
    // would be of the dock's own column.
    if (room) {
      const wanted = Math.min(dragged ?? Math.min(DEFAULT_WIDTH[top], room / 2), room - DOCK_THREAD_MIN_WIDTH);
      return `${Math.round(Math.min(Math.max(DOCK_MIN_WIDTH, wanted), room))}px`;
    }
    return `max(${DOCK_MIN_WIDTH}px, min(${dragged ? `${dragged}px` : `${DEFAULT_WIDTH[top]}px, 50%`}, 100% - ${DOCK_THREAD_MIN_WIDTH}px))`;
  });

  let dockEl = $state<HTMLDivElement | null>(null);
  let resizing = $state(false);

  // The drag ends on the button coming up, however it ends: a release this
  // page never hears (over the Preview tab's page, which is a native view,
  // or outside the window) shows on the next move as no button held.
  function startResize(e: PointerEvent) {
    const panel = top;
    const room = dockEl?.parentElement?.getBoundingClientRect().width;
    if (!panel || !dockEl || !room) return;
    e.preventDefault();
    const grip = e.currentTarget as HTMLElement;
    try {
      grip.setPointerCapture(e.pointerId);
    } catch {
      // No capture (jsdom, or the pointer is already gone): the checks below still end it.
    }
    const startX = e.clientX;
    const startWidth = dockEl.getBoundingClientRect().width;
    const max = Math.max(DOCK_MIN_WIDTH, room - DOCK_THREAD_MIN_WIDTH);
    resizing = true;
    const onMove = (ev: PointerEvent) => {
      if (ev.buttons === 0) {
        end();
        return;
      }
      dockStore.setWidth(panel, Math.round(Math.min(max, Math.max(DOCK_MIN_WIDTH, startWidth - (ev.clientX - startX)))));
    };
    const end = () => {
      resizing = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
  }

  /** The arrow keys on the edge, as dragging it does. */
  function resizeKeydown(e: KeyboardEvent) {
    const room = dockEl?.parentElement?.getBoundingClientRect().width;
    if (!top || !dockEl || !room) return;
    const next = resizeByKey(e.key, dockEl.getBoundingClientRect().width, {
      min: DOCK_MIN_WIDTH, max: Math.max(DOCK_MIN_WIDTH, room - DOCK_THREAD_MIN_WIDTH), edge: 'left',
    });
    if (next === null) return;
    e.preventDefault();
    dockStore.setWidth(top, next);
  }

  /** Panels open here but under the one showing stay mounted, hidden, so
   *  they come back scrolled where they were. */
  function paneClass(panel: DockPanel): string {
    return `${top === panel ? 'flex' : 'hidden'} flex-1 min-h-0 flex-col`;
  }
</script>

{#if top || work}
  <div
    bind:this={dockEl}
    class="relative {room ? 'shrink-0' : 'shrink'} {top ? 'flex' : 'hidden'} flex-col min-h-0 min-w-0 bg-card {covering ? '' : 'border-l border-border'} {className}"
    style:width
    data-dock={top}
    role="region"
    aria-label="Beside the thread"
    data-region
  >
    {#if work}
      <div class={paneClass('work')}>{@render work()}</div>
    {/if}
    {#if focusHere}
      <div class={paneClass('focus')}><MarkdownPreviewPanel /></div>
    {/if}
    {#if subagentHere}
      <div class={paneClass('subagent')}>
        {#await loadSubagentPanel() then SubagentPanel}
          <SubagentPanel />
        {/await}
      </div>
    {/if}
    {#if bookmarksHere}
      <div class={paneClass('bookmarks')}><BookmarksDrawer /></div>
    {/if}
    {#if followUpsHere}
      <div class={paneClass('followups')}>
        {#await loadFollowUpsDrawer() then FollowUpsDrawer}
          <FollowUpsDrawer />
        {:catch}
          <!-- Chromium keeps a failed import, so only a restart tries again. -->
          <Notice tone="danger" layout="stacked" class="m-3">
            Couldn't load the Follow-ups list. Restart Grove Bench to try again.
            {#snippet actions()}
              <Button variant="quiet" size="2xs" onclick={() => followUpsStore.toggleDrawer(false)}>Close</Button>
            {/snippet}
          </Notice>
        {/await}
      </div>
    {/if}
    {#if !covering}
    <!-- The left edge: drag it to resize, or use the arrow keys on it. Last,
         so the panel's own controls come first. A
         focusable separator is a widget (ARIA), which Svelte doesn't know. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      onpointerdown={startResize}
      onkeydown={resizeKeydown}
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      aria-label="Panel width"
      aria-valuenow={parseInt(width ?? '', 10) || undefined}
      aria-valuemin={DOCK_MIN_WIDTH}
      class="absolute top-0 left-0 w-1.5 h-full cursor-col-resize z-10 -ml-0.5
        {resizing ? 'bg-primary/40' : 'hover:bg-primary/25'} outline-none focus-visible:bg-ring transition-colors"
      title="Drag to resize, or use the arrow keys"
    ></div>
    {/if}
  </div>
{/if}
