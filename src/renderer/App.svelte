<script lang="ts">
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { store } from './stores/sessions.svelte.js';
  import { gitStatusStore } from './stores/gitStatus.svelte.js';
  import { messageStore } from './stores/messages.svelte.js';
  import { settingsStore } from './stores/settings.svelte.js';
  import { helpStore } from './stores/help.svelte.js';
  import { typedInSettings } from './lib/unsaved-key.svelte.js';
  import { agentsStore } from './stores/agents.svelte.js';
  import { prStore } from './stores/pr.svelte.js';
  import { reviewRequestsStore } from './stores/reviewRequests.svelte.js';
  import { setAnalyticsEnabled, setCrashReportsEnabled, trackEvent, reportCrash } from './lib/analytics.js';
  import { installRendererErrorHandlers, reportFromError, shortMessage, ErrorDeduper } from './lib/error-handling.js';
  import { installFreezeWatch } from './lib/freeze-watch.js';
  import { attentionCount, renderBadgeDataUrl } from './lib/attention-badge.js';
  import { restoreWorktrees } from './lib/restore-worktrees.js';
  import { forgetGoneThreads } from './lib/forget-gone-threads.js';
  import { readSaved } from './stores/saved-thread-state.svelte.js';
  import { startIdleManager } from './lib/idle-manager.js';
  import { wakeScene } from './stores/wakeScene.svelte.js';
  import { arrivalScene } from './stores/arrivalScene.svelte.js';
  import { installTooltips } from './lib/tooltip.js';
  import { sessionRepoColor } from './lib/session-repo-color.js';
  import { sessionSpriteState, threadWaitsForYou } from './lib/session-sprite-state.js';
  import { markNews, threadInView, windowBack, windowLeft } from './lib/looking-at.js';
  import { threadWorking } from './lib/thread-working.js';
  import { TurnEndWatcher, flagsUnread } from './lib/turn-end.js';
  import { lastTurnFailed } from './lib/turns.js';
  import { errorJustSaid, notifyAgentEnded, notifyOs } from './lib/os-notify.js';
  import Sidebar from './components/Sidebar.svelte';
  import WorkspacePane from './components/WorkspacePane.svelte';
  import ErrorToast from './components/ErrorToast.svelte';
  import DraftUndoToast from './components/DraftUndoToast.svelte';
  import MemoryToast from './components/MemoryToast.svelte';
  import CleanupToast from './components/CleanupToast.svelte';
  import AddProjectToast from './components/AddProjectToast.svelte';
  import TrashedThreadsToast from './components/TrashedThreadsToast.svelte';
  import BackgroundStartToast from './components/BackgroundStartToast.svelte';
  import SaveTroubleToast from './components/SaveTroubleToast.svelte';
  import SettingsLeftOutToast from './components/SettingsLeftOutToast.svelte';
  import DoneToast from './components/DoneToast.svelte';
  import CutOffToast from './components/CutOffToast.svelte';
  import { sessionPreviewStore } from './stores/sessionPreviews.svelte.js';
  import PlanUsageToast from './components/PlanUsageToast.svelte';
  import { memoryStore } from './stores/memory.svelte.js';
  import { prerequisitesStore } from './stores/prerequisites.svelte.js';
  import { lazyComponent } from './lib/lazy-component.js';
  import { goHome } from './lib/go-home.js';
  import { matchesKey, modalCount, modalOpen } from './lib/keyboard-shortcuts.js';
  import { cycleRegion, focusInto, letGoOfHidden } from './lib/regions.js';
  import { focusMessageBox } from './lib/return-focus.js';
  import { guardHeldKeys } from './lib/held-key.js';
  import GroveEmptyState from './components/GroveEmptyState.svelte';
  import FirstSteps from './components/FirstSteps.svelte';
  import GroveWalk from './components/GroveWalk.svelte';
  import TitleBar from './components/TitleBar.svelte';
  import AnalyticsConsent from './components/AnalyticsConsent.svelte';
  import SideDock from './components/SideDock.svelte';
  import SpellcheckMenu from './components/SpellcheckMenu.svelte';
  import { bookmarkStore } from './stores/bookmarks.svelte.js';
  import { groupStore } from './stores/groups.svelte.js';
  import { todoStore } from './stores/todo.svelte.js';
  import { pinStore } from './stores/pins.svelte.js';
  import { snoozeStore } from './stores/snooze.svelte.js';
  import { endSnoozes } from './lib/end-snoozes.js';
  import { followUpsStore } from './stores/followUps.svelte.js';
  import { schedulesStore } from './stores/schedules.svelte.js';
  import { threadCutOff } from './lib/cut-off.js';
  import { skillsPanelStore } from './stores/skillsPanel.svelte.js';
  import { agentMonitorStore } from './stores/agentMonitor.svelte.js';
  import { goalStore } from './stores/goals.svelte.js';
  import { panelStore } from './stores/panels.svelte.js';
  import { commandPaletteStore } from './stores/commandPalette.svelte.js';
  import { previewStore } from './stores/preview.svelte.js';
  import { backgroundAgentStore } from './stores/background-agent.svelte.js';
  import { addProjectStore } from './stores/addProject.svelte.js';
  import { movedProjectStore } from './stores/movedProject.svelte.js';
  import { linkedStore } from './stores/linked.svelte.js';
  import { appLogStore } from './stores/appLog.svelte.js';
  import { diskSpaceStore } from './stores/diskSpace.svelte.js';
  import { announcer } from './stores/announcer.svelte.js';
  import { windowTitle } from './lib/window-title.js';
  import { usageReportStore } from './stores/usageReport.svelte.js';
  import type { HistoryStep } from './stores/threadHistory.svelte.js';
  import { goInHistory } from './lib/go-in-history.js';
  import type { AppErrorReport } from '../shared/types.js';
  import { isTempBranch } from '../shared/temp-branch.js';
  import { draftStore } from './stores/draft.svelte.js';
  import { pickedProjectStore } from './stores/pickedProject.svelte.js';
  import { boardStore } from './stores/board.svelte.js';
  import DraftPane from './components/DraftPane.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { errorMessage } from '../shared/error-message.js';

  // First, so it hears a key before the listeners below and in the panels.
  onDestroy(guardHeldKeys());

  let showAnalyticsConsent = $state(false);
  // Loaded the first time it opens (Ctrl+R or the search button).
  const loadSessionFinder = lazyComponent(() => import('./components/SessionFinder.svelte'));
  // The command palette (Ctrl+K).
  const loadCommandPalette = lazyComponent(() => import('./components/CommandPalette.svelte'));
  const loadBackgroundAgentDialog = lazyComponent(() => import('./components/BackgroundAgentDialog.svelte'));
  const loadAddProjectDialog = lazyComponent(() => import('./components/AddProjectDialog.svelte'));
  const loadMovedProjectDialog = lazyComponent(() => import('./components/MovedProjectDialog.svelte'));
  const loadLinkProjectDialog = lazyComponent(() => import('./components/LinkProjectDialog.svelte'));
  // New follow-up, from the + in the Follow-ups drawer or the board.
  const loadFollowUpDialog = lazyComponent(() => import('./components/FollowUpDialog.svelte'));
  const loadAppLogDialog = lazyComponent(() => import('./components/AppLogDialog.svelte'));
  const loadDiskSpaceDialog = lazyComponent(() => import('./components/DiskSpaceDialog.svelte'));
  const loadUsageDialog = lazyComponent(() => import('./components/UsageDialog.svelte'));
  const loadSkillsPanel = lazyComponent(() => import('./components/SkillsPanel.svelte'));
  const loadAgentMonitor = lazyComponent(() => import('./components/AgentMonitorDialog.svelte'));
  // Mounted once opened, so its close animation plays.
  let agentMonitorOpened = $state(false);
  $effect(() => { if (agentMonitorStore.open) agentMonitorOpened = true; });
  // The Skills drawer stays mounted once opened, as Settings and Memory do.
  let skillsPanelOpened = $state(false);
  $effect(() => { if (skillsPanelStore.open) skillsPanelOpened = true; });
  // The board (alpha), from the sidebar's board button.
  const loadBoardPane = lazyComponent(() => import('./components/BoardPane.svelte'));
  // The grove map (alpha): the landing with its setting on.
  const loadGroveMap = lazyComponent(() => import('./components/GroveMap.svelte'));
  // It gives way when a thread opens from anywhere (a card, the sidebar, the
  // finder, a notification), and goes when its setting is turned off.
  $effect(() => {
    if (store.activeSessionId !== null || !settingsStore.current.boardView) untrack(() => boardStore.close());
  });
  // A draft set aside for the landing (the logo, Ctrl+G) is back in its old
  // place once a thread opens: closing that thread shows the draft again.
  $effect(() => {
    if (store.activeSessionId !== null) untrack(() => { draftStore.aside = false; });
  });
  // Its Review and Done columns follow the threads' PRs, so they refresh
  // faster while it shows (prStore.setBoardShowing).
  $effect(() => {
    const showing = boardStore.open;
    untrack(() => prStore.setBoardShowing(showing));
  });

  /** Whether a thread's pane (WorkspacePane) is mounted: while it runs or
   *  can be woken. Otherwise the walk shows while it reconnects. */
  function isLive(session: { status: string }): boolean {
    return session.status === 'running' || session.status === 'sleeping' || session.status === 'starting' || session.status === 'installing' || session.status === 'error';
  }
  /** Whether the open thread's pane shows: Bookmarks docks there if so. */
  let threadPaneShown = $derived(!!store.activeSession && isLive(store.activeSession));

  /** The width main and the dock beside it have between them (px), so the dock
   *  doesn't take the sidebar's for room. */
  let dockRoom = $state(0);
  $effect(() => {
    const el = mainEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { dockRoom = Math.round(el.parentElement!.getBoundingClientRect().right - el.getBoundingClientRect().left); });
    // What is around main too: once the dock has all the room, main has no
    // width left to change as the window or the sidebar takes some.
    for (const box of [el, el.parentElement, el.previousElementSibling]) if (box) observer.observe(box);
    return () => observer.disconnect();
  });

  // ── Global error handling ──
  // Uncaught renderer errors (window.onerror / unhandledrejection / a Svelte
  // error boundary) and forwarded main-process errors all land here: one
  // toast, one file-log line, and an opt-in crash report.
  const errorDeduper = new ErrorDeduper();
  function handleErrorReport(report: AppErrorReport) {
    if (!errorDeduper.accept(report)) return;
    console.error(`[${report.source}:${report.kind}]`, report.message, report.stack ?? '');
    store.setError(shortMessage(report));
    if (report.source === 'renderer') {
      try { window.groveBench.reportError(report); } catch { /* main may be gone */ }
    }
    reportCrash(report);
  }

  /** onerror callback for a session pane's <svelte:boundary>. */
  function paneError(sessionId: string) {
    return (error: unknown) => {
      // Nothing more will load: drop the loading walk so the error shows.
      messageStore.setHistoryLoaded(sessionId, true);
      handleErrorReport(reportFromError('boundary', error, sessionId));
    };
  }
  function sidebarError(error: unknown) {
    handleErrorReport(reportFromError('boundary', error));
  }

  let restored = $state(false);

  // Open tabs: live sessions (have a connection) plus restored tabs still
  // waiting to reconnect on first focus. These are persisted so they reopen
  // on restart.
  let openTabs = $derived(store.sessions.filter((s) => store.isOpenTab(s)));

  async function restoreApp() {
    const startedAt = Date.now();
    /** The user opened the thread while this ran, and went elsewhere. */
    const leftSince = (id: string) => (store.lastLeftAt.get(id) ?? 0) > startedAt;
    /** The user opened the thread while this ran. */
    const openedSince = (id: string) => id === store.activeSessionId || leftSince(id);
    // Previously-open tabs come back in the Conversations list. Startup opens
    // no conversation: it lands on the picker, which lists the open tabs.
    // None of them starts its agent until the user opens it, so startup
    // doesn't boot one agent subprocess per tab.
    // The unread flags are read with them, both or neither: a flag only shows
    // on an open thread, so with those unknown none would come back, and
    // saving that would lose them.
    store.openUnknown = true;
    const openSet = new Set<string>();
    const reading = readSaved('open and unread threads', async () => {
      const [open, unread] = await Promise.all([window.groveBench.getOpenTabs(), window.groveBench.getUnreadSessions()]);
      return open && unread && { open, unread };
    }).then((read) => {
      if (!read) return null;
      for (const id of read.open) {
        openSet.add(id);
        // Listed already, as closed. One left since and stopped really is.
        if (!leftSince(id) && store.sessions.some((s) => s.id === id && s.status === 'stopped')) store.deferResume(id);
      }
      store.openUnknown = false;
      return read;
    });
    // The projects don't wait for that. It is there long before git answers,
    // unless the file is locked: then the threads are listed, looking closed,
    // rather than none at all for some seconds.
    const [liveIds, saved] = await Promise.all([restoreWorktrees(openSet), reading]);

    // Close sessions that the main process still considers live (running or
    // asleep) but that were closed before reload. Only ones that were live
    // when the restore began: a thread started or opened while it ran isn't
    // in the saved tabs yet, and closing it here would stop its agent.
    for (const session of saved ? store.sessions : []) {
      if (!liveIds.has(session.id) || openedSince(session.id)) continue;
      if ((session.status === 'running' || session.status === 'sleeping') && !openSet.has(session.id)) {
        store.markClosed(session.id);
        window.groveBench.closeSession(session.id).catch(() => {});
      }
    }

    // Those that didn't load stay open for when they do.
    const away = (id: string) => !store.sessions.some((s) => s.id === id);
    store.awayOpen = [...openSet].filter(away);

    // Bring back the unread flags from the previous run. Not of a thread
    // opened while the projects loaded: it has been read.
    // Nor a closed thread's, which counts as dealt with.
    const unread = saved?.unread ?? [];
    for (const id of unread) {
      const session = store.sessions.find((s) => s.id === id);
      if (!openedSince(id) && session && store.isOpenTab(session)) store.markNeedsAttention(id);
    }
    store.awayUnread = unread.filter(away);

    await forgetGoneThreads().catch((e: unknown) => { console.warn('Could not check which threads are gone:', e); });

    // Scheduled runs can count the threads they started from now on.
    schedulesStore.markRestored();

    restored = true;
    window.groveBench.notifyRestoreComplete();

    void findCutOffs();
    void draftStore.recoverUnstarted();

    // Bring stopped conversations' names up to date too (provider titles,
    // and names from the older heuristic). One at a time, in the background.
    void refreshAutoNames(store.sessions.map((s) => s.id));
  }

  // ─── Turns cut off when Grove Bench last stopped (shared/cut-off.ts) ───

  /** The open threads found cut off at launch, for CutOffToast. Null until looked. */
  let launchCutOffs = $state<string[] | null>(null);
  let cutOffToastClosed = $state(false);

  /** Read every stopped thread's preview (the sidebar shows them anyway),
   *  which says whether its last turn was cut off. */
  async function findCutOffs() {
    await sessionPreviewStore.ensure(store.sessions.filter((s) => s.status === 'stopped').map((s) => s.id));
    launchCutOffs = store.sessions.filter((s) => threadCutOff(s.id) !== null).map((s) => s.id);
  }

  /** The ones still unanswered. Not shown for just the thread that's open:
   *  its own notice is in view. */
  let cutOffToastThreads = $derived.by(() => {
    if (!launchCutOffs || cutOffToastClosed) return [];
    const threads = store.sessions.flatMap((s) => {
      if (!launchCutOffs?.includes(s.id)) return [];
      const cutOff = threadCutOff(s.id);
      return cutOff ? [{ id: s.id, name: s.displayName || s.branch, cutOff }] : [];
    });
    return threads.length === 1 && threads[0].id === store.activeSessionId ? [] : threads;
  });

  function continueAllCutOffs() {
    for (const { id } of cutOffToastThreads) {
      // Goes once its agent is up: started here for a thread that isn't open.
      messageStore.continueCutOff(id);
      resumeStoppedSession(store.sessions.find((s) => s.id === id));
    }
  }

  /** How far the other toasts move up while an error shows (ErrorToast). */
  let errorToastHeight = $state(0);
  const errorRoom = $derived(store.error ? errorToastHeight + 8 : 0);

  // Detect a completed turn: running, then idle for a moment, so a turn that
  // carries on straight after a result doesn't flag the conversation unread
  // (its sidebar character would wave mid-turn). The flag lives in the store
  // so the sidebar can read it.
  const turnEnds = new TurnEndWatcher((sessionId) => {
    const session = store.sessions.find((s) => s.id === sessionId);
    if (!session) return;
    if (flagsUnread(session, threadInView())) markNews(sessionId);
    // Also while it is on screen, where it isn't unread: you're back at it.
    snoozeStore.end(sessionId);
    // A turn that worked: its agent may be started again by itself once more.
    if (session.status === 'running' && !lastTurnFailed(messageStore.getMessages(sessionId))) restartedIds.delete(sessionId);
    void autoNameSession(sessionId).then(() => autoNameBranch(sessionId));
    // Alongside, as it needs neither name: the goal, written once after the
    // first reply (main skips the rest).
    void goalStore.autoGenerate(sessionId);
  });
  $effect(() => {
    for (const session of store.sessions) {
      turnEnds.update(session.id, messageStore.getIsRunning(session.id));
    }
  });

  // Say that a turn finished once the agent is really done: no queued message
  // about to go, and no agent of its own working on in the background.
  const turnsDone = new TurnEndWatcher((sessionId) => messageStore.sayFinished(sessionId));
  $effect(() => {
    for (const session of store.sessions) {
      turnsDone.update(session.id, !messageStore.finishedTurn(session.id) || threadWorking(session.id));
    }
  });

  // Snoozed threads that are due, or have something for you.
  let snoozeClock = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => { snoozeClock = Date.now(); }, 15_000);
    return () => clearInterval(timer);
  });
  $effect(() => { if (restored) endSnoozes(snoozeClock); });

  /** Refresh a session's automatic name: the provider's title when it has
   *  one, else a name from the first prompt. Main decides whether it changes
   *  and never replaces a name the user set. */
  async function autoNameSession(sessionId: string): Promise<void> {
    try {
      const name = await window.groveBench.autoNameSession(sessionId);
      if (name) store.updateDisplayName(sessionId, name);
    } catch { /* non-fatal — naming is best-effort */ }
  }

  /** Rename a placeholder branch (a conversation started without a branch
   *  name) from its task. Runs after the auto name so the title can help.
   *  Main does nothing for a branch that is already named, but for linked
   *  projects that don't have its name yet. */
  async function autoNameBranch(sessionId: string): Promise<void> {
    const session = store.sessions.find((s) => s.id === sessionId);
    const linked = !!session?.linkedRepos?.length;
    if (!session?.branch || !(isTempBranch(session.branch) || linked)) return;
    try {
      const named = await window.groveBench.autoNameBranch(sessionId);
      if (named) store.updateBranch(sessionId, named);
      if (linked) void linkedStore.refresh(sessionId);
    } catch { /* non-fatal — the placeholder stays and can be renamed by hand */ }
  }

  async function refreshAutoNames(sessionIds: string[]): Promise<void> {
    for (const id of sessionIds) await autoNameSession(id);
  }

  // Clear flash when switching to a session. Only on the switch: Mark as
  // Unread on the open thread keeps it unread until it is opened again.
  $effect(() => {
    const activeId = store.activeSessionId;
    if (activeId) {
      untrack(() => store.clearNeedsAttention(activeId));
    }
  });

  // Another thread, a draft or the landing in place of what was open: the
  // control that had the keyboard may have gone with it (Done, Undo, a card,
  // Ctrl+G from the message box). It goes to the thread's message box, or to
  // the landing's first thread. A sidebar row that opened a thread keeps it.
  let mainEl: HTMLElement;
  $effect(() => {
    void [store.activeSessionId, boardStore.open, draftStore.visible];
    // Starting up isn't a press: nothing had the keyboard.
    if (untrack(() => restored)) void followPlace();
  });
  // Two ticks: whatever closed the old place may know a better one (the
  // sidebar's next row), and takes one.
  async function followPlace() {
    await tick();
    await tick();
    if (modalOpen() || !letGoOfHidden()) return;
    if (store.activeSessionId) focusMessageBox();
    else focusInto(mainEl);
  }

  // Persist live session IDs so they reopen/resume on restart
  $effect(() => {
    if (restored && !store.openUnknown) {
      window.groveBench.setOpenTabs([...openTabs.map((s) => s.id), ...store.awayOpen]);
    }
  });

  // Persist the unread flags so they survive a restart
  $effect(() => {
    const ids = [...Object.keys(store.needsAttention), ...store.awayUnread];
    if (restored && !store.openUnknown) {
      window.groveBench.setUnreadSessions(ids);
    }
  });

  // Taskbar badge: sessions blocked on input or finished while unfocused.
  // A failed thread counts until it is looked at (it is unread), not for as
  // long as it stays failed, as it does under the sidebar's Needs you.
  // The tray's menu (close-to-tray.ts) gets the count whatever the badge
  // setting says.
  const attention = $derived(attentionCount(
    store.sessions,
    (s) => threadWaitsForYou(s.id),
    (s) => store.isUnread(s),
  ));
  let lastBadge = '';
  $effect(() => {
    const enabled = settingsStore.current.notifyTaskbarBadge;
    const count = enabled ? attention : 0;
    const key = `${count}/${attention}`;
    if (key === lastBadge) return;
    lastBadge = key;
    try {
      window.groveBench.setAttentionBadge(count, renderBadgeDataUrl(count), attention);
    } catch { /* badge is cosmetic */ }
  });

  const title = $derived(windowTitle(attention));
  $effect(() => { document.title = title; });

  // Sync analytics opt-in/out when setting changes (no restart needed).
  // Also fires app_launched once after consent has been resolved.
  let appLaunchedTracked = false;
  $effect(() => {
    const { analyticsEnabled, analyticsPrompted, crashReportsEnabled } = settingsStore.current;
    setAnalyticsEnabled(analyticsEnabled);
    setCrashReportsEnabled(crashReportsEnabled);
    if (analyticsEnabled && analyticsPrompted && !appLaunchedTracked) {
      trackEvent('app_launched');
      appLaunchedTracked = true;
    }
  });

  // Show analytics consent banner on first launch
  $effect(() => {
    if (!settingsStore.loading && !settingsStore.current.analyticsPrompted) {
      showAnalyticsConsent = true;
    }
  });

  function reopenLastClosedTab() {
    // Skip entries reopened since they were closed, or being deleted, so one
    // press always reopens something when anything is left to reopen.
    for (let id = store.popRecentlyClosed(); id; id = store.popRecentlyClosed()) {
      const session = store.sessions.find((s) => s.id === id);
      if (session?.status !== 'stopped' || store.deleting.has(id)) continue;
      // Setting it as active triggers the existing $effect that auto-resumes stopped sessions
      store.activeSessionId = id;
      return;
    }
  }

  /** Any key skips the wake-up scene, and still does its usual job. Runs in
   *  the capture phase: the chat under the scene may have focus and keep
   *  keys to itself. */
  function skipWakeScene() {
    if (wakeScene.current) wakeScene.end();
  }

  function handleGlobalKeydown(e: KeyboardEvent) {
    if (e.key === 'F6' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (!modalOpen()) cycleRegion(e.shiftKey ? -1 : 1);
      return;
    }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    // The key is always taken, but behind a dialog it does nothing: what it
    // opens or changes would be out of sight. A key that opened the dialog
    // still closes it, unless there is another one over it. It acts once a
    // press, however long it is held.
    const press = (action: () => void, ownDialogOpen = false) => {
      e.preventDefault();
      if (!e.repeat && modalCount() <= (ownDialogOpen ? 1 : 0)) action();
    };
    if (e.shiftKey) {
      if (matchesKey(e, 't')) press(() => void reopenLastClosedTab());
      else if (matchesKey(e, 'a')) press(() => agentMonitorStore.toggle(), agentMonitorStore.open);
      return;
    }
    if (matchesKey(e, 'r')) press(() => { store.finderOpen = !store.finderOpen; }, store.finderOpen);
    else if (matchesKey(e, 'k')) press(() => { commandPaletteStore.open = !commandPaletteStore.open; }, commandPaletteStore.open);
    else if (matchesKey(e, 'b')) press(() => bookmarkStore.toggleDrawer());
    else if (matchesKey(e, ',')) press(() => { settingsStore.panelOpen = !settingsStore.panelOpen; }, settingsStore.panelOpen);
    else if (matchesKey(e, 'g')) press(() => goHome());
    // In the project picked in the tiles, else the open thread's, as New does.
    else if (matchesKey(e, 'n')) press(() => draftStore.open(pickedProjectStore.path ?? store.activeSession?.repoPath ?? ''));
  }

  /** Alt+Left is -1, Alt+Right 1. Not on the number pad: there, Alt and
   *  digits type a character by its code. */
  function historyStep(e: KeyboardEvent): HistoryStep | null {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code.startsWith('Numpad')) return null;
    return e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : null;
  }

  /** Back and forward between threads. Not when what has the keyboard uses
   *  the keys itself: Preview for its page, the terminal for its shell. In
   *  the capture phase and stopped here, as other controls that move with the
   *  arrow keys (a Segmented, a panel's edge) don't look for Alt. */
  function handleHistoryKeydown(e: KeyboardEvent) {
    const step = historyStep(e);
    if (step === null) return;
    if (e.target instanceof Element && e.target.closest('.xterm, [data-preview-panel]')) return;
    e.preventDefault();
    e.stopPropagation();
    // One thread a press, however long it is held.
    if (!e.repeat && !modalOpen()) goInHistory(step);
  }

  // Sessions with a resume in flight (Set, not a single id, so resumes of
  // different sessions don't clobber each other's tracking).
  let resumingIds = new Set<string>();
  // How often each thread had been closed when its agent was last started
  // here (store.closeCount).
  let closesAtStart = new Map<string, number>();
  /** The user closed the thread after its agent was started: whatever that
   *  agent still reports is no news of an open thread. */
  const closedSinceStart = (id: string) => store.closeCount(id) > (closesAtStart.get(id) ?? 0);
  // Sessions whose last auto-resume failed. A failure here used to block the
  // tab's auto-resume permanently; instead we clear it when the user navigates
  // (back) to the tab, so a transient failure retries on explicit re-selection.
  let failedResumeIds = new Set<string>();
  // Resumed sessions whose agent hasn't connected yet (no status from main
  // since). One that stops first failed to start, so it counts as a failed
  // resume: resuming it again at once would fail the same way, in a loop.
  let connectingIds = new Set<string>();
  // Threads whose agent ended by itself while they were open and was started
  // again. Not again until a turn finishes or the thread is opened anew: an
  // agent that dies each time would be started over and over.
  let restartedIds = new Set<string>();
  // Open threads whose agent ended and wasn't started again. They show as
  // failed, with the chat still there: a message starts the agent (main), and
  // so does opening the thread again.
  let downIds = new Set<string>();
  // Main is closing every thread as Grove Bench quits: they stay open tabs,
  // and none starts its agent again.
  let appClosing = false;
  // Sleeping sessions with a wake in flight, so the effect below wakes each
  // once while its status catches up.
  let wakingIds = new Set<string>();
  let prevActiveResumeId: string | null = null;
  // Open threads whose agent is gone from Settings, with that agent. They
  // show as failed, with the chat and the message box, where another agent
  // can be picked.
  let goneAgents = new Map<string, string>();

  /** Resume a stopped session, deduped against in-flight and recently-failed
   *  resumes. Used by the active-session auto-resume effect and the
   *  wake-from-sleep handler (each only for the focused tab). */
  function resumeStoppedSession(session: { id: string; repoPath: string; status: string } | null | undefined) {
    if (!session || session.status !== 'stopped' || appClosing) return;
    const sessionId = session.id;
    // Closed while its agent was starting and opened again: started again
    // too. Main closes the first one, then starts this one.
    if ((resumingIds.has(sessionId) && !closedSinceStart(sessionId)) || failedResumeIds.has(sessionId)) return;
    const closes = store.closeCount(sessionId);
    const closed = () => store.closeCount(sessionId) !== closes;
    closesAtStart.set(sessionId, closes);
    resumingIds.add(sessionId);
    // Its agent is shown asleep, so the walk opens with it waking up.
    if (sessionId === store.activeSessionId) untrack(() => wakeScene.start(sessionId, 'stopped'));
    window.groveBench.resumeSession(sessionId, session.repoPath).then((result) => {
      if (closed()) return;
      store.updateStatus(result.id, 'running');
      store.clearDeferredResume(sessionId);
      connectingIds.add(sessionId);
      // Don't subscribe here — WorkspacePane handles history replay + subscription
      // on mount. Subscribing here would race with mount and cause isReady to be
      // set before history replay, resulting in an empty chat.
      failedResumeIds.delete(sessionId);
    }).catch((e: unknown) => {
      if (closed()) return;
      store.setError(errorMessage(e));
      failedResumeIds.add(sessionId);
      void agentsStore.load().then(() => {
        const thread = store.sessions.find((s) => s.id === sessionId);
        if (closed() || !thread?.agentType || thread.status !== 'stopped' || !agentsStore.loaded || agentsStore.get(thread.agentType)) return;
        goneAgents.set(sessionId, thread.agentType);
        downIds.add(sessionId);
        store.updateStatus(sessionId, 'error');
      });
    }).finally(() => {
      // Not when another start has taken over since.
      if (closesAtStart.get(sessionId) === closes) resumingIds.delete(sessionId);
    });
  }

  /** A thread's agent ended by itself (it crashed, or its process was
   *  killed): nobody closed the thread, so it stays open. With work cut off it
   *  is unread and says so; its messages have the error, which shows it as
   *  failed. An agent that was idle goes quietly. */
  function agentEnded(sessionId: string, connecting: boolean) {
    const cutOffWork = messageStore.takeEndedAtWork(sessionId);
    const active = sessionId === store.activeSessionId;
    // The open thread starts its agent again at once (the effect below), if
    // that hasn't just failed.
    if (active && !appClosing && (connecting || restartedIds.has(sessionId))) {
      downIds.add(sessionId);
      store.updateStatus(sessionId, 'error');
    } else {
      store.deferResume(sessionId);
      store.updateStatus(sessionId, 'stopped');
    }
    if (active) restartedIds.add(sessionId);
    messageStore.markSessionStopped(sessionId, { agentGone: true });
    if (!cutOffWork || appClosing) return;
    markNews(sessionId);
    notifyAgentEnded(sessionId);
  }

  $effect(() => {
    const session = store.activeSession;
    const activeId = session?.id ?? null;

    // The wake-up scene belongs to the open conversation. Untracked: the
    // scene starting below must not re-run this effect.
    untrack(() => {
      if (wakeScene.current && wakeScene.current.sessionId !== activeId) wakeScene.end();
    });

    // Treat navigating to a (different) session as explicit retry intent:
    // drop any prior failure so the resume below can be attempted again.
    if (activeId !== prevActiveResumeId) {
      prevActiveResumeId = activeId;
      if (activeId) {
        failedResumeIds.delete(activeId);
        restartedIds.delete(activeId);
        if (downIds.delete(activeId)) {
          untrack(() => {
            store.deferResume(activeId);
            store.updateStatus(activeId, 'stopped');
          });
          return;
        }
      }
    }

    // Another agent was picked for it: start that one.
    if (activeId && goneAgents.has(activeId) && goneAgents.get(activeId) !== session?.agentType) {
      goneAgents.delete(activeId);
      failedResumeIds.delete(activeId);
      downIds.delete(activeId);
      untrack(() => {
        store.deferResume(activeId);
        store.updateStatus(activeId, 'stopped');
      });
      return;
    }

    resumeStoppedSession(session);
    // A sleeping conversation wakes when opened. Main reports it 'running'
    // straight away and restarts its agent in the background; a prompt sent
    // meanwhile waits for it.
    if (session?.status === 'sleeping' && !wakingIds.has(session.id)) {
      const sessionId = session.id;
      wakingIds.add(sessionId);
      untrack(() => wakeScene.start(sessionId, 'sleeping'));
      window.groveBench.wakeSession(sessionId)
        .catch(() => { /* a send wakes it too */ })
        .finally(() => wakingIds.delete(sessionId));
    }
  });

  // A thread's changes are read again as it comes on screen, and its
  // PR status polls at the full rate for the conversation on screen and ones
  // seen recently; the rest slow down (see prStore.setViewing). Untracked: the
  // refreshes they start read store state that must not re-run this effect.
  $effect(() => {
    const activeId = store.activeSessionId;
    untrack(() => {
      prStore.setViewing(activeId);
      gitStatusStore.refreshShown(activeId);
    });
  });

  onMount(() => {
    const uninstallErrors = installRendererErrorHandlers(handleErrorReport);
    const uninstallTooltips = installTooltips();
    const unsubAppError = window.groveBench.onAppError(handleErrorReport);
    // Slow frames go to main's freeze log, so a reported freeze can be traced.
    const uninstallFreezeWatch = installFreezeWatch((report) => window.groveBench.reportFreeze(report));
    const stopWindowBack = window.groveBench.onWindowFocus(windowBack);
    const stopWindowLeft = window.groveBench.onWindowBlur(windowLeft);
    const stopFocusRefresh = gitStatusStore.refreshOnFocus(() => store.activeSessionId);

    // Git and agent checks run in the background and never block the app.
    // Credentials are asked for when the user starts a conversation.
    void prerequisitesStore.init();
    void settingsStore.load();
    void bookmarkStore.load();
    void groupStore.load();
    void todoStore.load();
    void pinStore.load();
    void snoozeStore.load();
    void followUpsStore.load();
    // Listens before the restore ends: main's scheduler starts after it.
    schedulesStore.init();
    void panelStore.load();
    void boardStore.load();
    memoryStore.init();
    previewStore.init();
    store.loadReposWhenReadable().then(() => restoreApp()).catch((e) => {
      console.error('Failed to restore the threads:', e);
    });
    window.addEventListener('keydown', handleGlobalKeydown);
    window.addEventListener('keydown', handleHistoryKeydown, true);
    window.addEventListener('keydown', skipWakeScene, true);

    // Watch every open session's PR (checks, reviews) — not just the focused
    // tab. Stopped sessions are excluded: their alerts have no agent to act,
    // and a pile of old worktrees shouldn't each spawn a gh poll per sweep.
    prStore.startGlobalPolling(() =>
      store.sessions.filter((s) => store.isOpenTab(s)).map((s) => s.id));
    // PRs asking you for a review, for the sidebar's Waiting for my review.
    reviewRequestsStore.start(() => store.repos);

    const unsub = window.groveBench.onSessionStatus((sessionId, status) => {
      if (status !== 'stopped' && closedSinceStart(sessionId)) return;
      const connecting = connectingIds.delete(sessionId);
      const before = store.sessions.find((s) => s.id === sessionId)?.status;
      // Closing or deleting a thread marks it stopped here before main does
      // it. One still live here wasn't closed: its agent ended by itself.
      if (status === 'stopped' && before !== undefined && before !== 'stopped') {
        agentEnded(sessionId, connecting);
        return;
      }
      const wasSleeping = before === 'sleeping';
      store.updateStatus(sessionId, status);
      downIds.delete(sessionId);
      // Waking keeps the conversation's turn state: the message that woke it
      // may already be running.
      if (status === 'running' && wasSleeping) return;
      if (status === 'running') {
        // SESSION_STATUS 'running' fires when system_init arrives on the main side.
        // Ensure the input unlocks even if system_init was missed due to a
        // subscribe/replay race. system_init will fill in model/tools info
        // when it arrives; this just guarantees the input is usable.
        messageStore.setIsReady(sessionId, true);
        // A prompt waiting on its reply (a new thread's first) keeps it
        // working, as system_init does: the agent starts on it now.
        if (!messageStore.isAwaitingResponse(sessionId)) messageStore.setIsRunning(sessionId, false);
      } else if (status === 'error') {
        messageStore.setIsReady(sessionId, true);
        messageStore.setIsRunning(sessionId, false);
        // Its agent didn't start: what is queued waits for the user, and a
        // new message goes first and tries again.
        messageStore.pauseQueue(sessionId);
        if (before !== undefined && before !== 'error') notifyOs('turn_complete', sessionId, "The agent couldn't start", { said: errorJustSaid(sessionId) });
      } else if (status === 'stopped') {
        messageStore.markSessionStopped(sessionId, { agentGone: true });
      }
    });

    // After system resume (laptop wake), keep every tab that was running before
    // sleep. The main process reports which sessions died during suspend
    // (their SDK query usually doesn't survive). Only the focused tab
    // reconnects now; the others stay in the Active list and reconnect when
    // the user focuses them, as at startup. (The focused session is also
    // covered by the auto-resume effect; resumingIds dedupes.)
    const unsubLinks = window.groveBench.onLinksChanged((sessionId, repos) => linkedStore.linksChanged(sessionId, repos));

    const unsubPower = window.groveBench.onPowerResume((resumeIds) => {
      for (const id of resumeIds) {
        const session = store.sessions.find((s) => s.id === id);
        if (!session || session.status === 'running') continue;
        // healthCheckAll already emits SESSION_STATUS 'stopped'; guard in case
        // that event hasn't been applied yet.
        if (session.status !== 'stopped') {
          store.updateStatus(id, 'stopped');
          messageStore.markSessionStopped(id, { agentGone: true });
        }
        if (id === store.activeSessionId) {
          resumeStoppedSession(store.sessions.find((s) => s.id === id));
        } else {
          store.deferResume(id);
        }
      }
    });

    const unsubClosing = window.groveBench.onAppClosing(() => { appClosing = true; });

    // Clicking an OS notification jumps to the session it was about. (The
    // activeSessionId effect above clears its needs-attention flash.)
    const unsubFocus = window.groveBench.onFocusSession((sessionId) => {
      if (store.sessions.find((s) => s.id === sessionId)) {
        store.activeSessionId = sessionId;
        // They would cover it. Settings save themselves as they close.
        if (!typedInSettings()) settingsStore.panelOpen = false;
        helpStore.close();
      }
    });

    // A reconnect main ran in the background (a sign-in or Refresh in
    // another thread) changed this thread's MCP servers.
    const unsubMcp = window.groveBench.onMcpStatus((sessionId, servers) => {
      // Not for a thread closed or deleted meanwhile.
      if (store.sessions.some((s) => s.id === sessionId)) messageStore.updateMcpServers(sessionId, servers);
    });
    // Main learned more of what a thread's agent has (its report, or what
    // it listed as it started).
    const unsubSystemInfo = window.groveBench.onSystemInfo((sessionId, info) => {
      if (store.sessions.some((s) => s.id === sessionId)) messageStore.setSystemInfo(sessionId, info);
    });

    // Put idle conversations to sleep to free their agent processes.
    const stopIdleManager = startIdleManager();

    return () => {
      unsub();
      unsubLinks();
      unsubPower();
      unsubClosing();
      unsubFocus();
      unsubMcp();
      unsubSystemInfo();
      unsubAppError();
      uninstallErrors();
      uninstallTooltips();
      uninstallFreezeWatch();
      stopFocusRefresh();
      stopWindowBack();
      stopWindowLeft();
      stopIdleManager();
      reviewRequestsStore.stop();
      window.removeEventListener('keydown', handleGlobalKeydown);
      window.removeEventListener('keydown', handleHistoryKeydown, true);
      window.removeEventListener('keydown', skipWakeScene, true);
    };
  });

</script>

<!-- The walk's caption over a live thread whose history is still loading:
     its agent may well be up already, so not "Starting agent". -->
{#snippet threadLoading()}
  <p class="text-sm mt-4 text-muted-foreground">Loading thread...</p>
{/snippet}

{#snippet crashed(what: string, error: unknown, reset: () => void)}
  <div class="flex-1 h-full flex items-center justify-center p-6 text-center">
    <Notice tone="danger" title="{what} hit an error." class="max-w-md text-left">
      {#snippet actions()}
        <Button size="xs" onclick={reset}>Reload view</Button>
      {/snippet}
      <p class="break-words">{error instanceof Error ? error.message : String(error)}</p>
    </Notice>
  </div>
{/snippet}

<div class="flex flex-col h-screen bg-background text-foreground font-mono">
<TitleBar />
<div class="sr-only" aria-live="polite" data-testid="announcer">
  {#each announcer.lines as line (line.id)}<p>{line.text}</p>{/each}
</div>
<div class="flex flex-1 min-h-0">
  <svelte:boundary onerror={sidebarError}>
    <Sidebar />
    {#snippet failed(error, reset)}
      {@render crashed('The sidebar', error, reset)}
    {/snippet}
  </svelte:boundary>

  <!-- relative: DraftUndoToast centres on this pane, not the window. -->
  <main class="relative flex-1 flex flex-col min-w-0 min-h-0" data-region bind:this={mainEl}>
    {#if boardStore.open}
      <svelte:boundary onerror={(e) => console.error('Board crashed:', e)}>
        {#await loadBoardPane() then BoardPane}
          <BoardPane />
        {:catch error}
          <Notice tone="danger" class="m-3">
            <p>Couldn't load the board ({errorMessage(error)}). Restart Grove Bench to try again; if that doesn't help, reinstall it.</p>
          </Notice>
        {/await}
        {#snippet failed(error: unknown, reset: () => void)}
          {@render crashed('The board', error, reset)}
        {/snippet}
      </svelte:boundary>
    {:else if draftStore.visible}
      <svelte:boundary onerror={(e) => console.error('Draft pane crashed:', e)}>
        <DraftPane />
        {#snippet failed(error, reset)}
          {@render crashed('The new thread', error, reset)}
        {/snippet}
      </svelte:boundary>
    {:else if store.sessions.length === 0}
      <div class="pixel-bg flex-1 flex items-center justify-center text-muted-foreground relative overflow-hidden">
        {#each Array(20) as _, i (i)}
          <span
            class="blue-pixel absolute"
            style="width:4px;height:4px;top:{Math.round((8+(((i*37+13)*7)%84))/100*800/6)*6}px;left:{Math.round((5+(((i*53+7)*11)%90))/100*1400/6)*6}px;animation-delay:{(i*1.3)%6}s;"
          ></span>
        {/each}
        {#if settingsStore.current.groveCharacters}
          <GroveEmptyState variant="empty" />
        {:else}
          <div class="text-center relative z-10 flex flex-col items-center">
            <FirstSteps />
          </div>
        {/if}
      </div>
    {:else if !store.activeSessionId && settingsStore.current.groveMap && store.openConversations.length > 0}
      <svelte:boundary onerror={(e) => console.error('Grove map crashed:', e)}>
        {#await loadGroveMap() then GroveMap}
          <GroveMap />
        {:catch error}
          <Notice tone="danger" class="m-3">
            <p>Couldn't load the grove map ({errorMessage(error)}). Restart Grove Bench to try again; if that doesn't help, reinstall it.</p>
          </Notice>
        {/await}
        {#snippet failed(error: unknown, reset: () => void)}
          {@render crashed('The grove map', error, reset)}
        {/snippet}
      </svelte:boundary>
    {:else if !store.activeSessionId}
      <div class="pixel-bg flex-1 flex items-center justify-center text-muted-foreground relative overflow-hidden">
        {#each Array(20) as _, i (i)}
          <span
            class="blue-pixel absolute"
            style="width:4px;height:4px;top:{Math.round((8+(((i*37+13)*7)%84))/100*800/6)*6}px;left:{Math.round((5+(((i*53+7)*11)%90))/100*1400/6)*6}px;animation-delay:{(i*1.3)%6}s;"
          ></span>
        {/each}
        {#if settingsStore.current.groveCharacters}
          <GroveEmptyState variant="pick" />
        {:else}
          <div class="text-center relative z-10">
            <p class="text-sm">Select a thread from the sidebar.</p>
          </div>
        {/if}
      </div>
    {/if}
    {#if store.sessions.length > 0}
      <!-- Keep all live panes mounted, show only the active one. They stay
           mounted under the draft and the landing too (all hidden), so their
           terminals, scroll and half-typed prompts survive a trip there. -->
      {#each store.sessions as session (session.id)}
        {@const live = isLive(session)}
        {@const scene = wakeScene.for(session.id)}
        {@const loading = live && !messageStore.isHistoryLoaded(session.id)}
        <!-- Only the history keeps it covered (not a reconnect or a wake). -->
        {@const historyOnly = loading && !scene}
        <!-- A new conversation's chat shows its own walk (OutputPanel) from
             the start, so the loading walk would only cut in on it. -->
        {@const arriving = settingsStore.current.groveCharacters && arrivalScene.for(session.id) !== null}
        <div class="flex-1 min-h-0 relative" class:hidden={store.activeSessionId !== session.id}>
          {#if live}
            <!-- A render/effect error in one session's pane must not take the
                 whole window down; show a reload affordance for that pane only. -->
            <svelte:boundary onerror={paneError(session.id)}>
              <WorkspacePane sessionId={session.id} />
              {#snippet failed(error, reset)}
                {@render crashed('This thread view', error, reset)}
              {/snippet}
            </svelte:boundary>
          {/if}
          <!-- The walk: while a stopped conversation reconnects, and over the
               chat (kept mounted underneath) while its history loads or the
               wake-up scene plays. -->
          {#if !live || scene || (loading && !arriving)}
            <!-- Opaque here, not on .pixel-bg, whose background shorthand wins over utilities. -->
            <div class={live ? 'absolute inset-0 z-20 bg-background' : 'h-full'}>
            <div class="pixel-bg flex items-center justify-center h-full text-muted-foreground relative overflow-hidden">
              {#each Array(20) as _, i (i)}
                <span
                  class="blue-pixel absolute"
                  style="width:4px;height:4px;top:{Math.round((8+(((i*37+13)*7)%84))/100*800/6)*6}px;left:{Math.round((5+(((i*53+7)*11)%90))/100*1400/6)*6}px;animation-delay:{(i*1.3)%6}s;"
                ></span>
              {/each}
              {#if settingsStore.current.groveCharacters}
                <!-- Only the open conversation's walk is drawn; hidden panes skip it. -->
                {#if store.activeSessionId === session.id}
                  <GroveWalk seed={session.id} projectColor={sessionRepoColor(session.id)} spriteState={sessionSpriteState(session)} wake={scene} caption={historyOnly ? threadLoading : undefined} />
                {/if}
                {#if scene}
                  <button type="button" class="absolute inset-0 z-30 cursor-default" aria-label="Skip the wake-up" onclick={() => wakeScene.end()}></button>
                {/if}
              {:else}
                <Pulse class="size-4 relative z-10" />
                <span class="ml-3 text-sm relative z-10">{historyOnly ? 'Loading thread...' : 'Starting agent...'}</span>
              {/if}
            </div>
            </div>
          {/if}
        </div>
      {/each}
    {/if}
    <DraftUndoToast />
  </main>
  <!-- Bookmarks, docked here when no thread shows (the draft, the landing, a
       thread still reconnecting). In a thread it docks in the thread's pane,
       above its bottom bar. -->
  <SideDock shared={!threadPaneShown} room={dockRoom} />
</div>
<AnalyticsConsent visible={showAnalyticsConsent} />
</div>

{#if store.finderOpen}
  {#await loadSessionFinder() then SessionFinder}
    <SessionFinder onclose={() => store.finderOpen = false} />
  {/await}
{/if}

{#if commandPaletteStore.open}
  {#await loadCommandPalette() then CommandPalette}
    <CommandPalette onclose={() => commandPaletteStore.open = false} />
  {/await}
{/if}

{#if followUpsStore.addingIn}
  {#await loadFollowUpDialog() then FollowUpDialog}
    <FollowUpDialog />
  {/await}
{/if}

{#if addProjectStore.view}
  {#await loadAddProjectDialog() then AddProjectDialog}
    <AddProjectDialog />
  {/await}
{/if}

{#if movedProjectStore.ask}
  {#await loadMovedProjectDialog() then MovedProjectDialog}
    <MovedProjectDialog />
  {/await}
{/if}

{#if backgroundAgentStore.ask}
  {#await loadBackgroundAgentDialog() then BackgroundAgentDialog}
    <BackgroundAgentDialog />
  {/await}
{/if}

<!-- Add a project to a thread, from its header or its row's menu. -->
{#if linkedStore.linkDialogFor}
  {@const linkFor = linkedStore.linkDialogFor}
  {#await loadLinkProjectDialog() then LinkProjectDialog}
    <LinkProjectDialog sessionId={linkFor} />
  {/await}
{/if}

{#if diskSpaceStore.open}
  {#await loadDiskSpaceDialog() then DiskSpaceDialog}
    <DiskSpaceDialog />
  {/await}
{/if}

{#if appLogStore.open}
  {#await loadAppLogDialog() then AppLogDialog}
    <AppLogDialog />
  {/await}
{/if}

{#if usageReportStore.open}
  {#await loadUsageDialog() then UsageDialog}
    <UsageDialog />
  {/await}
{/if}

<!-- Opened from the title bar's activity counts, or Ctrl+Shift+A. -->
{#if agentMonitorStore.open || agentMonitorOpened}
  {#await loadAgentMonitor() then AgentMonitorDialog}
    <AgentMonitorDialog />
  {/await}
{/if}

<!-- Opened from Skills in the sidebar or a thread's ⋯ menu, or a project's clock in the sidebar.
     Mounted once opened, so its slide-out and slide-in both play. -->
{#if skillsPanelStore.open || skillsPanelOpened}
  {#await loadSkillsPanel() then SkillsPanel}
    <SkillsPanel />
  {/await}
{/if}

<ErrorToast bind:height={errorToastHeight} />
<!-- Toasts share one stack above the message box, so two at once sit one
     above the other instead of on top of each other. An error is apart, as it
     sits above dialogs too: the stack makes room for it. More than the window
     has room for under its title bar scroll. The padding keeps their shadows
     in the part that scrolls, and adds nothing to the stack's own size. -->
<div style:margin-bottom={errorRoom ? `${errorRoom}px` : null} class="fixed bottom-24 right-4 z-50 max-w-md pointer-events-none" data-region data-notice>
  <div style:max-height="calc(100vh - 7rem - {errorRoom}px)" class="-m-4 flex flex-col items-end gap-2 overflow-x-hidden overflow-y-auto p-4 *:shrink-0 *:pointer-events-auto">
    <PlanUsageToast />
    <MemoryToast />
    <CleanupToast />
    <AddProjectToast />
    <TrashedThreadsToast />
    <SettingsLeftOutToast />
    <SaveTroubleToast />
    <DoneToast />
    <BackgroundStartToast />
    <CutOffToast
      threads={cutOffToastThreads}
      onContinueAll={continueAllCutOffs}
      onShow={() => { const first = cutOffToastThreads[0]; if (first) store.activeSessionId = first.id; }}
      onClose={() => { cutOffToastClosed = true; }}
    />
  </div>
</div>

<SpellcheckMenu />
