<script lang="ts">
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import { messageStore } from '../stores/messages.svelte.js';
  import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { linkedStore } from '../stores/linked.svelte.js';
  import { checkpointStore } from '../stores/checkpoints.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import OutputPanel from './OutputPanel.svelte';
  import { queueSummary, steerClock } from '$lib/queue-summary.svelte.js';
  import StatusBar from './StatusBar.svelte';
  import ConversationGoal from './ConversationGoal.svelte';
  import PromptEditor from './PromptEditor.svelte';
  import { lazyComponent } from '../lib/lazy-component.js';
  import { focusMarked, letGoOfHidden } from '../lib/regions.js';
  import { focusMessageBox } from '../lib/return-focus.js';
  import { sayError } from '../lib/os-notify.js';
  import { isWaiting, waitingText } from '../lib/waiting-request.js';
  import GitNotice from './GitNotice.svelte';
  import LazyTab from './LazyTab.svelte';
  import SideDock from './SideDock.svelte';
  import WhatNext from './WhatNext.svelte';
  import ThreadHeader from './ThreadHeader.svelte';
  import { dockStore, DOCK_MIN_WIDTH, DOCK_THREAD_MIN_WIDTH, WORK_BESIDE_MIN_WIDTH, type DockPanel } from '../stores/dock.svelte.js';
  import GroveEmptyState from './GroveEmptyState.svelte';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { conversationAgent } from '$lib/session-sprite-state.js';
  import type { GroveTab } from '$lib/agent-sprite.js';
  import type { AgentEvent } from '../../shared/types.js';
  import { terminalStore } from '../stores/terminal.svelte.js';
  import { previewStore } from '../stores/preview.svelte.js';
  import { threadItemsStore } from '../stores/threadItems.svelte.js';
  import { modalOpen, parseTabShortcut, type WorkspaceTab } from '$lib/keyboard-shortcuts.js';
  import { timeSteps, afterNextPaint } from '$lib/perf-timing.js';
  import { tabTrigger } from '$lib/components/ui/tabs/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import Maximize2Icon from '@lucide/svelte/icons/maximize-2';
  import Minimize2Icon from '@lucide/svelte/icons/minimize-2';
  import XIcon from '@lucide/svelte/icons/x';
  import { errorMessage } from '../../shared/error-message.js';
  import { threadOf } from '../../shared/checkout-id.js';

  let { sessionId }: { sessionId: string } = $props();

  let activeTab = $derived(messageStore.getActiveTab(sessionId));
  /** Summary and Focus read in one centred column (OutputPanel); the goal
   *  and the message box line up with it. Detailed uses the width. */
  let readingColumn = $derived(messageStore.getViewMode(sessionId) !== 'detailed');

  /** The checkout of this thread whose Create PR dialog is open. */
  let publishingFor = $derived(prStore.publishingFor && threadOf(prStore.publishingFor) === sessionId ? prStore.publishingFor : null);
  let creatingPrFor = $derived(prStore.creatingPrFor && threadOf(prStore.creatingPrFor) === sessionId ? prStore.creatingPrFor : null);

  // ── Beside the chat, or over it ──
  let paneEl = $state<HTMLDivElement | null>(null);
  let paneWidth = $state(0);
  $effect(() => {
    const el = paneEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { paneWidth = el.clientWidth; });
    observer.observe(el);
    return () => observer.disconnect();
  });
  /** Room for the chat and its work side by side. A hidden pane has no
   *  width: it keeps what it had. */
  let roomy = $state(false);
  $effect(() => { if (paneWidth > 0) roomy = paneWidth >= WORK_BESIDE_MIN_WIDTH; });
  let beside = $derived(roomy && !dockStore.workFull);
  /** What the dock shows: the work, or another panel opened after it. */
  let dockShowing = $state<DockPanel | null>(null);
  let covered = $derived(!beside && dockShowing === 'work');
  /** Another panel, in a pane too narrow for a message box beside it: it
   *  stands beside the chat alone, and the header and the message box keep
   *  the pane's whole width. */
  let squeezed = $derived(!covered && dockShowing !== null && paneWidth > 0 && paneWidth < DOCK_THREAD_MIN_WIDTH + DOCK_MIN_WIDTH);
  let waiting = $derived(messageStore.needsInput(sessionId) ? messageStore.getMessages(sessionId).filter(isWaiting) : []);
  const clock = steerClock(() => sessionId);
  let waitingToSend = $derived(queueSummary(sessionId, clock.now));
  $effect(() => { messageStore.setBeside(sessionId, beside || (dockShowing !== null && dockShowing !== 'work')); });

  /** Its own files, and those not committed in its linked projects. */
  let changedCount = $derived(gitStatusStore.getChanged(sessionId).length + linkedStore.uncommitted(sessionId));
  let terminalRunning = $derived(terminalStore.isAlive(sessionId));
  let checkpointCount = $derived(checkpointStore.getCheckpoints(sessionId).filter((c) => !c.missing).length);
  // Beside Overall, in the switch to By turn, which reads its own.
  $effect(() => {
    if (!noGit && activeTab === 'changes' && store.activeSessionId === sessionId) return untrack(() => checkpointStore.watchCount(sessionId));
  });
  let previewLoading = $derived(!!previewStore.getUser(sessionId)?.loading || !!previewStore.getAgent(sessionId)?.loading);
  let previewUnseen = $derived(previewStore.hasUnseenAgentActivity(sessionId));
  let previewVisible = $derived(activeTab === 'preview' && dockShowing === 'work' && store.activeSessionId === sessionId);
  let fileCount = $derived(threadItemsStore.get(sessionId)?.files.length ?? 0);
  /** A conversation in a folder without git: nothing to diff, commit or
   *  checkpoint, so those tabs say why instead of loading. */
  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  let noGit = $derived(!!session?.noGit);
  /** Its branch, and those of its linked projects, as the header's button. */
  let ships = $derived(noGit ? [] : prStore.checkouts(sessionId).map((id) => prStore.branchShip(id)));
  let prToDo = $derived(ships.some((s) => s.track.actionable));
  let prAlert = $derived(ships.some((s) => s.alert) && activeTab !== 'pr');

  // TerminalPanel spawns a shell process and an xterm instance on mount. Every
  // live session's pane is mounted at once, so defer that until the Terminal
  // tab is first opened for this session; once mounted it stays mounted.
  let terminalMounted = $state(false);
  $effect(() => {
    if (activeTab === 'terminal') terminalMounted = true;
  });

  // The terminal (and xterm, its largest library) loads on first visit.
  const loadTerminalPanel = lazyComponent(() => import('./TerminalPanel.svelte'));

  // The Changes and Checkpoints tabs load and mount on first visit too: their
  // data lives in stores, so nothing is lost before then, and until visited
  // their code stays out of startup.
  const loadChangesPanel = lazyComponent(() => import('./ChangesReviewPanel.svelte'));
  const loadCheckpointsPanel = lazyComponent(() => import('./CheckpointsPanel.svelte'));
  const loadPrPanel = lazyComponent(() => import('./PrPanel.svelte'));
  const loadFilesPanel = lazyComponent(() => import('./FilesPanel.svelte'));
  let workMounted = $state(false);
  let changesMounted = $state(false);
  let checkpointsMounted = $state(false);
  $effect(() => {
    if (activeTab !== 'activity') workMounted = true;
    if (activeTab === 'changes') changesMounted = true;
    if (activeTab === 'checkpoints') checkpointsMounted = true;
  });

  // The Preview panel mounts on first open too. Its pages live in the main
  // process, so nothing is lost before then.
  let previewMounted = $state(false);
  // Loaded when first needed: the Preview tab's first visit, the first rewind.
  const loadPreviewPanel = lazyComponent(() => import('./PreviewPanel.svelte'));
  const loadRewindDialog = lazyComponent(() => import('./RewindDialog.svelte'));
  const loadCreatePrDialog = lazyComponent(() => import('./CreatePrDialog.svelte'));
  const loadPublishDialog = lazyComponent(() => import('./PublishDialog.svelte'));
  let rewindOpened = $state(false);
  $effect(() => { if (messageStore.rewindDialogOpen[sessionId]) rewindOpened = true; });
  $effect(() => {
    if (activeTab === 'preview') previewMounted = true;
  });

  let tabStrip = $state<HTMLDivElement | null>(null);
  // The open tab stays in view, however it was opened (Alt+7, the header)
  // and as the panel is made narrower.
  $effect(() => {
    const strip = tabStrip;
    if (!strip || activeTab === 'activity') return;
    const show = () => strip.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    show();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(show);
    observer.observe(strip);
    return () => observer.disconnect();
  });

  let changesActive = $derived(activeTab === 'changes' || activeTab === 'checkpoints');
  const TAB_NAMES: Record<WorkspaceTab, string> = {
    activity: 'panel', changes: 'Changes', checkpoints: 'Changes', plan: 'panel', terminal: 'Terminal', preview: 'Preview', pr: 'Branch', files: 'Files',
  };

  /** Open it, or bring it back over another panel. */
  function openTab(tab: WorkspaceTab) {
    if (tab === activeTab && tab !== 'activity' && dockShowing !== 'work') messageStore.setActiveTab(sessionId, tab);
    else switchTab(tab);
  }

  /** The header's buttons, which go as the panel's tabs come, and come back
   *  as it closes: the keyboard goes with them. */
  async function openFromHeader(tab: WorkspaceTab) {
    openTab(tab);
    await tick();
    const at = document.activeElement;
    if (at === document.body || at?.closest('[data-open-work]')) tabStrip?.querySelector<HTMLElement>('[aria-current]')?.focus();
  }
  async function closeWork() {
    const was = TAB_NAMES[activeTab];
    switchTab('activity');
    await tick();
    // None for Files while the thread has no files.
    paneEl?.querySelector<HTMLElement>(`[data-open-work] button[aria-label^="${was}"]`)?.focus();
  }

  // What opened or closed the panel may have gone with it: What next?, the
  // header's Thread, a control in the panel. The keyboard goes to the panel
  // that opened, or to the message box.
  let tabBefore: WorkspaceTab | null = null;
  $effect(() => {
    const tab = activeTab;
    if (tabBefore !== null && tabBefore !== tab) untrack(() => void followTab(tab));
    tabBefore = tab;
  });
  async function followTab(tab: WorkspaceTab) {
    await tick();
    if (store.activeSessionId !== sessionId || modalOpen() || !letGoOfHidden()) return;
    if (tab === 'activity') focusMessageBox(sessionId);
    else tabStrip?.querySelector<HTMLElement>('[aria-current]')?.focus();
  }

  function switchTab(tab: WorkspaceTab) {
    if (tab === activeTab) return;
    messageStore.setActiveTab(sessionId, tab);
    if (noGit) return;
    if (tab === 'checkpoints') {
      void checkpointStore.refresh(sessionId);
    }
  }

  /** Alt+<n>. Opening a panel leaves the keyboard where it is, so a look at
   *  the changes doesn't interrupt a message; the same key again goes into
   *  the panel. Alt+1 goes back to the message box. */
  async function openByKey(tab: WorkspaceTab) {
    if (tab === 'activity') {
      switchTab('activity');
      // The message box takes the keyboard only when nothing has it.
      (document.activeElement as HTMLElement | null)?.blur();
      focusMessageBox(sessionId);
      return;
    }
    const wasShowing = tab === activeTab && dockShowing === 'work';
    openTab(tab);
    await tick();
    if (wasShowing) {
      if (!focusMarked(tabStrip?.closest('[data-dock]'))) tabStrip?.querySelector<HTMLElement>('[aria-current]')?.focus();
    } else if (letGoOfHidden()) {
      // It was in the panel this one took the place of.
      tabStrip?.querySelector<HTMLElement>('[aria-current]')?.focus();
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    // Every session's WorkspacePane is mounted at once (inactive ones hidden via
    // CSS), so this window listener must ignore events unless this pane is the
    // active session — otherwise Alt+<n> switches tabs on every session.
    if (store.activeSessionId !== sessionId) return;
    const tab = parseTabShortcut(e);
    if (!tab) return;
    e.preventDefault();
    if (e.repeat || modalOpen()) return;
    void openByKey(tab);
  }

  // Reactively unlock the input whenever the session reaches 'running' (or 'error')
  // status. This covers race conditions where SESSION_STATUS arrives before or after
  // mount, or where clearSession resets isReady after it was already set.
  // IMPORTANT: read `ready` outside the condition so Svelte always tracks isReady
  // as a dependency — otherwise short-circuit evaluation when status is 'starting'
  // causes isReady changes to be missed.
  $effect(() => {
    const session = store.sessions.find((s) => s.id === sessionId);
    const ready = messageStore.getIsReady(sessionId);
    if (session && (session.status === 'running' || session.status === 'error') && !ready) {
      messageStore.setIsReady(sessionId, true);
      // A prompt waiting on its reply (a new thread's first) keeps it
      // working: the agent coming up is when it starts on it.
      if (session.status === 'error' || !messageStore.isAwaitingResponse(sessionId)) {
        messageStore.setIsRunning(sessionId, false);
      }
    }
  });

  // App covers the empty chat with the walk until the history is in, rather
  // than showing "Waiting for input...". Not in onMount: a thread opened
  // before would have the chat below go by its last time, and look for a
  // message to jump to before there are any.
  untrack(() => messageStore.setHistoryLoaded(sessionId, false));

  onMount(async () => {
    window.addEventListener('keydown', handleKeydown);
    // How long loading the history took, for the performance log.
    const timing = timeSteps('conversation view', sessionId);
    let eventCount = 0;
    let historyFailed = false;

    // Always replay history on mount — clear any stale state first to avoid
    // duplicates. This is critical after refresh/restart where prior state is
    // lost but isReady might have been set by a leaked event.
    /** The page replayed, for sorting out live events held meanwhile. */
    let replayedPage: AgentEvent[] | null = null;
    // The prompt waiting on a reply, as the chat shows it before it's
    // cleared, to look for its turn's end in the page (see below).
    const waitingOn = messageStore.pendingPrompt(sessionId);
    try {
      // Clear existing messages so replay starts fresh.
      // clearSession does NOT reset isReady — that's handled below based on
      // actual session state to avoid racing with the SESSION_STATUS handler.
      messageStore.clearSession(sessionId);

      // Reset isReady ONLY for sessions that haven't reached 'running' yet.
      // For sessions already 'running' or 'error', isReady should stay true
      // (or be set true below) so the input doesn't flicker disabled.
      const sessionBefore = store.sessions.find((s) => s.id === sessionId);
      if (!sessionBefore || (sessionBefore.status !== 'running' && sessionBefore.status !== 'error')) {
        messageStore.setIsReady(sessionId, false);
      }

      // Subscribe to live events BEFORE replaying history so events for a
      // session still being set up (worktree creation, npm install) aren't
      // missed. Ones that arrive while the page loads are held, then shown
      // after the replay unless the page already has them: a new
      // conversation's first events land in that window, and were shown
      // twice.
      // The pane's own listener reads out an error as it happens, which one
      // replayed from the history isn't.
      stopListening = window.groveBench.onAgentEvent(sessionId, (event) => {
        if (event.type === 'error') sayError(sessionId, event.message);
      });
      messageStore.subscribe(sessionId);
      messageStore.holdLiveEvents(sessionId);
      // What its agent has (MCP servers, skills, commands), from main: the
      // page may not reach back to its last report.
      void messageStore.loadSystemInfo(sessionId);
      // How full its context is: the history doesn't keep that.
      void messageStore.loadContextUsage(sessionId);

      // Suppress this session's git refreshes during replay to avoid N IPC
      // calls (per-session so concurrent pane mounts don't clear each other's).
      gitStatusStore.suppressRefresh(sessionId);

      // Load only the most recent events to avoid stalling on large histories.
      // Older events are loaded on demand when the user scrolls up.
      const INITIAL_PAGE_SIZE = 200;
      /** Events read back past the newest page for something the view
       *  shows (ten pages), so a thread that hides nearly all of its
       *  history isn't read whole before it opens. */
      const FIRST_READ_MAX_EVENTS = 2000;
      const skipDuringReplay = new Set([
        'partial_text', 'activity', 'tool_progress', 'usage',
      ]);

      const page = await window.groveBench.getEventHistoryPage(sessionId, INITIAL_PAGE_SIZE);
      // Closed meanwhile. Opened again, its new pane reads its own.
      if (destroyed) return;
      timing.step('history fetch');
      // A prompt sent that main hadn't finished when it answered (see
      // applyTurnState). Read before the replay, whose results clear it.
      const promptSent = messageStore.stillAwaitingResponse(sessionId, waitingOn, page.events);
      eventCount = page.events.length;
      messageStore.setPagination(sessionId, page.totalCount, page.startIndex);

      // Batch-replay events. replayEvents accumulates messages in a plain
      // array and flushes to the reactive store in one assignment at the end,
      // avoiding O(n²) array copies and hundreds of intermediate re-renders.
      messageStore.replayEvents(sessionId, page.events, skipDuringReplay, page.startIndex);
      replayedPage = page.events;
      // Whether a turn is running, and which prompts still wait on the user,
      // come from main, read with the page: a history cut off mid-turn (the
      // app quit or was killed) ends just like a turn still running. Tool
      // calls and prompts nothing answered are settled accordingly. Live
      // events held meanwhile go on from here when released below.
      messageStore.applyTurnState(sessionId, page.turn, promptSent);
      // Background tasks (a dev server) run on between turns while the
      // agent's process is up, so they go only once it is gone. While it is
      // up, main's copy of its live list says which are running: the page
      // may not reach back to the event that listed a long-running one.
      backgroundTaskStore.resolveStale(sessionId, page.turn.agentLive);
      if (page.turn.agentLive) backgroundTaskStore.setLive(sessionId, page.turn.backgroundTasks ?? []);
      timing.step('replay');

      // If the session is already running but system_init was missed during
      // replay (e.g. agent just connected, older than the page, or
      // SESSION_STATUS arrived during the await above), ensure the input
      // unlocks. Whether a turn is running is main's answer above.
      const session = store.sessions.find((s) => s.id === sessionId);
      if (session && (session.status === 'running' || session.status === 'error') && !messageStore.getIsReady(sessionId)) {
        messageStore.setIsReady(sessionId, true);
      }

      // The newest page can hold nothing the thread's view shows (Focus
      // over a long run of tool calls or a subagent's work). Read back to
      // something it shows now, while the walk still covers the chat and
      // also for a pane mounted hidden (a sleeping thread), rather than open
      // on the "Load older" row. The chat reads on from there to fill the
      // view once it shows (OutputPanel).
      const unloaded = messageStore.olderEventCount(sessionId);
      if (unloaded > 0) {
        try {
          await messageStore.loadOlderUntilShown(sessionId, messageStore.getViewMode(sessionId), FIRST_READ_MAX_EVENTS);
        } catch (e) {
          // The newest page is in: the chat's Load older can try again.
          console.error(`[WorkspacePane] reading older history failed for ${sessionId}:`, e);
        }
        if (messageStore.olderEventCount(sessionId) !== unloaded) timing.step('older history');
      }
    } catch (e) {
      if (destroyed) return;
      historyFailed = true;
      console.error(`[WorkspacePane] history replay failed for ${sessionId}:`, e);
      const message = `Failed to load thread history: ${errorMessage(e)}`;
      messageStore.ingestEvent(sessionId, { type: 'error', message });
      sayError(sessionId, message);
    } finally {
      gitStatusStore.unsuppressRefresh(sessionId);
      if (!destroyed) {
        messageStore.releaseLiveEvents(sessionId, replayedPage);
        messageStore.setHistoryLoaded(sessionId, true);
      }
    }

    // Single git status refresh after replay (none without git)
    if (!noGit) void gitStatusStore.refresh(sessionId);

    // A minimized window draws nothing until it's restored: that wait isn't
    // drawing time, so there is no first draw to time then.
    const minimized = document.hidden;
    if (!minimized) {
      await afterNextPaint();
      // Closed before it drew: there is no first draw to report, and the
      // pane on screen by now (or a test after this one) isn't this one.
      if (destroyed) return;
      timing.step('first draw');
    }
    const where = minimized ? 'window minimized' : store.activeSessionId === sessionId ? 'shown' : 'behind another conversation';
    timing.done(`${historyFailed ? 'history failed' : `${eventCount} events`}, ${where}`);
  });

  let destroyed = false;
  let stopListening: (() => void) | undefined;
  onDestroy(() => {
    destroyed = true;
    stopListening?.();
    if (prStore.creatingPrFor && threadOf(prStore.creatingPrFor) === sessionId) prStore.creatingPrFor = null;
    if (prStore.publishingFor && threadOf(prStore.publishingFor) === sessionId) prStore.publishingFor = null;
    window.removeEventListener('keydown', handleKeydown);
    messageStore.unsubscribe(sessionId);
    // The thread was closed or deleted (its row stopped or gone): a prompt
    // sent to it gets no reply now, and must not leave it working when
    // reopened. A pane remounted while its thread lives on (after a render
    // error) keeps it: the agent is still on that prompt.
    const row = store.sessions.find((s) => s.id === sessionId);
    if (!row || row.status === 'stopped') messageStore.dropAwaitingResponse(sessionId);
  });
</script>

{#snippet noGitNote(scene: GroveTab, tab: string, why: string)}
  {@const agent = settingsStore.current.groveCharacters ? conversationAgent(sessionId) : null}
  <div class="flex-1 flex items-center justify-center p-6">
    {#if agent}
      <!-- The conversation's agent on its bench, as in the sidebar: typing
           while it edits your files in place, sitting when it's idle. -->
      <GroveEmptyState variant="agent" {agent} tab={scene}>
        <p class="font-pixel text-base mt-5 mb-2 text-foreground/90">{tab} needs git</p>
        <p class="text-xs text-muted-foreground max-w-md">This thread runs without git, so {why}</p>
      </GroveEmptyState>
    {:else}
      <div class="max-w-md text-center">
        <p class="text-sm text-foreground">{tab} needs git</p>
        <p class="text-xs text-muted-foreground mt-1">This thread runs without git, so {why}</p>
      </div>
    {/if}
  </div>
{/snippet}

{#snippet work()}
  <!-- What's open beside the thread, or over it. Each part mounts on its
       first visit and stays, hidden. -->
  <div class="@container flex items-stretch border-b border-border bg-card/50 shrink-0 pr-1" data-work-tabs>
    <!-- In a narrow panel the tabs scroll, so full width and close stay in
         reach. The pixel under them is for the open tab's line. -->
    <div class="-mb-px flex min-w-0 flex-1 overflow-x-auto pb-px [scrollbar-width:none]" bind:this={tabStrip} onwheel={(e) => { e.currentTarget.scrollLeft += e.deltaY; }}>
      <button
        onclick={() => switchTab('changes')}
        class={tabTrigger({ active: changesActive })}
        aria-current={changesActive ? 'true' : undefined}
        title="Changes (Alt+2)"
      >
        Changes
        {#if changedCount > 0}<Badge tone="muted" count>{changedCount}</Badge>{/if}
      </button>
      <button
        onclick={() => switchTab('pr')}
        class={tabTrigger({ active: activeTab === 'pr' })}
        aria-current={activeTab === 'pr' ? 'true' : undefined}
        title="Branch (Alt+6): switch or push the branch, open a pull request, and follow it to merged"
      >
        Branch
        {#if prToDo || prAlert}<span class="inline-block size-1.5 bg-primary {prAlert ? 'animate-pulse' : ''}" title={prAlert ? 'New PR activity' : 'Something to do'}></span>{/if}
      </button>
      <button
        onclick={() => switchTab('terminal')}
        class={tabTrigger({ active: activeTab === 'terminal' })}
        aria-current={activeTab === 'terminal' ? 'true' : undefined}
        title="Terminal (Alt+4)"
      >
        Terminal
        {#if terminalRunning}<Pulse size="xs" />{/if}
      </button>
      <button
        onclick={() => switchTab('preview')}
        class={tabTrigger({ active: activeTab === 'preview' })}
        aria-current={activeTab === 'preview' ? 'true' : undefined}
        title="Preview (Alt+5): browse your app, and watch the agent's page when it checks its work"
      >
        Preview
        {#if previewUnseen}
          <span class="inline-block size-1.5 bg-primary" title="The agent used the browser"></span>
        {:else if previewLoading}
          <Pulse size="xs" />
        {/if}
      </button>
      <button
        onclick={() => switchTab('files')}
        class={tabTrigger({ active: activeTab === 'files' })}
        aria-current={activeTab === 'files' ? 'true' : undefined}
        title="Files (Alt+7): what you attached, what the agent made, and images from its tools"
      >
        Files
        {#if fileCount}<Badge tone="muted" count>{fileCount}</Badge>{/if}
      </button>
    </div>
    {#if roomy}
      <Button
        variant="quiet"
        size="icon-xs"
        class="self-center"
        onclick={() => { dockStore.workFull = !dockStore.workFull; }}
        aria-pressed={dockStore.workFull}
        title={dockStore.workFull ? 'Back beside the thread' : 'Use the full width'}
        aria-label={dockStore.workFull ? 'Back beside the thread' : 'Use the full width'}
      >
        {#if dockStore.workFull}<Minimize2Icon />{:else}<Maximize2Icon />{/if}
      </Button>
    {/if}
    <Button variant="quiet" size="icon-xs" class="self-center" onclick={closeWork} title="Close (Alt+1)" aria-label="Close {TAB_NAMES[activeTab]}">
      <XIcon />
    </Button>
  </div>
  {#if changesActive && !noGit}
    <div class="flex items-center gap-2 px-3 py-1.5 border-b border-border shrink-0">
      <Segmented.Root value={activeTab} onValueChange={(v) => { if (v) switchTab(v as WorkspaceTab); }} aria-label="Which changes">
        <Segmented.Item value="changes" title="The changes as they stand now (Alt+2)">Overall</Segmented.Item>
        <Segmented.Item value="checkpoints" title="What each turn changed, and going back to before one (Alt+3)">By turn{#if checkpointCount > 0}<span class="text-muted-foreground">{checkpointCount}</span>{/if}</Segmented.Item>
      </Segmented.Root>
    </div>
  {/if}
  <div class="flex-1 overflow-hidden flex flex-col {activeTab === 'changes' ? '' : 'hidden'}">
    <GitNotice />
    {#if noGit}
      {@render noGitNote('changes', 'Changes', 'there is nothing to compare the files against. The agent edits your files in place.')}
    {:else if changesMounted}
      <LazyTab load={loadChangesPanel} tab="Changes">
        {#snippet children(ChangesReviewPanel)}<ChangesReviewPanel {sessionId} />{/snippet}
      </LazyTab>
    {/if}
  </div>
  <div class="flex-1 overflow-hidden flex flex-col {activeTab === 'checkpoints' ? '' : 'hidden'}">
    {#if noGit}
      {@render noGitNote('checkpoints', 'Going back a turn', 'no checkpoints are saved and file edits can\'t be restored. You can still rewind the thread from one of your messages; files stay as they are.')}
    {:else if checkpointsMounted}
      <LazyTab load={loadCheckpointsPanel} tab="Checkpoints">
        {#snippet children(CheckpointsPanel)}<CheckpointsPanel {sessionId} />{/snippet}
      </LazyTab>
    {/if}
  </div>
  <!-- Mounted only while it's open: its data is in prStore, and leaving it
       counts as having looked. -->
  {#if activeTab === 'pr'}
    <div class="flex-1 overflow-hidden flex flex-col">
      {#if noGit}
        {@render noGitNote('changes', 'Branch', 'there is no branch to push or open a pull request from.')}
      {:else}
        <LazyTab load={loadPrPanel} tab="Branch">
          {#snippet children(PrPanel)}<PrPanel {sessionId} />{/snippet}
        </LazyTab>
      {/if}
    </div>
  {/if}
  <div class="flex-1 overflow-hidden flex flex-col {activeTab === 'terminal' ? '' : 'hidden'}">
    {#if terminalMounted}
      <LazyTab load={loadTerminalPanel} tab="Terminal">
        {#snippet children(TerminalPanel)}<TerminalPanel {sessionId} />{/snippet}
      </LazyTab>
    {/if}
  </div>
  <div class="flex-1 overflow-hidden flex flex-col {activeTab === 'preview' ? '' : 'hidden'}">
    {#if previewMounted}
      <LazyTab load={loadPreviewPanel} tab="Preview">
        {#snippet children(PreviewPanel)}<PreviewPanel {sessionId} active={previewVisible} />{/snippet}
      </LazyTab>
    {/if}
  </div>
  <!-- As Branch: its data is in threadItemsStore. Opened again, it looks
       again for files that were gone. -->
  {#if activeTab === 'files'}
    <div class="flex-1 overflow-hidden flex flex-col">
      <LazyTab load={loadFilesPanel} tab="Files">
        {#snippet children(FilesPanel)}<FilesPanel {sessionId} />{/snippet}
      </LazyTab>
    </div>
  {/if}
{/snippet}

<!-- The thread's header, chat and message box in one column; the dock beside
     it, the pane's full height. With no room for both, the work goes over the
     chat, in its cell, and another panel beside the chat alone: only its
     place in the grid changes, so a terminal or a page stays mounted as the
     window is resized. -->
<div class="grid h-full bg-background grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)_auto]" bind:this={paneEl}>
  <!-- Only its text changes, so it is said when the waiting starts and when
       how much waits changes, not on every message. Outside the chat, which
       is hidden while the work covers it: hidden text is never read. -->
  <div role="status" class="sr-only">{waitingText(waiting)}</div>
  <ThreadHeader {sessionId} workOpen={dockShowing === 'work'} {covered} onopen={openFromHeader} class={squeezed ? 'col-span-2' : ''} />
  <div class="col-start-1 row-start-2 min-h-0 min-w-0 overflow-hidden flex flex-col {covered ? 'hidden' : ''}" role="region" aria-label="Thread" data-region data-thread>
    <ConversationGoal {sessionId} column={readingColumn} />
    <OutputPanel {sessionId} />
  </div>
  <div class="col-start-1 row-start-3 min-w-0 {squeezed ? 'col-span-2' : ''}" role="region" aria-label="Message box" data-region>
    <!-- Stays while Changes, PR, Terminal or Preview covers the chat: sending
         from there brings the chat back (PromptEditor), so the reply shows. -->
    <PromptEditor {sessionId} column={readingColumn && !covered}>
      {#snippet above()}
        {#if covered && waitingToSend}
          <!-- The queue is in the thread, which is covered. -->
          <div class="px-4 pt-2 text-xs">
            <Button variant="link" size="inline" onclick={() => messageStore.showThread(sessionId)} title="Back to the thread, to see or change what waits to be sent">{waitingToSend}</Button>
          </div>
        {/if}
        <WhatNext {sessionId} />
      {/snippet}
      {#snippet foot()}<StatusBar {sessionId} />{/snippet}
    </PromptEditor>
  </div>
  <SideDock
    {sessionId}
    shared={store.activeSessionId === sessionId}
    work={workMounted ? work : undefined}
    workOpen={activeTab !== 'activity'}
    workOpening={messageStore.getTabOpening(sessionId)}
    cover={!beside}
    room={paneWidth}
    class={covered ? 'col-start-1 row-start-2' : squeezed ? 'col-start-2 row-start-2' : 'col-start-2 row-start-1 row-span-3'}
    bind:showing={dockShowing}
  />
  {#if creatingPrFor}
    {#await loadCreatePrDialog() then CreatePrDialog}
      <CreatePrDialog id={creatingPrFor} onclose={() => (prStore.creatingPrFor = null)} />
    {/await}
  {/if}
  {#if publishingFor}
    {#await loadPublishDialog() then PublishDialog}
      <PublishDialog id={publishingFor} onclose={() => (prStore.publishingFor = null)} />
    {/await}
  {/if}
  {#if rewindOpened}
    {#await loadRewindDialog() then RewindDialog}
      <RewindDialog {sessionId} />
    {/await}
  {/if}
</div>
