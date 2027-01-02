<script lang="ts">
  import { store } from '../stores/sessions.svelte.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { terminalStore } from '../stores/terminal.svelte.js';
  import { bookmarkStore } from '../stores/bookmarks.svelte.js';
  import { followUpsStore } from '../stores/followUps.svelte.js';
  import { trackEvent } from '../lib/analytics.js';
  import { getRepoColor } from '../lib/repo-colors.js';
  import { addProjectStore } from '../stores/addProject.svelte.js';
  import { backgroundAgentRunning } from '../lib/thread-working.js';
  import { backgroundShells, describeShells } from '../lib/background-shells.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { groupStore } from '../stores/groups.svelte.js';
  import { todoStore } from '../stores/todo.svelte.js';
  import { pinStore } from '../stores/pins.svelte.js';
  import { snoozeStore } from '../stores/snooze.svelte.js';
  import { formatSnoozeTime } from '../lib/snooze.js';
  import SnoozeDialog from './SnoozeDialog.svelte';
  import PinIcon from '@lucide/svelte/icons/pin';
  import ArchiveIcon from '@lucide/svelte/icons/archive';
  import AlarmClockIcon from '@lucide/svelte/icons/alarm-clock';
  import { diskSpaceStore } from '../stores/diskSpace.svelte.js';
  import { cleanupStore } from '../stores/cleanup.svelte.js';
  import { nextThread } from '../lib/next-thread.js';
  import { threadActionsStore, type ThreadAction, type ThreadBefore } from '../stores/threadActions.svelte.js';
  import { skillsPanelStore } from '../stores/skillsPanel.svelte.js';
  import WandSparklesIcon from '@lucide/svelte/icons/wand-sparkles';
  import ListTodoIcon from '@lucide/svelte/icons/list-todo';
  import FolderIcon from '@lucide/svelte/icons/folder';
  import FolderPlusIcon from '@lucide/svelte/icons/folder-plus';
  import LayersIcon from '@lucide/svelte/icons/layers';
  import { menuItem } from '$lib/components/ui/menu/index.js';
  import TerminalIcon from '@lucide/svelte/icons/terminal';
  import Link2Icon from '@lucide/svelte/icons/link-2';
  import { linkedStore, linkUnread, linkBranchUnread } from '../stores/linked.svelte.js';
  import BookmarkIcon from '@lucide/svelte/icons/bookmark';
  import NotebookTextIcon from '@lucide/svelte/icons/notebook-text';
  import SearchIcon from '@lucide/svelte/icons/search';
  import PlusIcon from '@lucide/svelte/icons/plus';
  import SquareKanbanIcon from '@lucide/svelte/icons/square-kanban';
  import { boardStore } from '../stores/board.svelte.js';
  import CheckIcon from '@lucide/svelte/icons/check';
  import XIcon from '@lucide/svelte/icons/x';
  import MinusIcon from '@lucide/svelte/icons/minus';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import ViewBar from './ViewBar.svelte';
  import ProjectTiles from './ProjectTiles.svelte';
  import { pickedProjectStore } from '../stores/pickedProject.svelte.js';
  import SidebarViewHeading from './SidebarViewHeading.svelte';
  import type { ViewFilter } from '../../shared/sidebar-views.js';
  import GroupNameDialog from './GroupNameDialog.svelte';
  import ReviewRequests from './ReviewRequests.svelte';
  import { sidebarViewsStore, sessionSortFor, threadFacts, viewContext, viewStatus } from '../stores/sidebarViews.svelte.js';
  import { fieldValues, layoutView, matchesView, type ThreadFacts, type ViewGroup, type ViewLayout } from '../lib/thread-views.js';
  import TodoMark from './TodoMark.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { projectSettingsStore } from '../stores/projectSettings.svelte.js';
  import { resolveBaseBranch } from '../lib/base-branch.js';
  import { NoBaseBranch, unmergedCommits, withoutMerged, type UnmergedCommits } from '../lib/unmerged-commits.js';
  import { unsavedFileCount } from '../lib/unsaved-files.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { lazyComponent } from '../lib/lazy-component.js';
  import { memoryStore } from '../stores/memory.svelte.js';
  import ContextMenu from './ContextMenu.svelte';
  import { formatAge } from '../../shared/format-age.js';
  import { triageForSprite, triageCounts, matchesTriageFilter, TRIAGE_FILTERS, TRIAGE_FILTER_LABELS, type TriageFilter, type TriageEntry } from '../lib/session-triage.js';
  import type { SessionSubtitle } from '../lib/session-subtitle.js';
  import { threadSubtitle as rowSubtitle, SUBTITLE_TONE_CLASS } from '../lib/thread-subtitle.js';
  import { THREAD_DRAG_TYPE } from '../lib/prompt-references.js';
  import { threadLabel as sessionRowLabel } from '../lib/thread-label.js';
  import { sessionPreviewStore } from '../stores/sessionPreviews.svelte.js';
  import { goalStore } from '../stores/goals.svelte.js';
  import { prStateFlag, isPrMerged } from '../lib/pr-state.js';
  import { prStore, type BranchShip } from '../stores/pr.svelte.js';
  import type { ShipStage } from '../lib/ship-track.js';
  import ShipIcon from './ShipIcon.svelte';
  import { forgetConversation } from '$lib/forget-conversation.js';
  import { sessionSpriteState, threadWaitsForYou } from '../lib/session-sprite-state.js';
  import AgentSprite from './AgentSprite.svelte';
  import StatusDot from './StatusDot.svelte';
  import { mapLimit } from '../lib/map-limit.js';
  import PanelToggle from './PanelToggle.svelte';
  import { panelStore } from '../stores/panels.svelte.js';
  import type { LinkedProjectStatus, SessionStatus, PrInfo } from '../../shared/types.js';
  import { limitedQueue } from '../lib/limited-queue.js';
  import { nameList } from '../lib/name-list.js';
  import { navFollow, navStep, numberedRows, type NavItem } from '../lib/thread-list-nav.js';
  import { focusLost, focusMessageBox, keepFocus } from '../lib/return-focus.js';
  import { modalOpen, parseThreadShortcut } from '../lib/keyboard-shortcuts.js';
  import { watchHeldCtrl } from '../lib/held-ctrl.js';
  import { resizeByKey } from '../lib/resize-keys.js';
  import { stripIpcErrorPrefix } from '../lib/mcp-errors.js';
  import { forgetGoneThreads } from '../lib/forget-gone-threads.js';
  import { splitSkillLine } from '../../shared/skill-line.js';
  import { deriveSessionName } from '../../shared/session-name.js';
  import { onMount, untrack, tick } from 'svelte';
  import { errorMessage } from '../../shared/error-message.js';
  import { NOT_ON_GITHUB } from '../../shared/github-links.js';

  /** The draft's row: its first line, or for a skill run the name the
   *  thread will get ("triage: Fix the login bug"), not the line every one
   *  starts with. */
  function draftTitle(text: string): string {
    const trimmed = text.trim();
    if (!trimmed) return 'New thread';
    return (splitSkillLine(trimmed) && deriveSessionName(trimmed)) || trimmed.split('\n')[0];
  }

  // User-resizable sidebar width (px), persisted via app-state.
  const SIDEBAR_MIN = 240;
  const SIDEBAR_MAX = 480;
  const SIDEBAR_DEFAULT = 300;
  // Below this width the first three filter chips' labels no longer fit on
  // one line, so the chips show just their dot and count. Idle wraps onto a
  // second line until the sidebar is about 336px wide, and To do after it.
  const SIDEBAR_COMPACT_BELOW = 280;
  let sidebarWidth = $state(SIDEBAR_DEFAULT);
  let compact = $derived(sidebarWidth < SIDEBAR_COMPACT_BELOW);
  // Below this the foot has no room for both counts in words, so with some
  // threads snoozed they are an icon and a number each.
  const FOOT_COMPACT_BELOW = 320;
  let resizing = $state(false);
  // Folded down to a rail: the open conversations' status marks and the
  // footer's buttons. The full sidebar stays mounted (hidden) so its scroll
  // position and filters are still there when it opens again.
  const RAIL_WIDTH = 48;
  // The board gets the width too: it lists the same threads, laid out wide.
  let onBoard = $derived(settingsStore.current.boardView && boardStore.open);
  let collapsed = $derived(onBoard || panelStore.isCollapsed('sidebar'));

  /** The saved order has been read, so following the view can't be
   *  written over by the read. */
  let sortLoaded = $state(false);

  onMount(async () => {
    let savedWidth: number | null;
    // The views (and which headings are folded) are read here, before the
    // list has anything to save.
    void sidebarViewsStore.load();
    // Session ordering (name/age, asc/desc) lives in the store: the rail and
    // the landing list open threads in it. It follows the view in use.
    [store.sessionSort, savedWidth] = await Promise.all([
      window.groveBench.getSessionSort(),
      window.groveBench.getSidebarWidth(),
    ]);
    sortLoaded = true;
    if (savedWidth != null) {
      sidebarWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, savedWidth));
    }
  });

  function startResize(e: PointerEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    resizing = true;
    const onMove = (ev: PointerEvent) => {
      sidebarWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, startWidth + (ev.clientX - startX)));
    };
    const onUp = () => {
      resizing = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.groveBench.setSidebarWidth(sidebarWidth);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function resizeKeydown(e: KeyboardEvent) {
    const next = resizeByKey(e.key, sidebarWidth, { min: SIDEBAR_MIN, max: SIDEBAR_MAX, edge: 'right' });
    if (next === null) return;
    e.preventDefault();
    sidebarWidth = next;
    window.groveBench.setSidebarWidth(next);
  }

  // Fetch conversation previews for sessions whose messages aren't loaded in the
  // renderer (stopped sessions), so their rows still show what the agent was about.
  $effect(() => {
    const unloaded = store.sessions
      .filter((s) => messageStore.getMessages(s.id).length === 0)
      .map((s) => s.id);
    if (unloaded.length > 0) void sessionPreviewStore.ensure(unloaded);
  });

  // Goals for the rows' tooltips, while goals are on: one call for every
  // thread not read yet.
  $effect(() => {
    if (!settingsStore.current.showConversationGoal) return;
    const ids = store.sessions.map((s) => s.id);
    untrack(() => { void goalStore.loadMany(ids); });
  });

  /** A row's tooltip: its name, its goal (while goals are on and the
   *  thread's goal bar isn't hidden), the line under the row, then the
   *  shells and monitors its agent left running (describeShells' tooltip). */
  function rowTitle(sessionId: string, name: string, subtitle: SessionSubtitle | null, shellsTooltip: string | undefined): string {
    const lines = [name];
    const goal = goalStore.get(sessionId);
    if (settingsStore.current.showConversationGoal && goal.text && !goal.hidden) lines.push(`Goal: ${goal.text}`);
    if (subtitle) lines.push(subtitle.text);
    if (shellsTooltip) lines.push(shellsTooltip);
    return lines.join('\n');
  }

  let contextMenu = $state<{ x: number; y: number; sessionId: string } | null>(null);

  function openContextMenu(e: MouseEvent, sessionId: string) {
    e.preventDefault();
    contextMenu = { x: e.clientX, y: e.clientY, sessionId };
  }

  type MenuItem = ThreadAction;
  // The same actions in the open thread's own menu (ThreadHeader).
  onMount(() => threadActionsStore.provide({ items: getContextMenuItems, finish: finishThread, open: (id) => openFromKeyboard(id, true) }));

  function getContextMenuItems(sessionId: string): MenuItem[] {
    const session = store.sessions.find(s => s.id === sessionId);
    if (!session) return [];
    const followUp = followUpMenuItems(session);
    const items: MenuItem[] = [
      ...followUp,
      { label: 'Rename', icon: 'rename', action: () => startRename(sessionId, sessionLabel(session)), separator: followUp.length > 0 },
      { label: 'Open Folder', icon: 'folder', action: () => void window.groveBench.openSessionFolder(sessionId) },
      { label: 'Export Thread…', icon: 'export', action: () => void exportThread(sessionId) },
    ];
    // Another project to work in, through a worktree of its own.
    if (linkedStore.linkableFor(sessionId).length > 0) {
      const whyNot = linkedStore.whyNotLink(sessionId);
      items.push({ label: 'Add a Project…', icon: 'link', action: () => linkedStore.openLinkDialog(sessionId), ...(whyNot ? { disabled: true, title: whyNot } : {}) });
    }
    // Close Conversation stops a live session (it was called Stop, then Mark
    // Completed) but keeps it resumable from Ctrl+R; not shown for
    // already-stopped ones. For an open tab still waiting to reconnect it
    // just closes the tab.
    if (store.isOpenTab(session)) {
      items.push({ label: 'Close Thread', icon: 'close', action: () => requestClose([sessionId]) });
    }
    items.push(...groupMenuItems(sessionId));
    items.push({ label: 'Delete Thread', icon: 'destroy', action: () => requestDestroy(sessionId), variant: 'destructive', separator: true });
    return items;
  }

  /** Pin, and what is for coming back to a thread. To do stays until it is cleared;
   *  unread goes when the thread is next opened (marking the open thread
   *  unread keeps it so until then). */
  function followUpMenuItems(session: (typeof store.sessions)[number]): MenuItem[] {
    const sessionId = session.id;
    const items: MenuItem[] = [];
    // Until each is read, changing it could write over what was saved.
    if (pinStore.ready) {
      items.push(pinStore.has(sessionId)
        ? { label: 'Unpin', icon: 'pin', action: () => pinStore.set(sessionId, false) }
        : { label: 'Pin to Top', icon: 'pin', action: () => pinStore.set(sessionId, true) });
    }
    if (snoozeStore.has(sessionId)) {
      items.push({ label: 'End Snooze', icon: 'snooze', action: () => snoozeStore.end(sessionId) });
    } else if (snoozeStore.ready && ['idle', 'working', 'unread'].includes(viewStatus(session))) {
      // Not one that waits for you or failed, which would come straight back.
      items.push({ label: 'Snooze…', icon: 'snooze', action: () => { snoozeStore.request = sessionId; } });
    }
    if (todoStore.ready) {
      items.push(todoStore.has(sessionId)
        ? { label: 'Clear To Do', icon: 'todo', action: () => todoStore.set(sessionId, false) }
        : { label: 'Mark as To Do', icon: 'todo', action: () => todoStore.set(sessionId, true) });
    }
    if (store.isUnread(session)) {
      items.push({ label: 'Mark as Read', icon: 'read', action: () => store.clearNeedsAttention(sessionId) });
    } else if (session.status !== 'error' && store.isOpenTab(session)) {
      // Not on a red thread, which stays red, nor a closed one, which counts
      // as dealt with. A working or waiting one shows it once that's over.
      items.push({ label: 'Mark as Unread', icon: 'unread', action: () => store.markNeedsAttention(sessionId) });
    }
    return items;
  }

  /** Save the thread to a file (main asks where, and Markdown or JSON). */
  async function exportThread(sessionId: string) {
    try {
      await window.groveBench.exportThread(sessionId);
    } catch (e) {
      store.setError(`Couldn't export the thread: ${stripIpcErrorPrefix(e instanceof Error ? e.message : String(e))}`);
    }
  }

  /** Group actions for a conversation: leave its group, join another, or
   *  start a new one with it. */
  function groupMenuItems(sessionId: string): MenuItem[] {
    // Until the saved groups are read, changing them could write over them.
    if (!groupStore.ready) return [];
    const current = groupStore.groupOf(sessionId);
    const items: MenuItem[] = [];
    if (current) {
      items.push({ label: `Remove from ${current.name}`, icon: 'ungroup', action: () => groupStore.remove(sessionId) });
    }
    for (const g of groupStore.groups) {
      if (g.id === current?.id) continue;
      items.push({ label: `${current ? 'Move' : 'Add'} to ${g.name}`, icon: 'add', action: () => groupStore.add(g.id, sessionId) });
    }
    items.push({ label: 'New Group…', icon: 'add', action: () => { groupStore.nameRequest = { kind: 'new', sessionId }; } });
    items[0].separator = true;
    return items;
  }

  // Settings and Memory load when first opened, then stay mounted.
  const loadSettingsPanel = lazyComponent(() => import('./SettingsPanel.svelte'));
  const loadMemoryPanel = lazyComponent(() => import('./MemoryPanel.svelte'));
  const loadViewDisplay = lazyComponent(() => import('./SidebarViewDisplay.svelte'));
  let settingsOpened = $state(false);
  let memoryOpened = $state(false);
  $effect(() => { if (settingsStore.panelOpen) settingsOpened = true; });
  $effect(() => { if (memoryStore.panelOpen) memoryOpened = true; });
  let confirmDestroyId = $state<string | null>(null);
  let destroying = $derived(store.deleting);
  let confirmRemoveRepo = $state<string | null>(null);
  let deleteBranchOnDestroy = $state(false);
  let renamingSessionId = $state<string | null>(null);
  let renameValue = $state('');
  let renameError = $state<string | null>(null);

  // ─── Bulk session clean-up ───
  let showCleanup = $state(false);
  let cleanupDays = $state('14');
  let cleanupSelection = $state<Record<string, boolean>>({});
  let cleanupDeleteBranches = $state(false);
  let confirmCleanup = $state(false);
  /** A removal run is under way (cleanupStore): it carries on with the
   *  dialog closed, and the dialog shows its progress when opened. */
  const cleaningUp = $derived(cleanupStore.running);
  /** Share of the run's threads finished with, for its progress bar. */
  const cleanupProgressPct = $derived(cleanupStore.total ? Math.round((cleanupStore.settled / cleanupStore.total) * 100) : 0);
  const cleanupDayPresets = [7, 14, 30, 90];

  /** Checks run at most this many at once per kind (git status, gh), so a
   *  long candidate list doesn't spawn a process per row in one burst (the
   *  status bar's PR poll is sequential for the same reason). Each git status
   *  check itself runs a few git commands. */
  const CLEANUP_CONCURRENCY = 3;

  /** sessionId → has uncommitted changes in its worktree (or its status
   *  couldn't be read, so it may have). Absent = still checking. */
  let cleanupDirty = $state<Record<string, boolean>>({});
  /** sessionId → true when git couldn't read its status. */
  let cleanupStatusUnknown = $state<Record<string, boolean>>({});
  /** sessionId → commits on no branch, in its worktree and its linked
   *  projects': they go with it, so it is kept back as a dirty one is. */
  let cleanupLoose = $state<Record<string, number>>({});
  /** The same for commits and stashes only their submodules, or other
   *  repositories inside them, have. */
  let cleanupSubmodule = $state<Record<string, number>>({});
  /** sessionId → ignored files copied from its projects (.env) that differ
   *  from theirs now. They keep it back as changes do. `only`: it has no others. */
  let cleanupCopies = $state<Record<string, { files: string[]; only: boolean }>>({});
  /** And every ignored file and folder that goes with it. */
  let cleanupIgnored = $state<Record<string, string[]>>({});
  const cleanupHasCommits = (id: string) => !!cleanupLoose[id] || !!cleanupSubmodule[id];
  /** sessionId → the session's primary PR (list head: open before merged or
   *  closed, newest first), null when it has none, 'unknown' when gh couldn't
   *  answer (offline, not logged in). Absent = still checking, or gh isn't
   *  available at all. */
  let cleanupPr = $state<Record<string, PrInfo | null | 'unknown'>>({});
  /** sessionId → how many commits its branch has that its base branch
   *  doesn't, with that base; null when git couldn't tell. Checked only
   *  once "Also delete their branches" is ticked: main force-deletes the
   *  branches Grove made, so those commits go with them unless pushed (the
   *  Delete dialog warns the same). Absent = not checked, or still checking. */
  /** `linked`: commits on its linked projects' branches that their default
   *  branches don't have, which go too when Grove made those branches. */
  let cleanupUnmerged = $state<Record<string, { count: number; base: string; linked: number; mergedHeads: string[] } | null>>({});
  /** Candidates whose checks have started this dialog session (not reactive:
   *  read inside the effect without becoming a dependency). */
  const cleanupCheckedIds = new Set<string>();
  /** Same, for the commits check. */
  const cleanupCommitsCheckedIds = new Set<string>();
  /** Bumped each time the dialog opens so results from a previous open are dropped. */
  let cleanupGeneration = 0;
  /** Shared by every run of the check effect, so editing the cutoff queues
   *  more rows instead of starting more processes. Separate queues, so a
   *  slow gh never holds up the uncommitted-changes checks. */
  const cleanupStatusQueue = limitedQueue(CLEANUP_CONCURRENCY);
  const cleanupPrQueue = limitedQueue(CLEANUP_CONCURRENCY);
  const cleanupCommitsQueue = limitedQueue(CLEANUP_CONCURRENCY);
  // Closing the dialog drops the checks not started; opening it starts over.
  $effect(() => {
    if (showCleanup) return;
    cleanupStatusQueue.clear();
    cleanupPrQueue.clear();
    cleanupCommitsQueue.clear();
  });

  /** Days from the field, or null while it's empty or not a number (a
   *  number input binds null when cleared, which would otherwise read as 0
   *  days and list every stopped conversation). */
  const cleanupDaysNum = $derived.by(() => {
    const raw = cleanupDays as unknown;
    if (raw === null || raw === undefined || String(raw).trim() === '') return null;
    const n = Math.floor(Number(raw));
    return Number.isFinite(n) ? Math.max(0, n) : null;
  });
  const cleanupCandidates = $derived(cleanupDaysNum === null ? [] : store.stoppedSessionsOlderThan(cleanupDaysNum));
  /** The preset the field matches, for the preset picker ('' when none does). */
  const cleanupPresetValue = $derived(cleanupDaysNum !== null && cleanupDayPresets.includes(cleanupDaysNum) ? String(cleanupDaysNum) : '');
  /** Identity of the candidate set. The check effect keys off this rather
   *  than the array, so an unrelated store update (another session's status
   *  changing, a rename) doesn't reset the user's ticks or re-run the checks. */
  const cleanupCandidateKey = $derived(cleanupCandidates.map((s) => s.id).join('\n'));
  const cleanupSelectedIds = $derived(cleanupCandidates.map((s) => s.id).filter((id) => cleanupSelection[id]));
  const cleanupSelectedDirtyCount = $derived(cleanupSelectedIds.filter((id) => cleanupDirty[id]).length);
  const cleanupSelectedTodoCount = $derived(cleanupSelectedIds.filter((id) => todoStore.has(id)).length);
  const cleanupSelectedPinnedCount = $derived(cleanupSelectedIds.filter((id) => pinStore.has(id)).length);
  /** Listed candidates known to have uncommitted changes: "Select all" leaves these out. */
  const cleanupSelectedLooseCount = $derived(cleanupSelectedIds.filter(cleanupHasCommits).length);
  const cleanupDirtyCount = $derived(cleanupCandidates.filter((s) => cleanupDirty[s.id]).length);
  /** Kept back for their commits alone. */
  const cleanupLooseCount = $derived(cleanupCandidates.filter((s) => cleanupHasCommits(s.id) && !cleanupDirty[s.id]).length);
  /** Listed candidates marked To do, not counted above: left out too. */
  const cleanupTodoCount = $derived(cleanupCandidates.filter((s) => todoStore.has(s.id) && !cleanupDirty[s.id] && !cleanupHasCommits(s.id)).length);
  /** Pinned ones, not counted above. */
  const cleanupPinnedCount = $derived(cleanupCandidates.filter((s) => pinStore.has(s.id) && !todoStore.has(s.id) && !cleanupDirty[s.id] && !cleanupHasCommits(s.id)).length);
  /** Says what it leaves out, so "all" never means less than all. */
  const cleanupSelectAllLabel = $derived.by(() => {
    const left = [
      cleanupDirtyCount > 0 ? `${cleanupDirtyCount} with changes` : '',
      cleanupLooseCount > 0 ? `${cleanupLooseCount} with unsaved commits` : '',
      cleanupTodoCount > 0 ? `${cleanupTodoCount} to do` : '',
      cleanupPinnedCount > 0 ? `${cleanupPinnedCount} pinned` : '',
    ].filter(Boolean);
    return left.length ? `Select all except ${[left.slice(0, -1).join(', '), left.at(-1)].filter(Boolean).join(' and ')}` : 'Select all';
  });
  /** Selected threads whose branch goes if branches are deleted (a direct
   *  thread keeps its branch). */
  const cleanupSelectedBranchIds = $derived(cleanupCandidates.filter((s) => cleanupSelection[s.id] && !s.direct).map((s) => s.id));
  /** Remove waits for the commits check of every selected thread whose
   *  branch is about to go, so a quick click can't skip its warning. */
  const cleanupCommitsPending = $derived(cleanupDeleteBranches && cleanupSelectedBranchIds.some((id) => !(id in cleanupUnmerged)));
  const cleanupSelectedUnmergedCount = $derived(cleanupSelectedBranchIds.filter((id) => (cleanupUnmerged[id]?.count ?? 0) > 0 || (cleanupUnmerged[id]?.linked ?? 0) > 0).length);
  const cleanupSelectedCommitsUnknown = $derived(cleanupSelectedBranchIds.filter((id) => cleanupUnmerged[id] === null).length);
  const cleanupMergedCount = $derived(cleanupCandidates.filter((s) => isPrMerged(cleanupPrOf(s.id))).length);
  const cleanupGhAvailable = $derived(store.prerequisites?.gh?.available === true);

  /** Whether a candidate is left unticked unless the user ticks it: one
   *  with uncommitted changes, or commits that would go with its worktree
   *  (removing it loses work), or one marked To do or pinned (kept to come back to). Undefined while
   *  its check still runs. */
  function cleanupKeptBack(id: string): boolean | undefined {
    return todoStore.has(id) || pinStore.has(id) || cleanupHasCommits(id) || cleanupDirty[id];
  }

  function cleanupPrOf(id: string): PrInfo | null {
    const pr = cleanupPr[id];
    return pr && pr !== 'unknown' ? pr : null;
  }

  /** Which threads are open, pinned or to do isn't read, so an old one can't
   *  be told from one you keep. */
  const cleanupOff = $derived(store.openUnknown || !pinStore.ready || !todoStore.ready);

  function openCleanup() {
    // A run under way: show its progress, with the choices it was started with.
    if (cleaningUp) {
      showCleanup = true;
      return;
    }
    cleanupGeneration++;
    cleanupCheckedIds.clear();
    cleanupCommitsCheckedIds.clear();
    cleanupDirty = {};
    cleanupStatusUnknown = {};
    cleanupLoose = {};
    cleanupSubmodule = {};
    cleanupCopies = {};
    cleanupIgnored = {};
    cleanupPr = {};
    cleanupUnmerged = {};
    cleanupSelection = {};
    cleanupStatusQueue.clear();
    cleanupPrQueue.clear();
    cleanupCommitsQueue.clear();
    showCleanup = true;
  }

  // When the dialog opens or the candidate set changes (cutoff edited, a
  // session removed): check each newly listed candidate's git status and PR
  // state, and tick it once it is known to be clean. Dirty ones, and ones
  // whose status couldn't be read, stay unticked: removing those can lose
  // work (removal falls back to --force), so they must be opted into
  // explicitly. Candidates already checked keep their results and whatever
  // the user ticked.
  // Direct conversations skip the git status check: removing one deletes no
  // files and keeps the branch, so there is nothing to lose.
  $effect(() => {
    if (!showCleanup) return;
    void cleanupCandidateKey; // the only reactive dependency, on purpose
    const fresh = untrack(() => cleanupCandidates).filter((s) => !cleanupCheckedIds.has(s.id));
    if (fresh.length === 0) return;
    for (const s of fresh) cleanupCheckedIds.add(s.id);
    const generation = cleanupGeneration;
    const ghAvailable = untrack(() => cleanupGhAvailable);

    // Each row is settled as its own check comes back, so one slow worktree
    // doesn't hold up the rest.
    function settle(id: string, dirty: boolean, unknown: boolean, { loose, submodule, ignored, changedCopies } = nothingAtRisk()) {
      if (generation !== cleanupGeneration) return;
      if (loose > 0) cleanupLoose = { ...cleanupLoose, [id]: loose };
      if (submodule > 0) cleanupSubmodule = { ...cleanupSubmodule, [id]: submodule };
      if (changedCopies.length > 0) cleanupCopies = { ...cleanupCopies, [id]: { files: changedCopies, only: !dirty } };
      if (ignored.length > 0) cleanupIgnored = { ...cleanupIgnored, [id]: ignored };
      cleanupDirty = { ...cleanupDirty, [id]: dirty || changedCopies.length > 0 };
      if (unknown) cleanupStatusUnknown = { ...cleanupStatusUnknown, [id]: true };
      // Tick it unless it is kept back, or the user already decided about it.
      if (cleanupSelection[id] === undefined) cleanupSelection = { ...cleanupSelection, [id]: !cleanupKeptBack(id) };
    }
    untrack(() => {
      for (const s of fresh) {
        if (s.direct) { settle(s.id, false, false); continue; }
        cleanupStatusQueue.add(async () => {
          let dirty: boolean;
          let unknown: boolean;
          const atRisk = nothingAtRisk();
          // Names the branch that would go: the one it is on now.
          void store.syncBranch(s.id);
          try {
            const status = await window.groveBench.getGitStatus(s.id, { loose: true });
            // A status git couldn't read may hide changes: treat it as dirty.
            unknown = !!status.error;
            dirty = unsavedFileCount(status.entries, agentsStore.generatedFiles()) > 0 || unknown;
            // Its linked projects' worktrees go with it.
            const links = await linkedAtRisk(s);
            if (links === null) unknown = true;
            dirty = dirty || links === null || links.dirty;
            atRisk.loose = (status.loose ?? 0) + (links?.loose ?? 0);
            atRisk.submodule = (status.submoduleCommits ?? 0) + (links?.submodule ?? 0);
            atRisk.ignored = [...status.ignored ?? [], ...links?.ignored ?? []];
            atRisk.changedCopies = [...status.changedCopies ?? [], ...links?.changedCopies ?? []];
          } catch {
            dirty = unknown = true;
          }
          settle(s.id, dirty, unknown, atRisk);
        });
      }

      // PR state is skipped entirely when gh isn't installed (every call would fail).
      if (!ghAvailable) return;
      for (const s of fresh) {
        cleanupPrQueue.add(async () => {
          let result: PrInfo | null | 'unknown';
          try {
            result = (await window.groveBench.getPrs(s.id))[0] ?? null;
          } catch (e) {
            result = errorMessage(e) === NOT_ON_GITHUB ? null : 'unknown';
          }
          if (generation === cleanupGeneration) cleanupPr = { ...cleanupPr, [s.id]: result };
        });
      }
    });
  });

  // Once "Also delete their branches" is ticked (and for threads listed
  // later while it is): check each newly listed thread's branch for commits
  // its base branch doesn't have, as the Delete dialog does. Skipped until
  // then, since keeping the branches keeps the commits. Direct threads keep
  // their branch, so they are never checked.
  $effect(() => {
    if (!showCleanup || !cleanupDeleteBranches) return;
    void cleanupCandidateKey; // as above: the candidate set, not the array
    const fresh = untrack(() => cleanupCandidates).filter((s) => !s.direct && !cleanupCommitsCheckedIds.has(s.id));
    if (fresh.length === 0) return;
    for (const s of fresh) cleanupCommitsCheckedIds.add(s.id);
    const generation = cleanupGeneration;
    const timeout = { timeout: DELETE_CHECK_TIMEOUT_MS };
    // One lookup per project, shared by its threads.
    const bases = new Map<string, Promise<string>>();
    const baseFor = (repoPath: string) => {
      let base = bases.get(repoPath);
      if (!base) bases.set(repoPath, base = resolveBaseBranch(repoPath));
      return base;
    };
    untrack(() => {
      for (const s of fresh) {
        cleanupCommitsQueue.add(async () => {
          let answer: { count: number; base: string; linked: number; mergedHeads: string[] } | null;
          try {
            const base = await baseFor(s.repoPath);
            const { count, mergedHeads } = await withTimeout(unmergedCommits(s.id, base, timeout), DELETE_CHECK_GIVE_UP_MS);
            // Its linked projects' branches go too: one that can't be
            // checked makes the whole answer unknown.
            const linked = await linkedUnmerged(s);
            answer = linked === null ? null : { count, base, linked, mergedHeads };
          } catch {
            answer = null;
          }
          if (generation === cleanupGeneration) cleanupUnmerged = { ...cleanupUnmerged, [s.id]: answer };
        });
      }
    });
  });

  /** Tick every candidate that isn't kept back (the initial state). Ones
   *  still being checked are left undecided, so they are ticked if their
   *  check comes back clean. */
  function cleanupSelectAllClean() {
    const sel: Record<string, boolean> = {};
    for (const s of cleanupCandidates) {
      const kept = cleanupKeptBack(s.id);
      if (kept !== undefined) sel[s.id] = !kept;
    }
    cleanupSelection = sel;
  }

  /** Tick only candidates whose PR has been merged. Their work has landed,
   *  so they are the safest to remove. Kept-back ones stay unticked, same as
   *  the initial preselection. */
  function cleanupSelectMerged() {
    const sel: Record<string, boolean> = {};
    for (const s of cleanupCandidates) {
      const merged = isPrMerged(cleanupPrOf(s.id));
      const kept = cleanupKeptBack(s.id);
      // A merged one still being checked is ticked once it comes back clean.
      if (merged && kept === undefined) continue;
      sel[s.id] = merged && kept === false;
    }
    cleanupSelection = sel;
  }

  async function runCleanup() {
    confirmCleanup = false;
    if (cleaningUp) return;
    const deleteBranches = cleanupDeleteBranches;
    const items = cleanupStore.start(cleanupCandidates
      .filter((s) => cleanupSelection[s.id])
      .map((s) => ({ id: s.id, label: sessionRowLabel(s), project: repoShortName(s.repoPath) })));
    // One at a time, and a failure doesn't stop the rest: its thread stays,
    // so the next clean-up lists it again. The dialog may close meanwhile;
    // the run carries on, and the toast says how it went (failures included,
    // so they aren't also shown as the app's error).
    for (const item of items) {
      // Checked again just before its turn, since the dialog can be closed
      // meanwhile: one opened again since (it is showing, running, or
      // waiting to reconnect) is in use, so it is left alone; one deleted
      // meanwhile is already gone.
      const session = store.sessions.find((s) => s.id === item.id);
      if (!session) {
        item.state = 'done';
        continue;
      }
      if (store.activeSessionId === item.id || store.isOpenTab(session)) {
        item.state = 'skipped';
        continue;
      }
      item.state = 'removing';
      const removed = await destroySessionById(item.id, deleteBranches, { onError: (message) => { item.error = message; }, mergedHeads: cleanupUnmerged[item.id]?.mergedHeads });
      item.state = removed ? 'done' : 'failed';
    }
    cleanupStore.finish();
    showCleanup = false;
  }

  function relativeAge(ts: number): string {
    if (ts <= 0) return 'unknown age';
    const days = Math.floor((Date.now() - ts) / 86_400_000);
    if (days < 1) return 'today';
    if (days < 30) return `${days}d ago`;
    const months = Math.floor(days / 30);
    return months < 12 ? `${months}mo ago` : `${Math.floor(months / 12)}y ago`;
  }

  function repoShortName(repoPath: string): string {
    return repoPath.split(/[/\\]/).pop() ?? repoPath;
  }

  /** Open a thread, or deselect it when it is the one open: back to the
   *  landing screen, or to the draft if there is one. `clicks` is the
   *  event's click count: a double-click's second click doesn't deselect
   *  the thread its first one opened. */
  function toggleSession(id: string, clicks: number) {
    if (store.activeSessionId === id) {
      if (clicks < 2) store.activeSessionId = null;
      return;
    }
    store.activeSessionId = id;
    store.clearNeedsAttention(id);
  }

  /** Close Conversation: stop a session non-destructively. Shuts down its agent,
   *  background tasks and terminal (freeing any ports they held) but keeps the
   *  worktree so it can be resumed by clicking it (auto-resume in App.svelte).
   *  Closing it means it was dealt with, so it no longer counts as unread. */
  async function stopSession(id: string) {
    store.pushRecentlyClosed(id);
    store.clearNeedsAttention(id);
    // Back to the landing screen rather than jumping into another conversation.
    if (store.activeSessionId === id) store.activeSessionId = null;
    store.markClosed(id);
    // Opening it again shouldn't send its queue.
    messageStore.keepQueuePaused(id);
    terminalStore.markClosed(id);
    const closes = store.closeCount(id);
    try {
      await window.groveBench.closeSession(id);
    } catch { /* session may already be dead */ }
    // Its row shows main's preview from here, read now that its history is
    // whole: the cached one (if any) predates what was just said. Then its
    // messages can go. Not if it was opened again or deleted meanwhile.
    const stillClosed = () => store.closeCount(id) === closes && store.sessions.some((s) => s.id === id && !store.isOpenTab(s));
    if (!stillClosed()) {
      sessionPreviewStore.invalidate(id);
      return;
    }
    // Main may have none to give (it couldn't read the history): the row
    // goes on with what is here.
    if (await sessionPreviewStore.refresh(id) && stillClosed()) messageStore.freeMessages(id);
  }

  /** What closing does: the quick ✕'s tooltip, and its description for
   *  screen readers (which already read its name, so it isn't repeated). */
  const CLOSE_HINT = 'Stops the agent and terminal and takes it out of the Open view. Open it again any time.';

  /** Conversations waiting on the close confirmation, as they were when it
   *  was asked: how many were mid-turn, how many more had a background agent
   *  running, and whether any had one. */
  type CloseAsk = { ids: string[]; midTurn: number; agentOnly: number; agents: boolean; done: boolean };
  let confirmClose = $state<CloseAsk | null>(null);

  /** Close conversations, asking first when any is working (mid-turn, or a
   *  background agent still running): closing cuts that work off, and the ✕
   *  is easy to click in passing. */
  function requestClose(ids: string[], done = false) {
    const threads = store.sessions.filter((s) => ids.includes(s.id));
    const midTurn = threads.filter((s) => messageStore.getIsRunning(s.id)).length;
    const withAgent = threads.filter((s) => backgroundAgentRunning(s));
    const agentOnly = withAgent.filter((s) => !messageStore.getIsRunning(s.id)).length;
    if (midTurn + agentOnly > 0) confirmClose = { ids, midTurn, agentOnly, agents: withAgent.length > 0, done };
    else closeAll(ids, done);
  }

  /** Close them, and offer Undo. `done`: with Done, which goes on to the next
   *  thread. One closed some other way meanwhile isn't Undo's to bring back. */
  function closeAll(ids: string[], done: boolean) {
    const threads = store.sessions.filter((s) => ids.includes(s.id) && (done || store.isOpenTab(s))).map(threadBefore);
    if (threads.length === 0) return;
    for (const { id } of threads) void stopSession(id);
    if (done) openNextThread(threads[0].id);
    threadActionsStore.finished = { what: done ? 'Done with' : 'Closed', threads };
  }

  function threadBefore(session: (typeof store.sessions)[number]): ThreadBefore {
    return {
      id: session.id,
      label: sessionRowLabel(session),
      wasOpen: store.activeSessionId === session.id,
      wasUnread: store.isUnread(session),
      snoozedUntil: snoozeStore.until(session.id),
    };
  }

  /** Done, in the thread's header: close it, and on to the next that needs
   *  an answer or has news. With nothing left, the landing screen. */
  function finishThread(id: string) {
    requestClose([id], true);
  }

  function openNextThread(from: string) {
    store.activeSessionId = nextThread(projectSessions, from, {
      waiting: (s) => store.isOpenTab(s) && threadWaitsForYou(s.id),
      unread: (s) => store.isUnread(s),
    });
  }

  /** Take a thread off the lists until `until`, and move on from it as Done
   *  does if it is the one on screen. Its agent carries on. */
  function snoozeThread(id: string, until: number) {
    const session = store.sessions.find((s) => s.id === id);
    if (!session) return;
    const before = threadBefore(session);
    store.clearNeedsAttention(id);
    snoozeStore.set(id, until);
    if (before.wasOpen) openNextThread(id);
    threadActionsStore.finished = { what: 'Snoozed', threads: [before], until };
  }

  /** The close confirmation's words: why the threads are still working, and
   *  what closing does to that work. A remote agent may carry on in the
   *  cloud, so it says the work won't be done, not that it stops. */
  function closeWarning({ midTurn, agentOnly, agents }: CloseAsk, single: boolean): { why: string; then: string } {
    if (single) {
      return {
        why: midTurn ? (agents ? 'is in the middle of a turn, with a background agent still running' : 'is in the middle of a turn') : 'has a background agent still running',
        then: agents ? 'Closing it shuts down its agent and terminal before that work is done.' : 'Closing it stops the turn and shuts down its terminal.',
      };
    }
    const why = [
      midTurn ? `${midTurn} of them ${midTurn === 1 ? 'is' : 'are'} in the middle of a turn` : '',
      agentOnly ? `${agentOnly}${midTurn ? '' : ' of them'} ${agentOnly === 1 ? 'has' : 'have'} a background agent still running` : '',
    ].filter(Boolean).join(', and ');
    return {
      why,
      then: agents ? 'Closing shuts down their agents and terminals before that work is done.' : `Closing stops ${midTurn === 1 ? 'that turn' : 'those turns'} and shuts down their terminals.`,
    };
  }

  function closeConfirmed() {
    const asked = confirmClose;
    confirmClose = null;
    if (asked) closeAll(asked.ids, asked.done);
  }

  /** Open a draft conversation in `repo` (default: the open conversation's
   *  project). Nothing is created until its first message is sent. */
  function openNewAgent(repo = '') {
    draftStore.open(repo);
  }

  /** The draft row, always first under Conversations (and on the rail): back
   *  to the draft being written, or a new one. */
  function openDraftRow() {
    if (draftStore.draft) draftStore.show();
    else openNewAgent();
  }

  /** The draft row's tooltip, before there is a draft. */
  let newConversationHint = $derived(store.canCreate ? 'New thread (Ctrl+N)' : store.reposProblem ? "Your projects and threads couldn't be read" : 'Add a project to start a thread');

  /** Rows start with a status column: a 20px character or an 8px dot. `lead`
   *  holds the New thread and draft rows' marks in that column (over the
   *  character's body, its left 12px, or centred on the dot); `indent` puts
   *  line 2 past it and the gap, under the branch icon. */
  let markColumn = $derived(settingsStore.current.groveCharacters
    ? { lead: 'w-5', indent: 'pl-7' }
    : { lead: 'w-2 justify-center', indent: 'pl-4' });

  /** A thread row's branch icon is the status bar's (prStore.branchShip),
   *  so a thread shows the same icon in both. PR and sync data are only
   *  polled for open tabs; anything else would be stale, so those rows get
   *  null and a plain branch. */
  function rowShip(session: (typeof store.sessions)[number]): BranchShip | null {
    if (session.noGit || !store.isOpenTab(session)) return null;
    return prStore.branchShip(session.id);
  }
  const PLAIN_BRANCH: ShipStage = { icon: 'branch', state: 'todo' };

  /** What deleting the conversation in the confirm dialog would lose: files
   *  with uncommitted changes in its worktree, and commits on its branch
   *  that its base branch doesn't have. Null while unknown. */
  let destroyUncommitted = $state<number | null>(null);
  /** Commits in its worktree that no branch has: they go with it, whether
   *  or not the branch does. */
  let destroyLoose = $state(0);
  /** And those, and stashes, only its submodules or other repositories inside it have. */
  let destroySubmodule = $state(0);
  /** Files and folders git ignores that go with it. */
  let destroyIgnored = $state<string[]>([]);
  let destroyUnmerged = $state<(UnmergedCommits & { base: string }) | null>(null);
  /** Delete waits for both checks, so a quick click can't skip a warning. */
  let destroyChecking = $state(false);
  /** Checks that failed or ran out of time. Each says so, and Delete then
   *  waits for "Delete anyway" rather than staying disabled: a thread whose
   *  worktree is broken or gone fails them, and still has to be deletable. */
  let destroyCheckFailed = $state({ uncommitted: false, unmerged: false, linked: false, linkedUnmerged: false });
  /** The thread's linked projects, as their worktrees go with it: each
   *  one's uncommitted files and commits its default branch doesn't have.
   *  Null while unknown, or for a thread with none. */
  let destroyLinked = $state<LinkedProjectStatus[] | null>(null);
  /** The base branch the project doesn't have, when that is why the commits
   *  check failed: the warning names it, so the setting can be fixed. */
  let destroyMissingBase = $state<string | null>(null);
  let destroyAnyway = $state(false);
  /** The commits check only matters when the branch is deleted too. */
  let destroyNeedsAnyway = $derived(destroyCheckFailed.uncommitted || destroyCheckFailed.linked
    || (deleteBranchOnDestroy && (destroyCheckFailed.unmerged || destroyCheckFailed.linkedUnmerged)));
  /** Main kills each git command a delete or remove-project check runs after
   *  this (local git has no timeout of its own), and the check fails. */
  const DELETE_CHECK_TIMEOUT_MS = 15_000;
  /** The dialog stops waiting after this even with no answer, rather than
   *  stay on "Checking…": a check stuck behind other git in the host's
   *  queue, which main's timeout doesn't cover. Long, so a check that is
   *  only queued isn't reported as failed. */
  const DELETE_CHECK_GIVE_UP_MS = 120_000;
  /** Bumped per request so a slow check from an earlier open is dropped. */
  let destroyGeneration = 0;

  // Asked from outside the sidebar (the PR tab, once its PR merged):
  // the same confirmation, with its checks for unsaved work.
  $effect(() => {
    const id = store.destroyRequest;
    if (!id) return;
    store.destroyRequest = null;
    untrack(() => requestDestroy(id));
  });

  function requestDestroy(id: string) {
    const generation = ++destroyGeneration;
    confirmDestroyId = id;
    deleteBranchOnDestroy = false;
    destroyUncommitted = null;
    destroyLoose = 0;
    destroySubmodule = 0;
    destroyIgnored = [];
    destroyUnmerged = null;
    destroyCheckFailed = { uncommitted: false, unmerged: false, linked: false, linkedUnmerged: false };
    destroyLinked = null;
    destroyMissingBase = null;
    destroyAnyway = false;
    destroyChecking = false;
    const session = store.sessions.find((s) => s.id === id);
    if (!session || session.direct) return;
    destroyChecking = true;
    const current = () => generation === destroyGeneration && confirmDestroyId === id;
    const failed = (check: keyof typeof destroyCheckFailed) => () => {
      if (current()) destroyCheckFailed = { ...destroyCheckFailed, [check]: true };
    };
    const timeout = { timeout: DELETE_CHECK_TIMEOUT_MS };
    const uncommitted = withTimeout(window.groveBench.getGitStatus(id, { ...timeout, loose: true }), DELETE_CHECK_GIVE_UP_MS)
      .then((status) => {
        // A status git couldn't read may hide changes.
        if (status.error) throw new Error(status.error);
        if (!current()) return;
        destroyUncommitted = unsavedFileCount(status.entries, agentsStore.generatedFiles());
        destroyLoose = status.loose ?? 0;
        destroySubmodule = status.submoduleCommits ?? 0;
        destroyIgnored = status.ignored ?? [];
      })
      .catch(failed('uncommitted'));
    const unmerged = withTimeout(resolveBaseBranch(session.repoPath).then(async (base) => {
      try {
        return { base, ...(await unmergedCommits(id, base, timeout)) };
      } catch (e) {
        if (e instanceof NoBaseBranch && current()) destroyMissingBase = base;
        throw e;
      }
    }), DELETE_CHECK_GIVE_UP_MS)
      .then((answer) => { if (current()) destroyUnmerged = answer; })
      .catch(failed('unmerged'));
    // The branch the worktree is on now is the one named, checked and
    // deleted: the agent may have switched since the app last looked.
    const named = withTimeout(store.syncBranch(id), DELETE_CHECK_GIVE_UP_MS).catch(() => {});
    // Linked projects' worktrees go too. A link that can't be read counts
    // as a failed check: it may hold changes.
    const linked = session.linkedRepos?.length
      ? withTimeout(window.groveBench.getLinkedStatus(id, { ...timeout, loose: true }), DELETE_CHECK_GIVE_UP_MS)
        .then((statuses) => withoutMerged(id, statuses, timeout))
        .then((statuses) => {
          if (statuses.some(linkUnread)) throw new Error("couldn't read a linked worktree");
          if (!current()) return;
          destroyLinked = statuses;
          // Matters only when the branches go too, as for the thread's own.
          if (statuses.some(linkBranchUnread)) destroyCheckFailed = { ...destroyCheckFailed, linkedUnmerged: true };
        })
        .catch(failed('linked'))
      : Promise.resolve();
    void Promise.all([uncommitted, unmerged, named, linked]).then(() => { if (current()) destroyChecking = false; });
  }

  /** What a thread's linked projects' worktrees, which go with it, would
   *  lose: whether any has uncommitted changes, their commits on no
   *  branch, those only their submodules have, and the ignored files that go
   *  (see GitStatusResult). Null when one couldn't be read (it may). */
  const nothingAtRisk = () => ({ dirty: false, loose: 0, submodule: 0, ignored: [] as string[], changedCopies: [] as string[] });
  async function linkedAtRisk(s: { id: string; linkedRepos?: string[] }): Promise<ReturnType<typeof nothingAtRisk> | null> {
    if (!s.linkedRepos?.length) return nothingAtRisk();
    try {
      const statuses = await withTimeout(window.groveBench.getLinkedStatus(s.id, { timeout: DELETE_CHECK_TIMEOUT_MS, loose: true }), DELETE_CHECK_GIVE_UP_MS);
      if (statuses.some(linkUnread)) return null;
      return {
        dirty: statuses.some((l) => (l.uncommitted ?? 0) > 0),
        loose: statuses.reduce((n, l) => n + (l.loose ?? 0), 0),
        submodule: statuses.reduce((n, l) => n + (l.submoduleCommits ?? 0), 0),
        ignored: statuses.flatMap((l) => l.ignored ?? []),
        changedCopies: statuses.flatMap((l) => l.changedCopies ?? []),
      };
    } catch {
      return null;
    }
  }

  /** How many commits a thread's linked projects' branches have that their
   *  default branches don't: they go when the thread's branches are
   *  deleted, if Grove made them. Null when one couldn't be checked; 0 for
   *  a thread with none. */
  async function linkedUnmerged(s: { id: string; linkedRepos?: string[] }): Promise<number | null> {
    if (!s.linkedRepos?.length) return 0;
    try {
      const statuses = await withTimeout(window.groveBench.getLinkedStatus(s.id, { timeout: DELETE_CHECK_TIMEOUT_MS }), DELETE_CHECK_GIVE_UP_MS);
      if (statuses.some(linkBranchUnread)) return null;
      return (await withoutMerged(s.id, statuses, { timeout: DELETE_CHECK_TIMEOUT_MS })).reduce((n, l) => n + (l.unmerged ?? 0), 0);
    } catch {
      return null;
    }
  }

  /** `promise`, or a rejection once `ms` pass without it settling. */
  function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`No answer within ${ms / 1000} s`)), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  /** Full teardown of one session: main-process destroy plus all per-session
   *  renderer state (see forgetConversation). Shared
   *  by the per-row destroy flow and the bulk clean-up dialog. A failure is
   *  shown as the app's error unless `onError` takes it instead.
   *  `conversation`: the user deleted the thread itself, so what was said in
   *  it goes from the disk too. `mergedHeads`: what its commits check found
   *  merged (UnmergedCommits), or the branch would be kept as unmerged. */
  async function destroySessionById(id: string, deleteBranch: boolean, { onError = (m) => store.setError(m), mergedHeads = [] }: { onError?: (message: string) => void; mergedHeads?: string[] } = {}): Promise<boolean> {
    store.deleting = new Set([...store.deleting, id]);

    // Mark stopped immediately so the tab closes right away, and not as one
    // that reconnects when opened: Back (Alt+Left) would go to it.
    store.markClosed(id);

    // Deactivate so the auto-resume $effect doesn't bring the tab back, and
    // land on the landing screen rather than another conversation.
    if (store.activeSessionId === id) store.activeSessionId = null;

    try {
      const merged = deleteBranch && mergedHeads.length > 0 ? [$state.snapshot(mergedHeads)] : [];
      const kept = await window.groveBench.destroySession(id, deleteBranch, true, ...merged);
      // CleanupToast says which, and why.
      if (kept?.length) cleanupStore.kept = [...cleanupStore.kept, ...kept];
      trackEvent('session_destroyed');
      forgetConversation(id);
      return true;
    } catch (e) {
      onError(errorMessage(e));
      return false;
    } finally {
      const next = new Set(store.deleting);
      next.delete(id);
      store.deleting = next;
    }
  }

  async function confirmDestroy() {
    if (!confirmDestroyId) return;
    const id = confirmDestroyId;
    const deleteBranch = deleteBranchOnDestroy;
    const mergedHeads = destroyUnmerged?.mergedHeads;
    confirmDestroyId = null;
    await destroySessionById(id, deleteBranch, { mergedHeads });
  }

  /** The conversations the remove-project dialog checked and will delete.
   *  Fixed when it opens, so nothing is deleted without its checks. */
  let removeRepoIds = $state<string[]>([]);
  /** What removing the project in the confirm dialog would lose, over all of
   *  its conversations: how many have uncommitted changes, and how many of
   *  their branches have commits the base branch doesn't. Null while unknown. */
  let removeRepoDirty = $state<number | null>(null);
  /** How many of its threads have commits on no branch, or only in a submodule. */
  let removeRepoLoose = $state(0);
  /** How many have a file copied from the project (.env) that isn't the same
   *  as its own, and every ignored file that goes with them. */
  let removeRepoCopies = $state<{ threads: number; files: string[] }>({ threads: 0, files: [] });
  let removeRepoIgnored = $state<string[]>([]);
  let removeRepoUnmerged = $state<{ count: number; base: string } | null>(null);
  /** How many of its threads have commits on a linked project's branch that
   *  its default branch doesn't, which go with the thread's branches. */
  let removeRepoLinkedUnmerged = $state(0);
  /** By branch, what the commits check found merged (UnmergedCommits). */
  let removeRepoMergedHeads = new Map<string, string[]>();
  /** Remove waits for both checks, as Delete does for one conversation. */
  let removeRepoChecking = $state(false);
  let removeRepoDeleteBranches = $state(false);
  /** How many threads, and branches, the checks couldn't answer for (failed
   *  or ran out of time). As in the delete dialog, Remove then waits for
   *  "Remove anyway", and the commits check only counts when the branches go. */
  let removeRepoCheckFailed = $state({ uncommitted: 0, unmerged: 0 });
  /** The base branch the project doesn't have, when that is why the
   *  commits checks failed. */
  let removeRepoMissingBase = $state<string | null>(null);
  let removeRepoAnyway = $state(false);
  let removeRepoNeedsAnyway = $derived(removeRepoCheckFailed.uncommitted > 0 || (removeRepoDeleteBranches && removeRepoCheckFailed.unmerged > 0));
  let removingRepo = $state(false);
  /** Set when conversations appeared while the dialog was open, so it checked again. */
  let removeRepoRechecked = $state(false);
  /** Bumped per request so a slow check from an earlier open is dropped. */
  let removeRepoGeneration = 0;
  /** git calls the checks run at once, so a big project doesn't start one
   *  process per conversation in a burst (as the clean-up limits gh). */
  const REMOVE_CHECK_CONCURRENCY = 3;

  /** Threads in other projects that work in `repo` through a linked
   *  worktree: the project can't be removed while they are there. */
  function linkingThreads(repo: string) {
    return store.sessions.filter((s) => s.repoPath !== repo && s.linkedRepos?.includes(repo));
  }

  function requestRemoveRepo(repo: string) {
    const generation = ++removeRepoGeneration;
    const sessions = store.sessionsForRepo(repo);
    confirmRemoveRepo = repo;
    removeRepoIds = sessions.map((s) => s.id);
    removeRepoDeleteBranches = false;
    removeRepoRechecked = false;
    removeRepoDirty = null;
    removeRepoLoose = 0;
    removeRepoCopies = { threads: 0, files: [] };
    removeRepoIgnored = [];
    removeRepoUnmerged = null;
    removeRepoLinkedUnmerged = 0;
    removeRepoMergedHeads = new Map();
    removeRepoCheckFailed = { uncommitted: 0, unmerged: 0 };
    removeRepoMissingBase = null;
    removeRepoAnyway = false;
    removingRepo = false;
    // Direct conversations work in the project folder itself: removing one
    // deletes no files and keeps the branch, so there is nothing to check.
    const worktreeSessions = sessions.filter((s) => !s.direct);
    removeRepoChecking = worktreeSessions.length > 0;
    if (!removeRepoChecking) return;
    const current = () => generation === removeRepoGeneration && confirmRemoveRepo === repo;
    // Uncommitted changes first, then unmerged commits (one per branch:
    // conversations sharing a branch share its commits). Null: a check that
    // failed or didn't answer in time, which is counted and said. Each call
    // ends in .catch, so nothing it throws leaves the dialog on Checking….
    const timeout = { timeout: DELETE_CHECK_TIMEOUT_MS };
    void (async () => {
      const atRisk = await mapLimit(worktreeSessions, REMOVE_CHECK_CONCURRENCY, (s) =>
        withTimeout(window.groveBench.getGitStatus(s.id, { ...timeout, loose: true }), DELETE_CHECK_GIVE_UP_MS)
          // A status git couldn't read may hide changes, and so may a linked
          // worktree, which goes with the thread.
          .then(async (status) => {
            if (status.error) return null;
            const links = await linkedAtRisk(s);
            return links && {
              dirty: links.dirty || unsavedFileCount(status.entries, agentsStore.generatedFiles()) > 0,
              commits: links.loose + links.submodule + (status.loose ?? 0) + (status.submoduleCommits ?? 0),
              copies: [...status.changedCopies ?? [], ...links.changedCopies],
              ignored: [...status.ignored ?? [], ...links.ignored],
            };
          })
          .catch(() => null),
      );
      if (!current()) return;
      removeRepoDirty = atRisk.filter((r) => r?.dirty).length;
      removeRepoLoose = atRisk.filter((r) => r?.commits).length;
      const copies = [...new Set(atRisk.flatMap((r) => r?.copies ?? []))];
      removeRepoCopies = { threads: atRisk.filter((r) => r?.copies.length).length, files: copies };
      // The copies are named on their own.
      removeRepoIgnored = [...new Set(atRisk.flatMap((r) => r?.ignored ?? []))].filter((f) => !copies.includes(f));
      removeRepoCheckFailed = { ...removeRepoCheckFailed, uncommitted: atRisk.filter((r) => r === null).length };
      const base = await withTimeout(resolveBaseBranch(repo), DELETE_CHECK_GIVE_UP_MS).catch(() => null);
      const oneSessionPerBranch = [...new Map(worktreeSessions.map((s) => [s.branch, s])).values()];
      const unknown = { count: null, missingBase: false, mergedHeads: [] as string[] };
      const answers = await mapLimit(oneSessionPerBranch, REMOVE_CHECK_CONCURRENCY, (s) =>
        base === null
          ? Promise.resolve(unknown)
          : withTimeout(unmergedCommits(s.id, base, timeout), DELETE_CHECK_GIVE_UP_MS)
            .then(({ count, mergedHeads }) => ({ count, missingBase: false, mergedHeads }))
            .catch((e: unknown) => ({ ...unknown, missingBase: e instanceof NoBaseBranch })),
      );
      // Their linked projects' branches go with theirs (when Grove made them).
      const linked = await mapLimit(worktreeSessions.filter((s) => s.linkedRepos?.length), REMOVE_CHECK_CONCURRENCY, (s) => linkedUnmerged(s));
      if (!current()) return;
      if (base !== null) removeRepoUnmerged = { count: answers.filter((a) => a.count !== null && a.count > 0).length, base };
      removeRepoMergedHeads = new Map(oneSessionPerBranch.map((s, i) => [s.branch, answers[i].mergedHeads]));
      removeRepoLinkedUnmerged = linked.filter((n) => n !== null && n > 0).length;
      removeRepoMissingBase = base !== null && answers.some((a) => a.missingBase) ? base : null;
      removeRepoCheckFailed = { ...removeRepoCheckFailed, unmerged: answers.filter((a) => a.count === null).length + linked.filter((n) => n === null).length };
      removeRepoChecking = false;
    })();
  }

  /** Delete the project's checked conversations, then remove the project. */
  async function confirmRemoveProject() {
    const repo = confirmRemoveRepo;
    if (!repo) return;
    // Its threads would be deleted, then main would refuse to forget it.
    if (linkingThreads(repo).length > 0) return;
    // A conversation started or restored since the dialog opened hasn't been
    // checked: check again, keeping the branch choice, rather than delete it blind.
    if (store.sessionsForRepo(repo).some((s) => !removeRepoIds.includes(s.id))) {
      const deleteBranches = removeRepoDeleteBranches;
      requestRemoveRepo(repo);
      removeRepoDeleteBranches = deleteBranches;
      removeRepoRechecked = true;
      return;
    }
    const deleteBranches = removeRepoDeleteBranches;
    removingRepo = true;
    // One at a time, as the clean-up does. Stop at the first failure (its
    // error is shown) so the project stays listed with what is left.
    for (const id of removeRepoIds) {
      const session = store.sessions.find((s) => s.id === id);
      if (!session) continue; // already gone
      if (!(await destroySessionById(id, deleteBranches, { mergedHeads: removeRepoMergedHeads.get(session.branch) }))) {
        removingRepo = false;
        confirmRemoveRepo = null;
        return;
      }
    }
    await handleRemoveRepo(repo);
    removingRepo = false;
  }

  async function handleRemoveRepo(repoPath: string) {
    try {
      await window.groveBench.removeRepo(repoPath);
      store.removeRepo(repoPath);
      // Threads that weren't listed, as its folder is missing, went too.
      void forgetGoneThreads(repoPath).catch((e: unknown) => { console.warn('Could not check which threads are gone:', e); });
      // Its tile, which asked, is gone. From its heading, the list finds
      // the keyboard's next place itself (followRow).
      if (!inList) void keepFocus(...['[data-project-tile="all"]', '[data-view-picker]'].map((s) => () => sidebar?.querySelector(s)));
      // A draft can't start in a project that's gone. One with a message is
      // kept, to start in another.
      if (draftStore.draft?.repoPath === repoPath && !draftStore.hasMessage) draftStore.discard();
    } catch (e) {
      store.setError(errorMessage(e));
    }
    confirmRemoveRepo = null;
  }

  function sessionLabel(s: { displayName?: string | null; branch: string }): string {
    return s.displayName || s.branch;
  }

  function startRename(sessionId: string, currentLabel: string) {
    renamingSessionId = sessionId;
    renameValue = currentLabel;
    renameError = null;
  }

  async function confirmRename() {
    // Held across the save: the dialog can close (or open on another
    // conversation) before it returns, and the name is saved either way.
    const id = renamingSessionId;
    if (!id) return;
    const newName = renameValue.trim();
    if (!newName) { renamingSessionId = null; return; }

    const session = store.sessions.find(s => s.id === id);
    if (session && newName === sessionLabel(session)) { renamingSessionId = null; return; }

    try {
      await window.groveBench.renameSession(id, newName);
      store.updateDisplayName(id, newName);
      if (renamingSessionId === id) {
        renamingSessionId = null;
        renameError = null;
      }
    } catch (e) {
      if (renamingSessionId === id) renameError = errorMessage(e);
    }
  }

  function handleRenameKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') { e.preventDefault(); void confirmRename(); }
  }

  // ── Attention triage: filter chips, per-repo counts ──

  let triageFilter = $state<TriageFilter>('all');

  /** The chips shown. There is no "All" chip: clicking the active chip
   *  again goes back to all, which keeps the row short. */
  const CHIP_FILTERS = TRIAGE_FILTERS.filter((f): f is Exclude<TriageFilter, 'all'> => f !== 'all');
  /** To do waits for the saved flags, as its menu items do. */
  let chipFilters = $derived(CHIP_FILTERS.filter((f) =>
    // Under status headings, which say and count the rest, only To do has
    // something to add, once a thread is flagged.
    f === 'todo'
      ? todoStore.ready && (!statusHeadings || counts.todo > 0 || triageFilter === 'todo')
      : !statusHeadings || triageFilter === f));
  let statusHeadings = $derived(sidebarViewsStore.active.groupBy === 'status');

  function toggleFilter(f: TriageFilter) {
    aside = null;
    triageFilter = triageFilter === f ? 'all' : f;
  }

  /** To do has its ring instead of a dot. */
  const TRIAGE_DOT: Record<Exclude<TriageFilter, 'all' | 'todo'>, string> = {
    'needs-you': 'bg-status-attention',
    working: 'bg-status-working',
    unread: 'bg-status-unread',
    // A ready thread's grey (AGENT_SPRITES.ready).
    idle: 'bg-foreground/60',
  };

  /** Which chip a conversation counts under: the one its status colour
   *  matches (a failed one under Needs you), and To do as well when it is flagged. */
  function triageOf(session: { id: string; status: SessionStatus }): TriageEntry {
    return {
      state: triageForSprite(sessionSpriteState(session, destroying.has(session.id))),
      todo: todoStore.has(session.id),
    };
  }

  // ── The view: which threads the list shows, and under which headings ──

  /** The time the date headings and filters go by, a minute at a time. */
  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => { now = Date.now(); }, 60_000);
    return () => clearInterval(timer);
  });

  let view = $derived(sidebarViewsStore.active);

  // The rail and the landing list open threads in the order the view in use
  // has, where they have it (sessionSortFor), and keep it for next time.
  $effect(() => {
    if (!sortLoaded || !sidebarViewsStore.ready) return;
    const sort = sessionSortFor(view);
    if (!sort) return;
    untrack(() => {
      const current = store.sessionSort;
      if (current.key === sort.key && current.dir === sort.dir) return;
      store.sessionSort = sort;
      // Not from the starter views, standing in for ones that couldn't be read.
      if (!sidebarViewsStore.readFailed) window.groveBench.setSessionSort(sort);
    });
  });
  let viewCtx = $derived(viewContext(now));
  /** The threads of the project picked in the tiles, or all of them. */
  let projectSessions = $derived(store.sessions.filter((s) => pickedProjectStore.includes(s)));
  let facts = $derived(projectSessions.map(threadFacts));
  let sessionById = $derived(new Map(store.sessions.map((s) => [s.id, s])));
  /** The threads the view lists, before a status chip narrows them. */
  let inView = $derived(projectSessions.filter((s, i) => !snoozeStore.has(s.id) && matchesView(view, facts[i], viewCtx)));

  /** Counts for the status chips: the threads in the view. To do counts
   *  every flagged thread, as it lists them all (listedView). */
  let counts = $derived({
    ...triageCounts(inView.map(triageOf)),
    todo: projectSessions.filter((s) => todoStore.has(s.id)).length,
  });

  /** Threads that match the active chip right now. Empty for all. */
  let matchingIds = $derived(
    triageFilter === 'all'
      ? new Set<string>()
      : new Set(store.sessions.filter((s) => matchesTriageFilter(triageFilter, triageOf(s))).map((s) => s.id)),
  );

  /** The focused thread, kept on the list under the chip it was listed under
   *  after it stops matching (opened and read, prompt answered, turn ended),
   *  so the row doesn't vanish on click. It goes once another thread is
   *  focused or the chip changes, not when the thread is deselected. */
  let keptRowId = $state<string | null>(null);
  // As of the last check. Focusing a thread clears its unread flag in the
  // same step, so it has to be caught from what matched just before.
  let matchedBefore = new Set<string>();
  let filterBefore: TriageFilter = 'all';

  // Pre, so the list never renders a frame without the row.
  $effect.pre(() => {
    const id = store.activeSessionId;
    const filter = triageFilter;
    const matching = matchingIds;
    untrack(() => {
      const target = id ?? keptRowId;
      const keep = !!target && filter !== 'all' && (
        matching.has(target)
        || (filter === filterBefore && (matchedBefore.has(target) || keptRowId === target))
      );
      keptRowId = keep ? target : null;
      matchedBefore = matching;
      filterBefore = filter;
    });
  });

  /** The thread you have open, listed in the view whatever its filters
   *  say, so its row doesn't vanish when opening it marks it read, and a
   *  thread you just started has one. It stays after you close it until you
   *  open another or pick another view. */
  let viewKeptId = $state<string | null>(null);
  let viewBefore = '';
  $effect.pre(() => {
    const id = store.activeSessionId;
    const viewId = view.id;
    untrack(() => {
      viewKeptId = id ?? (viewId === viewBefore ? viewKeptId : null);
      viewBefore = viewId;
    });
  });

  let sidebar = $state<HTMLElement | null>(null);
  // Opened from search, Ctrl+Tab or a notification, a thread's row can be out
  // of view: bring it in. Only when another thread opens, so the list stays
  // where the user scrolled it after that.
  $effect(() => {
    if (!store.activeSessionId) return;
    // The list's Tab stop goes to it too, unless the keyboard is in the list.
    if (!inList) navKey = null;
    void tick().then(() => {
      for (const row of sidebar?.querySelectorAll('[aria-current="true"]') ?? []) row.scrollIntoView?.({ block: 'nearest' });
    });
  });

  function rowVisible(session: { id: string }): boolean {
    return triageFilter === 'all' || matchingIds.has(session.id) || session.id === keptRowId;
  }

  /** The closed threads, by day, or the snoozed ones, soonest back first, in
   *  place of the view: from their counts at the foot. For this run only, and
   *  picking a view or a chip goes back. */
  let aside = $state<'closed' | 'snoozed' | null>(null);
  const CLOSED_ONLY: ViewFilter[] = [{ field: 'status', op: 'is', values: ['closed'] }];
  let closedCount = $derived(facts.filter((f) => f.status === 'closed').length);
  let snoozedFacts = $derived(facts
    .filter((f) => snoozeStore.has(f.id))
    .sort((a, b) => (snoozeStore.until(a.id) ?? 0) - (snoozeStore.until(b.id) ?? 0)));
  $effect(() => {
    void view.id;
    aside = null;
  });

  function toggleAside(list: 'closed' | 'snoozed') {
    triageFilter = 'all';
    aside = aside === list ? null : list;
    // Back goes with the list, and the snoozed count with the last of them.
    void keepFocus(() => sidebar?.querySelector(`[data-${list}-toggle]`), () => sidebar?.querySelector('[data-view-picker]'));
  }

  // A thread opened from another project (the finder, a notification, Done)
  // picks All again, and one opened from the closed list goes back to the
  // view, so the thread you have open is in the list.
  $effect(() => {
    const id = store.activeSessionId;
    untrack(() => {
      if (id) aside = null;
      const open = store.sessions.find((s) => s.id === id);
      if (open && !pickedProjectStore.includes(open)) pickedProjectStore.pick(null);
    });
  });

  let snoozedShown = $derived(snoozedFacts.length > 0 || aside === 'snoozed');
  let footCompact = $derived(snoozedShown && sidebarWidth < FOOT_COMPACT_BELOW);

  /** Snoozed threads the view would list. */
  let snoozedInView = $derived(snoozedFacts.filter((f) => f.id !== store.activeSessionId && matchesView(view, f, viewCtx)));

  /** Where the threads of an empty heading are, if it has any: under Pinned,
   *  or snoozed. "No threads" there would be wrong, and a project's heading
   *  has a button to remove it with all of them. */
  function threadsElsewhere(g: ViewGroup): string | null {
    const { field, value } = g;
    if (field === 'pinned' || layout.kind !== 'grouped') return null;
    const here = (f: ThreadFacts) => fieldValues(field, f, viewCtx).includes(value);
    const pinned = layout.groups.find((o) => o.field === 'pinned')?.threads.filter(here).length ?? 0;
    const snoozed = triageFilter === 'all' ? snoozedInView.filter(here).length : 0;
    return [pinned > 0 ? `${pinned} pinned` : '', snoozed > 0 ? `${snoozed} snoozed` : ''].filter(Boolean).join(', ') || null;
  }

  /** The view the list is laid out by. Under To do it drops its filters,
   *  keeping its headings and order: a flagged thread is listed whatever
   *  the view leaves out, closed ones too, so none is out of sight. */
  let listedView = $derived(
    aside === 'closed' ? { ...view, filters: CLOSED_ONLY, match: 'all' as const, groupBy: 'lastActive' as const, thenBy: null, showEmptyGroups: false }
    : triageFilter === 'todo' ? { ...view, filters: [] }
    : view);
  /** Not in the closed list: an open thread there would read as closed. */
  let keptId = $derived(aside ? null : viewKeptId);
  /** The threads there are to list: not the snoozed ones, but for the one on
   *  screen, and under To do, which lists all that are flagged. */
  let awake = $derived(facts.filter((f) => !snoozeStore.has(f.id) || f.id === store.activeSessionId));
  let listed = $derived(triageFilter === 'todo' ? facts : awake);
  let baseLayout = $derived<ViewLayout>(aside === 'snoozed'
    ? { kind: 'flat', threads: snoozedFacts, total: snoozedFacts.length }
    : layoutView(listedView, listed, viewCtx, keptId));
  let layout = $derived(triageFilter === 'all' ? baseLayout : layoutView(listedView, listed.filter((f) => rowVisible(f)), viewCtx, keptId));
  /** Every heading's threads before a chip narrows them, for its attention
   *  counts, which stay put while you filter. */
  let headingThreads = $derived(new Map(
    baseLayout.kind === 'grouped'
      ? baseLayout.groups.flatMap((g) => [[g.key, g.threads] as const, ...(g.subgroups ?? []).map((sg) => [sg.key, sg.threads] as const)])
      : [],
  ));

  function headingCounts(key: string) {
    const sessions = (headingThreads.get(key) ?? []).flatMap((t) => sessionById.get(t.id) ?? []);
    return triageCounts(sessions.map(triageOf));
  }

  /** A field the view's headings already say, so the rows needn't. */
  function headed(field: 'project' | 'group'): boolean {
    return listedView.groupBy === field || listedView.thenBy === field;
  }

  /** What one row shows: the view's Rows show, less what its heading says. */
  interface RowOpts {
    /** In place of the thread's name. */
    label: string | null;
    project: boolean;
    group: boolean;
    agent: boolean;
    pr: boolean;
    age: boolean;
    changes: boolean;
    doing: boolean;
    /** Its pin, unless the heading says it. */
    pin: boolean;
  }

  /** What a row shows, from the view's Rows show. Under the Pinned heading,
   *  and in the snoozed list, no heading says its project or group. */
  function rowOpts(label: string | null = null, underPinned = false): RowOpts {
    const plain = underPinned || aside === 'snoozed';
    return {
      label,
      pin: !underPinned,
      project: view.rows.project && store.repos.length > 1 && (plain || !headed('project')),
      group: view.rows.group && (plain || !headed('group')),
      agent: view.rows.agent,
      pr: view.rows.pr,
      age: view.rows.age,
      changes: view.rows.changes,
      doing: view.rows.doing,
    };
  }

  /** Rows under a branch heading inside a project go by their own names,
   *  as the old Projects tree had them: the heading says the branch. */
  function branchRowLabel(sub: ViewGroup, t: ThreadFacts, i: number): string | null {
    if (sub.field !== 'branch' || !sub.showHeading || view.groupBy !== 'project') return null;
    return sessionById.get(t.id)?.displayName || `thread ${i + 1}`;
  }

  // ── The keyboard in the list: one Tab stop, and the arrow keys from there ──

  const rowKey = (under: string, id: string) => `row|${under}|${id}`;
  const headingKey = (key: string) => `heading|${key}`;
  const railKey = (id: string) => `rail|${id}`;

  /** What Up and Down go through, in order. A thread being deleted is left
   *  out: its row can't be used any more. */
  let navItems = $derived.by((): NavItem[] => {
    const there = (id: string) => sessionById.has(id) && !destroying.has(id);
    if (collapsed) return store.openConversations.filter((s) => there(s.id)).map((s) => ({ key: railKey(s.id), thread: s.id }));
    const items: NavItem[] = draftStore.draft ? [{ key: 'draft' }] : [];
    const addRows = (under: string, threads: ThreadFacts[]) => {
      for (const t of threads) if (there(t.id)) items.push({ key: rowKey(under, t.id), thread: t.id });
    };
    if (layout.kind === 'flat') {
      addRows('', layout.threads);
      return items;
    }
    for (const g of layout.groups) {
      items.push({ key: headingKey(g.key) });
      if (sidebarViewsStore.isFolded(g.key)) continue;
      if (!g.subgroups) addRows(g.key, g.threads);
      for (const sub of g.subgroups ?? []) {
        if (sub.showHeading) items.push({ key: headingKey(sub.key) });
        if (!sub.showHeading || !sidebarViewsStore.isFolded(sub.key)) addRows(sub.key, sub.threads);
      }
    }
    return items;
  });

  /** What Ctrl+1 to Ctrl+9 open, and the number of each row by its key. */
  let numbered = $derived(numberedRows(navItems));
  let rowNumbers = $derived(new Map(numbered.map((row, i) => [row.key, i + 1])));
  /** Ctrl is held: the rows show their numbers. */
  let showNumbers = $state(false);
  onMount(() => watchHeldCtrl((held) => { showNumbers = held; }));

  function openNumbered(e: KeyboardEvent) {
    const n = parseThreadShortcut(e);
    if (n === null) return;
    // Taken also with no thread there, or it would go on to the page.
    e.preventDefault();
    if (e.repeat || modalOpen()) return;
    const row = numbered[n - 1];
    if (row) openFromKeyboard(row.thread, true);
  }

  /** The item the keyboard was last on. */
  let navKey = $state<string | null>(null);
  /** The list's one Tab stop: where the keyboard was last, else the open
   *  thread's row, else the first item. */
  let navStop = $derived((navItems.find((i) => i.key === navKey)
    ?? navItems.find((i) => i.thread !== undefined && i.thread === store.activeSessionId)
    ?? navItems[0])?.key);

  /** The keyboard is on `navKey`, or in a menu or dialog opened from there.
   *  Not for a row that was clicked: nobody using the mouse expects the
   *  keyboard to move to another row. */
  let inList = false;
  /** The thread opened from the keyboard, while its message box is
   *  still to take the keyboard. What has it (the row) keeps it until then:
   *  a thread that is waking or loading has no box yet. */
  let handingOver: string | null = null;
  /** It takes the keyboard from whatever has it, not only from a row. */
  let fromAnywhere = false;

  /** An item's own button: the first in its row or heading. */
  function navButton(key: string): HTMLElement | null {
    const item = [...(sidebar?.querySelectorAll<HTMLElement>('[data-nav-key]') ?? [])].find((el) => el.dataset.navKey === key);
    return item instanceof HTMLButtonElement ? item : item?.querySelector('button') ?? null;
  }

  const OVER_THE_PAGE = '[role="dialog"], [role="alertdialog"], [role="menu"]';

  // Where the keyboard is: in the list, over it, or gone elsewhere.
  onMount(() => {
    const onFocus = (e: FocusEvent) => {
      if (!(e.target instanceof Element)) return;
      const key = sidebar?.contains(e.target) ? e.target.closest<HTMLElement>('[data-nav-key]')?.dataset.navKey : undefined;
      if (handingOver && navItems.find((i) => i.key === key)?.thread !== handingOver) {
        // Moved on before the thread was ready: it no longer gets the keyboard.
        if (store.messageBoxFocus === handingOver) store.messageBoxFocus = null;
        handingOver = null;
      }
      if (key !== undefined) {
        // Back from a dialog on the same row, it still has the keyboard,
        // even if the dialog was answered with the mouse.
        inList = (inList && key === navKey) || e.target.matches(':focus-visible');
        navKey = key;
      } else if (!e.target.closest(OVER_THE_PAGE)) {
        inList = false;
      }
    };
    const onPointer = (e: PointerEvent) => {
      if (e.target instanceof Element && !e.target.closest(OVER_THE_PAGE)) inList = false;
    };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  });

  // A row moves (its thread went from Working to Idle, or another passed it
  // in the order) or goes (closed, deleted), and the browser drops the
  // keyboard with it: put it back on the thread, or on the next one.
  let navBefore: NavItem[] = [];
  $effect(() => {
    const items = navItems;
    untrack(() => {
      if (navKey !== null) navKey = navFollow(navBefore, items, navKey);
      navBefore = items;
      if (inList) void followRow();
    });
  });

  async function followRow() {
    await tick();
    // A row being deleted is disabled, and holds the keyboard for nothing.
    const stuck = document.activeElement instanceof HTMLButtonElement && document.activeElement.disabled;
    if (inList && navKey !== null && (focusLost() || stuck)) navButton(navKey)?.focus();
  }

  /** Enter on a row, or its number or Alt+Left from anywhere: open the thread and go to
   *  its message box. Not the click's toggle, which would close the open
   *  thread again. */
  function openFromKeyboard(id: string, anywhere = false) {
    if (store.activeSessionId !== id) toggleSession(id, 1);
    else if (document.activeElement?.matches('[data-message-box] textarea')) return;
    handingOver = id;
    fromAnywhere = anywhere;
    focusMessageBox(id);
  }

  // The message box is there and has asked for the keyboard, which it takes
  // only from nothing: let go of the row, or of whatever has it.
  $effect(() => {
    const wanted = store.messageBoxFocus;
    if (!handingOver || wanted === handingOver) return;
    const id = handingOver;
    handingOver = null;
    if (wanted === null && store.activeSessionId === id) void letGo();
  });

  async function letGo() {
    const at = document.activeElement;
    const onRow = !!at?.closest('[data-nav-key]');
    const anywhere = fromAnywhere;
    if (!focusLost() && !onRow && !anywhere) return;
    inList = false;
    if (at instanceof HTMLElement) at.blur();
    await tick();
    await tick();
    // The box couldn't take it (a panel covers the chat).
    if (!focusLost()) return;
    if (anywhere && !onRow) {
      if (at instanceof HTMLElement) at.focus({ preventScroll: true });
      return;
    }
    inList = true;
    void followRow();
  }

  /** What opens from a row or a heading: its menu, and the dialogs. */
  let openedFromRow = $derived(!!(contextMenu || renamingSessionId || confirmDestroyId || confirmClose || confirmRemoveRepo
    || snoozeStore.request || groupStore.nameRequest || linkedStore.linkDialogFor));
  // Each gives the keyboard back to the row it opened from. If the thread has
  // moved to another row meanwhile, it goes there, or to the next row if it
  // has left the list.
  $effect(() => {
    if (!openedFromRow && inList) void followRow();
  });

  function navKeydown(e: KeyboardEvent) {
    if (!(e.target instanceof Element)) return;
    const key = e.target.closest<HTMLElement>('[data-nav-key]')?.dataset.navKey;
    if (key === undefined) return;
    inList = true;
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const to = navStep(navItems, key, e.key);
    if (to !== null) {
      e.preventDefault();
      navButton(to)?.focus();
      return;
    }
    const session = sessionById.get(navItems.find((i) => i.key === key)?.thread ?? '');
    if (!session || e.target !== navButton(key)) return;
    if (e.key === 'Enter' || e.key === ' ') {
      // Taken here, or the press would go on to the message box.
      e.preventDefault();
      if (!e.repeat) openFromKeyboard(session.id);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      // What the row's ✕ or bin does. Held down, it would go through the
      // threads one by one.
      if (e.repeat) return;
      if (store.isOpenTab(session)) requestClose([session.id]);
      else requestDestroy(session.id);
    } else if (e.key === 'F2') {
      e.preventDefault();
      if (!e.repeat) startRename(session.id, sessionLabel(session));
    }
  }

  /** A row's description for screen readers: its tooltip, then its keys.
   *  Spread on, as Svelte's types don't have aria-description yet. */
  function rowDescription(title: string, open: boolean) {
    return { 'aria-description': `${title.replaceAll('\n', '. ')}. ${open ? 'Delete closes it' : 'Delete deletes it, after asking'}, F2 renames it, and Shift+F10 opens its menu.` };
  }

  /** To the board or back. The button pressed goes with the sidebar's other
   *  shape, so the keyboard moves to the same one there. */
  function switchBoard() {
    if (boardStore.open) boardStore.showList();
    else boardStore.show();
    void keepFocus(...['[data-rail-board]', '[data-board-switch]'].map((s) => () => sidebar?.querySelector(s)));
  }

  /** Open follow-ups in the projects still here: a removed project's can't be started. */
  /** The open thread's skills, or the schedules (of the project picked). */
  function openSkills() {
    if (store.activeSessionId) skillsPanelStore.showThread();
    else skillsPanelStore.showScheduled(pickedProjectStore.path ?? undefined);
  }

  /** Right-click on a project's tile or its heading. */
  let tileMenu = $state<{ x: number; y: number; repo: string } | null>(null);
  function openProjectMenu(repo: string, e: MouseEvent) {
    tileMenu = { x: e.clientX, y: e.clientY, repo };
  }
  function tileMenuItems(repo: string) {
    if (!store.repos.includes(repo)) return [];
    return [
      { label: 'New thread', icon: 'add', action: () => openNewAgent(repo) },
      { label: 'Scheduled skills', action: () => skillsPanelStore.showScheduled(repo) },
      { label: 'Project settings', action: () => projectSettingsStore.open(repo) },
      { label: 'Remove project', icon: 'destroy', variant: 'destructive' as const, separator: true, action: () => requestRemoveRepo(repo) },
    ];
  }

  /** In place of a project's threads while its folder isn't there. */
  const MISSING_PROJECT = "This project's folder wasn't found. Its threads are kept: connect its drive or put the folder back, then restart Grove Bench.";

  let openFollowUps = $derived(followUpsStore.openCountIn(pickedProjectStore.path ? [pickedProjectStore.path] : store.repos));
  let followUpsLabel = $derived(openFollowUps === 0 ? 'Follow-ups' : `Follow-ups: ${openFollowUps} open`);

</script>

<svelte:window onkeydown={openNumbered} />

<aside
  bind:this={sidebar}
  aria-label="Threads"
  data-region
  class="relative border-r border-sidebar-border flex flex-col bg-sidebar shrink-0"
  style="width: {collapsed ? RAIL_WIDTH : sidebarWidth}px"
>
  <!-- Described once, for every row's ✕. -->
  <span id="close-conversation-hint" hidden>{CLOSE_HINT}</span>
  {#snippet cleanupButton()}
    <!-- While a clean-up runs (its dialog may be closed), the broom turns
         into a turning square; clicking shows the run's progress. -->
    <Button
      onclick={openCleanup}
      variant="quiet"
      size="sm"
      class="px-2 shrink-0"
      disabled={cleanupOff}
      title={cleanupOff ? "Clean up old threads: Grove Bench couldn't read which threads are open, pinned or to do. Restart it to try again."
        : cleaningUp ? `Removing old threads: ${cleanupStore.settled} of ${cleanupStore.total} done` : 'Clean up old threads'}
      aria-busy={cleaningUp}
    >
      {#if cleaningUp}
        <span class="flex size-4 items-center justify-center"><Pulse size="sm" motion="spin" /></span>
      {:else}
        <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m13 11 9-9"/><path d="M14.6 12.6c.8.8.9 2.1.2 3L10 22l-8-8 6.4-4.8c.9-.7 2.2-.6 3 .2Z"/><path d="m6.8 10.4 6.8 6.8"/><path d="m5 17 1.4-1.4"/></svg>
      {/if}
    </Button>
  {/snippet}
  {#snippet settingsButton()}
    <Button
      onclick={() => settingsStore.panelOpen = true}
      variant="quiet"
      size="sm"
      class="px-2 shrink-0"
      title="Settings (Ctrl+,)"
    >
      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>
    </Button>
  {/snippet}
  <!-- Bookmarks, follow-ups, memory, skills, clean-up and settings: down the rail. Open, the
       sidebar has the first four over the list and in its view menu -->
  {#snippet footerTools()}
    <Button
      onclick={() => bookmarkStore.toggleDrawer()}
      variant="quiet"
      size="sm"
      class="px-2 shrink-0"
      title="Bookmarks (Ctrl+B)"
    >
      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>
    </Button>
    <!-- Work agents left for later threads, with how many are open. -->
    <Button
      onclick={() => followUpsStore.toggleDrawer()}
      variant="quiet"
      size="sm"
      class="relative px-2 shrink-0"
      title={followUpsLabel}
      aria-label={followUpsLabel}
    >
      <ListTodoIcon class="size-4" />
      {#if openFollowUps > 0}
        <Badge tone="primary" variant="solid" count class="absolute -top-0.5 -right-0.5 pointer-events-none" aria-hidden="true">{openFollowUps > 99 ? '99+' : openFollowUps}</Badge>
      {/if}
    </Button>
    <Button
      onclick={() => memoryStore.panelOpen = true}
      variant="quiet"
      size="sm"
      class="px-2 shrink-0"
      title="Project memory"
    >
      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2c-1.5 0-3 .8-4 2s-1.5 3-2.5 3.5C4 8.5 3 10 3 12c0 1.5.5 3 1.5 4s1 2.5.5 3.5c.5 1.5 2 2.5 3.5 2.5H12"/><path d="M12 2c1.5 0 3 .8 4 2s1.5 2.5 2.5 3c1.5 1 2 2.5 2 4"/><path d="M12 2v20"/><path d="M12 8h5"/><path d="M12 14h4"/><circle cx="17.5" cy="8" r="1.2" fill="currentColor"/><circle cx="16.5" cy="14" r="1.2" fill="currentColor"/></svg>
    </Button>
        <Button
      onclick={openSkills}
      variant="quiet"
      size="sm"
      class="px-2 shrink-0"
      title="Skills: run, schedule and share them"
      aria-label="Skills"
    >
      <WandSparklesIcon class="size-4" />
    </Button>
    {@render cleanupButton()}
    {@render settingsButton()}
  {/snippet}

  <!-- A conversation's status: its grove character, or a dot in the same colour -->
  {#snippet statusMark(session: (typeof store.sessions)[number], isDestroying: boolean, repoColor: string | null)}
    {#if settingsStore.current.groveCharacters}
      <AgentSprite state={sessionSpriteState(session, isDestroying)} seed={session.id} projectColor={repoColor} />
    {:else}
      <StatusDot state={sessionSpriteState(session, isDestroying)} />
    {/if}
  {/snippet}

  <!-- A thread's row, in every view and under every heading -->
  {#snippet sessionRow(session: (typeof store.sessions)[number], opts: RowOpts, key: string)}
    {@const isDestroying = destroying.has(session.id)}
    {@const isStopped = session.status === 'stopped'}
    <!-- Faded a little while its agent is off, matching its character: asleep
         (back when opened), and a step further once closed. -->
    {@const spriteState = sessionSpriteState(session, isDestroying)}
    {@const restFade = spriteState === 'stopped' ? 'opacity-60' : spriteState === 'sleeping' ? 'opacity-70' : ''}
    {@const repoColor = getRepoColor(store.repos, session.repoPath, settingsStore.current.repoColors)}
    {@const ts = opts.age ? session.lastActiveAt ?? session.createdAt : null}
    {@const fullSubtitle = rowSubtitle(session)}
    <!-- What it asks of you, or that it failed, gets a line of its own under the name. -->
    {@const ask = fullSubtitle && (fullSubtitle.tone === 'waiting' || fullSubtitle.tone === 'failed') ? fullSubtitle : null}
    {@const subtitle = opts.doing && !ask ? fullSubtitle : null}
    {@const showProject = opts.project}
    {@const agentName = opts.agent ? agentsStore.get(session.agentType ?? agentsStore.defaultId)?.displayName ?? null : null}
    {@const pr = opts.pr ? prStore.getPr(session.id) : null}
    <!-- Shells and monitors its agent left running: their words, worked out once for the badge and the tooltip. -->
    {@const shells = describeShells(backgroundShells(session))}
    {@const changedCount = isStopped || !opts.changes ? 0 : gitStatusStore.getStatus(session.id).uncommitted ?? 0}
    {@const linkedNames = (session.linkedRepos ?? []).map((r) => store.nameInThread(session.id, r)).join(', ')}
    {@const label = opts.label ?? sessionRowLabel(session)}
    {@const snoozedUntil = snoozeStore.until(session.id)}
    {@const group = opts.group ? groupStore.groupOf(session.id) : null}
    {@const ship = rowShip(session)}
    {@const stage = ship?.track.stage ?? PLAIN_BRANCH}
    {@const branchIconLabel = (session.noGit ? 'In the project folder (no git)' : session.direct ? 'Direct (no worktree)' : 'Worktree') + (ship?.summary ? `: ${ship.summary}` : '')}
    {@const title = rowTitle(session.id, label, fullSubtitle, shells?.tooltip)}
    {@const number = rowNumbers.get(key)}
    {@const hinted = number !== undefined && showNumbers}
    <!-- The quick action is a sibling of the row button, not inside it: a
         button can't hold another. It isn't a Tab stop: from the keyboard,
         Delete does the same (navKeydown). -->
    <div
      class="relative group/session"
      data-nav-key={key}
      oncontextmenu={(e) => { if (isDestroying) { e.preventDefault(); return; } openContextMenu(e, session.id); }}
      role="presentation"
    >
      <button
        onclick={(e) => { if (!isDestroying) toggleSession(session.id, e.detail); }}
        disabled={isDestroying}
        draggable={!isDestroying}
        ondragstart={(e) => { e.dataTransfer?.setData(THREAD_DRAG_TYPE, session.id); }}
        aria-current={store.activeSessionId === session.id ? 'true' : undefined}
        tabindex={key === navStop ? 0 : -1}
        data-region-focus={key === navStop || undefined}
        aria-keyshortcuts={number ? `Control+${number}` : undefined}
        {...rowDescription(title, store.isOpenTab(session))}
        {title}
        class="w-full flex flex-col pl-4 pr-2 py-1.5 text-left transition-colors
          {isDestroying ? 'opacity-50 cursor-not-allowed' : store.activeSessionId === session.id ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/50'}
          {restFade}"
      >
        <!-- Line 1 is the conversation's name, so it gets the width; the project goes on line 2. -->
        <div class="w-full flex items-center gap-2 min-w-0">
          {@render statusMark(session, isDestroying, repoColor)}
          <!-- The header's PR icon (ShipIcon): its shape how far the branch
               has got, its colour the step that matters most, dimmed and
               pulsing as there. Grey like the header's when nothing
               stands out. Worktree or direct is in the tooltip. No git: no
               branch, so a folder. size-4 beside text-sm (docs/ui-kit.md). -->
          {#if session.noGit}
            <span class="flex shrink-0 text-muted-foreground" role="img" aria-label={branchIconLabel} title={branchIconLabel} data-ship-icon="folder">
              <FolderIcon class="size-4" aria-hidden="true" />
            </span>
          {:else}
            <ShipIcon
              {stage}
              stale={ship?.stale}
              alert={ship?.alert}
              iconClass="size-4"
              class="text-muted-foreground"
              role="img"
              aria-label={branchIconLabel}
              title={branchIconLabel}
              data-ship-icon={stage.icon}
              data-ship-state={stage.state}
            />
          {/if}
          <span dir="auto" class="text-sm truncate min-w-0 flex-1">{label}</span>
          {#if todoStore.has(session.id)}
            <span class="shrink-0 flex text-foreground/80" role="img" aria-label="To do" title="To do (right-click to clear)" data-row-todo><TodoMark /></span>
          {/if}
          {#if opts.pin && pinStore.has(session.id)}
            <span class="shrink-0 flex text-muted-foreground" role="img" aria-label="Pinned" title="Pinned (right-click to unpin)" data-row-pin><PinIcon class="size-3" aria-hidden="true" /></span>
          {/if}
          {#if snoozedUntil}
            <!-- In the age's place, and out of the way like it. -->
            <span
              class="shrink-0 text-micro text-muted-foreground {isDestroying ? '' : hinted ? 'invisible' : 'group-hover/session:invisible group-has-[:focus-visible]/session:invisible'}"
              title="Snoozed until {new Date(snoozedUntil).toLocaleString()}"
              data-row-snoozed
            >until {formatSnoozeTime(snoozedUntil, now)}</span>
          {:else if ts}
            <!-- Invisible, not hidden, while the quick action or the number sits over it, so the name doesn't reflow. -->
            <span
              class="shrink-0 text-micro text-muted-foreground {isDestroying ? '' : hinted ? 'invisible' : 'group-hover/session:invisible group-has-[:focus-visible]/session:invisible'}"
              title="{session.lastActiveAt ? 'Last active' : 'Created'} {new Date(ts).toLocaleString()}"
            >{formatAge(ts)}</span>
          {/if}
        </div>
        {#if ask && opts.doing}
          <div class="w-full {markColumn.indent} mt-1 min-w-0">
            <span
              dir="auto" class="block truncate px-1.5 py-0.5 text-caption text-foreground/90 {ask.tone === 'waiting' ? 'bg-status-attention/15' : 'bg-status-error/10'}"
              data-row-ask={ask.tone}
            >{ask.text}</span>
          </div>
        {/if}
        {#if group || agentName || showProject || subtitle || changedCount > 0 || shells || linkedNames || pr}
          <div class="w-full flex items-center gap-1.5 {markColumn.indent} mt-0.5 min-w-0">
            <span class="text-caption truncate min-w-0">
              {#if group}<span class="text-foreground/80" title="Group: {group.name}" data-row-group>{group.name}</span>{#if agentName || showProject || subtitle}<span class="text-muted-foreground/40">{' · '}</span>{/if}{/if}
              {#if agentName}<span class="text-muted-foreground" title="Agent: {agentName}" data-row-agent>{agentName}</span>{#if showProject || subtitle}<span class="text-muted-foreground/40">{' · '}</span>{/if}{/if}
              {#if showProject}
                <!-- A grove character carries the project colour on its laptop, so the square is only needed with the plain dot. -->
                {#if repoColor && !settingsStore.current.groveCharacters}<span class="inline-block w-1.5 h-1.5 align-middle mr-1" style="background-color: {repoColor}"></span>{/if}<span class="text-muted-foreground">{store.repoDisplayName(session.repoPath)}</span>{#if subtitle}<span class="text-muted-foreground/40">{' · '}</span>{/if}{/if}{#if subtitle}<span class={SUBTITLE_TONE_CLASS[subtitle.tone]}>{subtitle.text}</span>{/if}
            </span>
            {#if shells || changedCount > 0 || linkedNames || pr}
              <span class="ml-auto shrink-0 flex items-center gap-1.5" data-row-badges>
                {#if pr}
                  <Badge
                    tone="muted"
                    count
                    title="Pull request #{pr.number}{pr.title ? `: ${pr.title}` : ''}"
                    data-row-pr
                  >#{pr.number}</Badge>
                {/if}
                {#if linkedNames}
                  <!-- Other projects the thread works in, through their own worktrees. -->
                  <Badge
                    tone="muted"
                    count
                    role="img"
                    aria-label="Also works in {linkedNames}"
                    title="Also works in {linkedNames}, through its own worktree"
                    data-row-linked
                  ><Link2Icon aria-hidden="true" />{session.linkedRepos?.length}</Badge>
                {/if}
                {#if shells}
                  <!-- Commands the agent left running (a dev server, a
                       watcher, a monitor). Blue, as something still running
                       is (BRAND.md), but a still badge, not the dot: the
                       thread itself isn't working. -->
                  <Badge
                    tone="working"
                    count
                    role="img"
                    aria-label={shells.summary}
                    title={shells.tooltip}
                    data-row-shells
                  ><TerminalIcon aria-hidden="true" />{shells.count}</Badge>
                {/if}
                {#if changedCount > 0}
                  <Badge
                    tone="muted"
                    count
                    title="{changedCount} changed file{changedCount === 1 ? '' : 's'} in the worktree"
                  >±{changedCount}</Badge>
                {/if}
              </span>
            {/if}
          </div>
        {/if}
      </button>
      {#if !isDestroying}
        {#if !store.isOpenTab(session)}
          <!-- Closed session: delete (removes the worktree, after asking). -->
          <Button
            variant="quiet-destructive"
            size="icon-2xs"
            tabindex={-1}
            title="Delete thread"
            aria-label="Delete thread {label}"
            onclick={() => requestDestroy(session.id)}
            class="absolute top-1.5 right-2 opacity-0 group-hover/session:opacity-100 group-has-[:focus-visible]/session:opacity-100"
          >
            <!-- A bin, not an ✕: ✕ reads as "close", and this deletes. -->
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
          </Button>
        {:else}
          <!-- Open session (live, or restored and waiting to reconnect, like the
               context menu): close it (stops the agent but keeps it resumable). -->
          <Button
            variant="quiet"
            size="icon-2xs"
            tabindex={-1}
            title={`Close thread (Delete)\n${CLOSE_HINT}`}
            aria-label="Close thread {label}"
            aria-describedby="close-conversation-hint"
            onclick={() => requestClose([session.id])}
            class="absolute top-1.5 right-2 opacity-0 group-hover/session:opacity-100 group-has-[:focus-visible]/session:opacity-100"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
          </Button>
        {/if}
      {/if}
      <!-- Where the age is, and over the quick action. -->
      {#if hinted}<Kbd variant="key" class="absolute top-2 right-2 bg-muted text-foreground pointer-events-none" aria-hidden="true" data-thread-number>{number}</Kbd>{/if}
    </div>
  {/snippet}

  {#if collapsed}
    <!-- Rail: expand, search, the open conversations, the footer's buttons -->
    <div class="flex flex-col items-center gap-1 pt-3 pb-2 shrink-0 border-b border-sidebar-border" data-rail>
      {#if !onBoard}<PanelToggle panel="sidebar" label="sidebar" />{/if}
      <Button
        variant="quiet"
        size="icon-xs"
        onclick={() => store.finderOpen = true}
        title="Search threads (Ctrl+R)"
        aria-label="Search threads"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
      </Button>
    </div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="flex-1 overflow-y-auto overflow-x-hidden py-2" onkeydown={navKeydown}>
      <button
        type="button"
        onclick={openDraftRow}
        disabled={!draftStore.draft && !store.canCreate}
        class="w-full flex justify-center py-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed
          {draftStore.visible && !boardStore.open ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/50 disabled:hover:bg-transparent'}"
        title={draftStore.draft ? 'New thread, not started yet' : newConversationHint}
        aria-label={draftStore.draft ? 'New thread, not started yet' : 'New thread'}
        data-rail-draft
      >
        {#if draftStore.draft}
          <span class="w-2 h-2 border border-dashed border-muted-foreground"></span>
        {:else}
          <svg class="text-muted-foreground" xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>
        {/if}
      </button>
      {#if settingsStore.current.boardView}
        <button
          type="button"
          onclick={switchBoard}
          aria-pressed={boardStore.open}
          class="w-full flex justify-center py-2 transition-colors {boardStore.open ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/50'}"
          title={boardStore.open ? 'Back to the thread list' : 'Board: your open threads as cards by stage (alpha)'}
          aria-label="Board"
          data-rail-board
        >
          <SquareKanbanIcon class="size-3 text-muted-foreground" aria-hidden="true" />
        </button>
      {/if}
      <!-- Every open conversation: the triage filter isn't on the rail to explain a shorter list. -->
      {#each store.openConversations as session (session.id)}
        {@const isDestroying = destroying.has(session.id)}
        {@const isSleeping = sessionSpriteState(session, isDestroying) === 'sleeping'}
        {@const subtitle = rowSubtitle(session)}
        {@const name = `${store.repoDisplayName(session.repoPath)} / ${sessionRowLabel(session)}`}
        {@const shells = describeShells(backgroundShells(session))}
        {@const title = rowTitle(session.id, name, subtitle, shells?.tooltip)}
        {@const key = railKey(session.id)}
        {@const number = rowNumbers.get(key)}
        {@const hinted = number !== undefined && showNumbers}
        <button
          data-nav-key={key}
          tabindex={key === navStop ? 0 : -1}
          data-region-focus={key === navStop || undefined}
          aria-keyshortcuts={number ? `Control+${number}` : undefined}
          {...rowDescription(title, true)}
          onclick={(e) => { if (!isDestroying) toggleSession(session.id, e.detail); }}
          oncontextmenu={(e) => { if (isDestroying) { e.preventDefault(); return; } openContextMenu(e, session.id); }}
          disabled={isDestroying}
          aria-current={store.activeSessionId === session.id ? 'true' : undefined}
          {title}
          aria-label={shells ? `${name}, ${shells.summary}` : name}
          data-rail-session={session.id}
          class="relative w-full flex justify-center py-2 transition-colors
            {isDestroying ? 'opacity-50 cursor-not-allowed' : store.activeSessionId === session.id ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/50'}
            {isSleeping ? 'opacity-70' : ''}"
        >
          {@render statusMark(session, isDestroying, getRepoColor(store.repos, session.repoPath, settingsStore.current.repoColors))}
          {#if shells}
            <!-- The row's badge doesn't fit the rail: its icon, in the corner. -->
            <span class="absolute right-1.5 bottom-0.5 flex text-status-working" aria-hidden="true" data-rail-shells>
              <TerminalIcon class="size-2.5" />
            </span>
          {/if}
          {#if hinted}<Kbd variant="key" class="absolute top-0 left-0 bg-muted text-foreground pointer-events-none" aria-hidden="true" data-thread-number>{number}</Kbd>{/if}
        </button>
      {/each}
    </div>
    <div class="py-3 border-t border-sidebar-border flex flex-col items-center gap-1 shrink-0">
      {@render footerTools()}
    </div>
  {/if}

  {#if !collapsed}
    <ProjectTiles class="px-2 pt-2 shrink-0" onmenu={openProjectMenu} />
    <!-- What belongs to a project rather than a thread: the one picked, or
         all of them. -->
    <div class="flex items-center gap-1 px-2 pt-2 shrink-0" data-project-links>
      <Button variant="quiet" size="xs" onclick={() => followUpsStore.toggleDrawer()} title="Work agents left for later threads" aria-label={followUpsLabel}>
        {#if !compact}<ListTodoIcon />{/if}Follow-ups
        {#if openFollowUps > 0}<Badge tone="primary" count aria-hidden="true">{openFollowUps > 99 ? '99+' : openFollowUps}</Badge>{/if}
      </Button>
      <Button variant="quiet" size="xs" onclick={() => memoryStore.panelOpen = true} title="Project memory">
        {#if !compact}<NotebookTextIcon />{/if}Memory
      </Button>
      <Button variant="quiet" size="xs" onclick={openSkills} title="Skills: run, schedule and share them">
        {#if !compact}<WandSparklesIcon />{/if}Skills
      </Button>
    </div>

    <!-- Which view, with what changes it in its menu; then find, the board
         (alpha, Settings > General > Views) and New thread. -->
    <ViewBar store={sidebarViewsStore} facts={awake} ctx={viewCtx} loadDisplay={loadViewDisplay} displayTitle="Display: headings, order and what rows show">
      {#snippet menuExtra(close: () => void)}
        <button type="button" class={menuItem()} onclick={() => { close(); bookmarkStore.toggleDrawer(); }} title="Messages you bookmarked" data-menu-row>
          <BookmarkIcon /><span class="flex-1">Bookmarks</span><Kbd keys="Ctrl+B" />
        </button>
        <button type="button" class={menuItem()} onclick={() => { close(); addProjectStore.show(); }} data-menu-row><FolderPlusIcon />Add a project</button>
        <button type="button" class={menuItem()} onclick={() => { close(); groupStore.nameRequest = { kind: 'new' }; }} title="Threads in different projects that belong to one piece of work" data-menu-row>
          <LayersIcon />New group
        </button>
      {/snippet}
      {#snippet actions()}
        <Button variant="quiet" size="icon-xs" onclick={() => store.finderOpen = true} title="Search threads (Ctrl+R)" aria-label="Search threads"><SearchIcon /></Button>
        {#if settingsStore.current.boardView}
          <Button
            variant="quiet"
            size="icon-xs"
            onclick={switchBoard}
            title="Board: your open threads as cards by stage (alpha)"
            aria-label="Board"
            data-board-switch
          ><SquareKanbanIcon /></Button>
        {/if}
        <Button
          variant="subtle-primary"
          size={compact ? 'icon-xs' : 'xs'}
          class="ml-1 shrink-0"
          onclick={openDraftRow}
          disabled={!draftStore.draft && !store.canCreate}
          title={draftStore.draft ? 'Back to the thread you are writing (Ctrl+N)' : newConversationHint}
          aria-label="New thread"
          data-new-thread
        ><PlusIcon />{#if !compact}New{/if}</Button>
      {/snippet}
    </ViewBar>
    {#if aside}
      {@const list = aside}
      <div class="flex items-center gap-1 px-3 pt-1.5 text-caption text-muted-foreground" data-aside-list={list}>
        <span class="pl-2 mr-auto">{list === 'closed' ? 'Closed threads. Open one to carry on.' : 'Snoozed, soonest back first.'}</span>
        <Button variant="subtle" size="2xs" onclick={() => toggleAside(list)}>Back</Button>
      </div>
    {/if}
  {/if}

  <!-- Its rows and headings are one Tab stop (navKeydown). -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="flex-1 overflow-auto px-3 pt-2 pb-3 flex-col {collapsed ? 'hidden' : 'flex'}" data-view-list={view.id} onkeydown={navKeydown}>
    <div class="shrink-0">
      <!-- Status chips: what needs me, what is working, what finished while I was away,
           what is open and quiet, and what I flagged to come back to, among the view's
           threads. Click a chip to show only those; click it again to show all. For
           this run only: a view's own filters are what it saves. Wraps when the
           sidebar is too narrow for them all. Hidden until there is a thread. -->
      {#if store.sessions.length > 0 && chipFilters.length > 0}
      <!-- 9px, plus a chip's 1px border and 6px padding, puts the dots in line
           with the rows' status column, like the Threads heading below. -->
      <div class="flex flex-wrap items-center gap-1 mb-2 pl-2.25 pr-1" role="group" aria-label="Filter threads">
        {#each chipFilters as f (f)}
          {@const n = counts[f]}
          {@const active = triageFilter === f}
          <button
            type="button"
            onclick={() => toggleFilter(f)}
            aria-pressed={active}
            aria-label="{TRIAGE_FILTER_LABELS[f]} {n}"
            class="flex items-center gap-1 px-1.5 py-0.5 text-micro border transition-colors
              {active ? 'border-border bg-sidebar-accent text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50'}"
            title="{TRIAGE_FILTER_LABELS[f]}: {n}{active ? '. Click again to show all' : ''}"
          >
            {#if f === 'todo'}
              <TodoMark class="text-foreground/80 {n === 0 ? 'opacity-50' : ''}" />
            {:else}
              <!-- Only the dot fades at zero: faded text is too faint to read. -->
              <span class="w-1.5 h-1.5 shrink-0 {TRIAGE_DOT[f]} {n === 0 ? 'opacity-50' : ''}"></span>
            {/if}
            <!-- Narrow sidebar: dot and count only, the label is in the tooltip. -->
            {#if !compact}{TRIAGE_FILTER_LABELS[f]}{/if}
            <span class="text-muted-foreground">{n}</span>
          </button>
        {/each}
      </div>
      {/if}

      {#if draftStore.draft}
        {@const draft = draftStore.draft}
        {@const draftGroup = draftStore.groupName}
        <!-- The draft conversation: not started, so nothing exists yet. -->
        <button
          type="button"
          onclick={openDraftRow}
          class="w-full flex flex-col pl-4 pr-2 py-1.5 text-left transition-colors {draftStore.visible && !boardStore.open ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/50'}"
          title="New thread, not started yet"
          data-nav-key="draft"
          tabindex={navStop === 'draft' ? 0 : -1}
          data-region-focus={navStop === 'draft' || undefined}
          data-draft-row
        >
          <span class="w-full flex items-center gap-2 min-w-0">
            <span class="{markColumn.lead} shrink-0 flex"><span class="w-2 h-2 shrink-0 border border-dashed border-muted-foreground"></span></span>
            <span dir="auto" class="text-sm truncate min-w-0 flex-1 italic text-muted-foreground">{draftTitle(draft.text)}</span>
            <span class="text-micro text-muted-foreground shrink-0">draft</span>
          </span>
          {#if store.repos.length > 1 || draftGroup}
            <span class="{markColumn.indent} mt-0.5 text-caption text-muted-foreground truncate">{#if draftGroup}<span class="text-foreground/80">{draftGroup}</span>{#if store.repos.length > 1}<span class="text-muted-foreground/40">{' · '}</span>{/if}{/if}{#if store.repos.length > 1}{store.repoDisplayName(draft.repoPath)}{/if}</span>
          {/if}
        </button>
      {/if}

      {#if layout.kind === 'flat'}
        {#each layout.threads as t (t.id)}
          {@const session = sessionById.get(t.id)}
          {#if session}{@render sessionRow(session, rowOpts(), rowKey('', t.id))}{/if}
        {/each}
      {:else}
        {#each layout.groups as g (g.key)}
          {@const folded = sidebarViewsStore.isFolded(g.key)}
          <div class="mt-2" data-view-group={g.key}>
            <SidebarViewHeading
              field={g.field}
              value={g.value}
              label={g.label}
              count={g.threads.length}
              counts={headingCounts(g.key)}
              {folded}
              navKey={headingKey(g.key)}
              tabStop={navStop === headingKey(g.key)}
              ontoggle={() => sidebarViewsStore.toggleFold(g.key)}
              onremoveproject={requestRemoveRepo}
              onnewthread={openNewAgent}
              onclosethreads={requestClose}
              onprojectmenu={openProjectMenu}
            />
            {#if !folded}
              {#if g.subgroups}
                {#each g.subgroups as sub (sub.key)}
                  {#if sub.showHeading}
                    {@const subFolded = sidebarViewsStore.isFolded(sub.key)}
                    <SidebarViewHeading
                      field={sub.field}
                      value={sub.value}
                      label={sub.label}
                      count={sub.threads.length}
                      counts={headingCounts(sub.key)}
                      folded={subFolded}
                      navKey={headingKey(sub.key)}
                      tabStop={navStop === headingKey(sub.key)}
                      level={2}
                      ontoggle={() => sidebarViewsStore.toggleFold(sub.key)}
                      onremoveproject={requestRemoveRepo}
                      onnewthread={openNewAgent}
                      onclosethreads={requestClose}
                      onprojectmenu={openProjectMenu}
                    />
                    {#if !subFolded}
                      <div class="pl-3">
                        {#each sub.threads as t, i (t.id)}
                          {@const session = sessionById.get(t.id)}
                          {#if session}{@render sessionRow(session, rowOpts(branchRowLabel(sub, t, i)), rowKey(sub.key, t.id))}{/if}
                        {/each}
                      </div>
                    {/if}
                  {:else}
                    {#each sub.threads as t (t.id)}
                      {@const session = sessionById.get(t.id)}
                      {#if session}{@render sessionRow(session, rowOpts(), rowKey(sub.key, t.id))}{/if}
                    {/each}
                  {/if}
                {/each}
              {:else}
                {#each g.threads as t (t.id)}
                  {@const session = sessionById.get(t.id)}
                  {#if session}{@render sessionRow(session, rowOpts(null, g.field === 'pinned'), rowKey(g.key, t.id))}{/if}
                {/each}
              {/if}
              {#if g.threads.length === 0 && g.field === 'project' && store.isMissingProject(g.value)}
                <p class="text-xs text-muted-foreground pl-4 py-1">{MISSING_PROJECT}</p>
              {:else if g.threads.length === 0}
                <p class="text-xs text-muted-foreground pl-4 py-1">
                  {threadsElsewhere(g) ?? (triageFilter === 'all' ? `No threads${g.field === 'project' ? ' in this project' : ''}` : `No threads match "${TRIAGE_FILTER_LABELS[triageFilter]}"`)}
                </p>
              {/if}
            {/if}
          </div>
        {/each}
      {/if}

      <!-- With no chip the draft row is enough; a chip or a filter says why the list is short. -->
      {#if layout.total === 0}
        {#if pickedProjectStore.path && store.isMissingProject(pickedProjectStore.path)}
          {#if layout.kind === 'flat' || layout.groups.length === 0}
            <p class="text-xs text-muted-foreground pl-4 py-1">{MISSING_PROJECT}</p>
          {/if}
        {:else if triageFilter === 'todo' && counts.todo === 0}
          <p class="text-xs text-muted-foreground pl-4 py-1">No threads to do. Right-click one and choose Mark as To Do to come back to it later.</p>
        {:else if triageFilter !== 'all'}
          <p class="text-xs text-muted-foreground pl-4 py-1">No threads match "{TRIAGE_FILTER_LABELS[triageFilter]}"</p>
        {:else if store.sessions.length > 0 && (layout.kind === 'flat' || layout.groups.length === 0)}
          <p class="text-xs text-muted-foreground pl-4 py-1">{pickedProjectStore.path ? `No threads here in ${store.repoDisplayName(pickedProjectStore.path)}` : aside === 'closed' ? 'No closed threads' : aside === 'snoozed' ? 'No snoozed threads' : 'No threads in this view'}{!aside && snoozedInView.length > 0 ? ` (${snoozedInView.length} snoozed)` : ''}</p>
        {/if}
      {/if}

      {#if store.reposProblem}
        <p class="text-xs text-destructive pl-4 pr-2 mt-2">Your projects and threads couldn't be read.</p>
      {:else if store.repos.length === 0}
        <p class="text-xs text-muted-foreground pl-4 mt-2">Add a project to get started.</p>
      {/if}
      <!-- Grouped by project: adding one goes where the projects are, as it was
           under the Projects heading. It is in the view menu too. -->
      {#if !store.reposProblem && (view.groupBy === 'project' || store.repos.length === 0)}
        <button
          type="button"
          onclick={() => addProjectStore.show()}
          class="w-full flex items-center gap-2 pl-4 pr-2 py-1.5 mt-1 text-left text-xs text-muted-foreground transition-colors hover:text-foreground hover:bg-sidebar-accent/50"
          data-add-project
        >
          <span class="{markColumn.lead} shrink-0 flex"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg></span>
          Add a project
        </button>
      {/if}

      <!-- PRs asking you for a review that have no thread yet: not threads,
           so not part of any view. -->
      <ReviewRequests />
    </div>
  </div>

  <GroupNameDialog />
  <SnoozeDialog onsnooze={snoozeThread} />

  <!-- Bottom controls -->
  <div class="px-3 py-2 border-t border-sidebar-border {collapsed ? 'hidden' : 'flex'} items-center gap-0.5">
    <Button
      variant="quiet"
      size="xs"
      class={aside === 'closed' ? 'bg-sidebar-accent text-foreground' : ''}
      onclick={() => toggleAside('closed')}
      disabled={closedCount === 0 && aside !== 'closed'}
      aria-pressed={aside === 'closed'}
      aria-label={footCompact ? `${closedCount} closed` : undefined}
      title={aside === 'closed' ? 'Back to the view' : 'List the closed threads'}
      data-closed-toggle
    >{#if footCompact}<ArchiveIcon />{closedCount}{:else}{closedCount} closed{/if}</Button>
    {#if snoozedShown}
      <Button
        variant="quiet"
        size="xs"
        class={aside === 'snoozed' ? 'bg-sidebar-accent text-foreground' : ''}
        onclick={() => toggleAside('snoozed')}
        aria-pressed={aside === 'snoozed'}
        aria-label={footCompact ? `${snoozedFacts.length} snoozed` : undefined}
        title={aside === 'snoozed' ? 'Back to the view' : 'List the snoozed threads'}
        data-snoozed-toggle
      >{#if footCompact}<AlarmClockIcon />{snoozedFacts.length}{:else}{snoozedFacts.length} snoozed{/if}</Button>
    {/if}
    <span class="mr-auto"></span>
    {@render cleanupButton()}
    {@render settingsButton()}
    <PanelToggle panel="sidebar" label="sidebar" />
  </div>

  <!-- Resize handle: drag it, or use the arrow keys on it (persisted). Last,
       so the sidebar's own controls come first. A focusable separator is a
       widget (ARIA), which Svelte doesn't know. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    onpointerdown={startResize}
    onkeydown={resizeKeydown}
    role="separator"
    tabindex="0"
    aria-orientation="vertical"
    aria-label="Sidebar width"
    aria-valuenow={sidebarWidth}
    aria-valuemin={SIDEBAR_MIN}
    aria-valuemax={SIDEBAR_MAX}
    class="absolute top-0 right-0 w-1.5 h-full cursor-col-resize z-10 -mr-0.5 {collapsed ? 'hidden' : ''}
      {resizing ? 'bg-primary/40' : 'hover:bg-primary/25'} outline-none focus-visible:bg-ring transition-colors"
    title="Drag to resize the sidebar, or use the arrow keys"
  ></div>
</aside>


{#if settingsOpened}
  {#await loadSettingsPanel() then SettingsPanel}
    <SettingsPanel open={settingsStore.panelOpen} onclose={() => settingsStore.panelOpen = false} />
  {/await}
{/if}
{#if memoryOpened}
  {#await loadMemoryPanel() then MemoryPanel}
    <MemoryPanel open={memoryStore.panelOpen} onclose={() => memoryStore.panelOpen = false} />
  {/await}
{/if}

<!-- Keyed, so a right-click while one is open opens it afresh. -->
{#key tileMenu}
  {#if tileMenu}
    <ContextMenu x={tileMenu.x} y={tileMenu.y} items={tileMenuItems(tileMenu.repo)} label="Project actions" onclose={() => tileMenu = null} />
  {/if}
{/key}

{#key contextMenu}
  {#if contextMenu}
    <ContextMenu
      x={contextMenu.x}
      y={contextMenu.y}
      items={getContextMenuItems(contextMenu.sessionId)}
      label="Thread actions"
      onclose={() => contextMenu = null}
    />
  {/if}
{/key}

<!-- Rename dialog -->
{#if renamingSessionId}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) renamingSessionId = null; }}>
    <Dialog.Content class="max-w-xs">
      <Dialog.Header>
        <Dialog.Title>Rename Thread</Dialog.Title>
      </Dialog.Header>
      <!-- svelte-ignore a11y_autofocus -->
      <input
        type="text"
        bind:value={renameValue}
        onkeydown={handleRenameKeydown}
        aria-label="Thread name"
        class="w-full text-sm bg-card border border-border px-2 py-1.5 text-foreground focus:outline-none focus:border-primary"
        autofocus
      />
      {#if renameError}
        <span class="text-xs text-destructive">{renameError}</span>
      {/if}
      <Dialog.Footer>
        <Button variant="secondary" onclick={() => renamingSessionId = null}>Cancel</Button>
        <Button onclick={confirmRename}>Rename</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Clean up old sessions dialog -->
{#if showCleanup}
  <!-- Closing it while removing only hides it: the run carries on
       (cleanupStore), the sidebar's clean-up button shows it, and a toast
       says when it's done (CleanupToast). -->
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) showCleanup = false; }}>
    <Dialog.Content class="max-w-md">
      <Dialog.Header>
        <Dialog.Title>Clean Up Old Threads</Dialog.Title>
        <Dialog.Description>
          {#if cleanupStore.run}
            You can close this: removal carries on, and you'll be told when it's done.
          {:else}
            Removing a thread kills its shell and deletes its worktree. Branches are kept unless you choose otherwise. Threads that have uncommitted changes, are marked To do or are pinned are flagged and left unselected.
          {/if}
        </Dialog.Description>
      </Dialog.Header>

      {#if cleanupStore.run}
        {@const run = cleanupStore.run}
        <div class="flex flex-col gap-2">
          <div class="text-xs text-muted-foreground" aria-live="polite">
            {cleanupStore.settled} of {cleanupStore.total} done
          </div>
          <div
            role="progressbar"
            aria-label="Clean-up progress"
            aria-valuemin={0}
            aria-valuemax={cleanupStore.total}
            aria-valuenow={cleanupStore.settled}
            class="h-1 bg-muted" data-block="empty"
          >
            <div class="h-full bg-status-working transition-[width] duration-200" data-block="full" style="width: {cleanupProgressPct}%"></div>
          </div>
          <ul class="flex flex-col gap-1 max-h-64 overflow-auto" aria-label="Threads being removed">
            {#each run.items as item (item.id)}
              <li class="flex items-center gap-2 px-2 py-1.5 bg-card border border-border" data-testid="cleanup-item-{item.id}" data-state={item.state}>
                <span class="flex size-3 shrink-0 items-center justify-center">
                  {#if item.state === 'removing'}
                    <Pulse size="sm" motion="spin" />
                  {:else if item.state === 'done'}
                    <CheckIcon class="size-3 text-green-400" />
                  {:else if item.state === 'failed'}
                    <XIcon class="size-3 text-red-400" />
                  {:else if item.state === 'skipped'}
                    <MinusIcon class="size-3 text-muted-foreground" />
                  {:else}
                    <Pulse size="xs" tone="muted" motion="none" />
                  {/if}
                </span>
                <div class="min-w-0 flex-1">
                  <div dir="auto" class="text-sm text-foreground truncate">{item.label}</div>
                  <div class="text-xs text-muted-foreground truncate" title={item.error}>
                    {item.project} ·
                    {#if item.state === 'removing'}
                      removing…
                    {:else if item.state === 'done'}
                      removed
                    {:else if item.state === 'failed'}
                      <span class="text-red-400">couldn't remove: {item.error}</span>
                    {:else if item.state === 'skipped'}
                      left alone: opened again
                    {:else}
                      waiting
                    {/if}
                  </div>
                </div>
              </li>
            {/each}
          </ul>
        </div>
      {:else}
      <div class="flex items-center gap-2">
        <Label for="cleanup-days" class="shrink-0">Inactive for</Label>
        <input
          id="cleanup-days"
          aria-describedby="cleanup-days-unit"
          type="number"
          min="0"
          bind:value={cleanupDays}
          class="w-16 text-sm bg-card border border-border px-2 py-1 text-foreground focus:outline-none focus:border-primary"
        />
        <span id="cleanup-days-unit" class="text-xs text-muted-foreground">days</span>
        <Segmented.Root
          value={cleanupPresetValue}
          onValueChange={(v) => cleanupDays = v}
          aria-label="Inactive for"
          class="ml-1"
        >
          {#each cleanupDayPresets as d (d)}
            <Segmented.Item value={String(d)}>{d}</Segmented.Item>
          {/each}
        </Segmented.Root>
      </div>

      {#if cleanupCandidates.length === 0}
        <p class="text-sm text-muted-foreground py-2">No closed threads inactive for {cleanupDaysNum} days.</p>
      {:else}
        <div class="flex items-center justify-between text-xs text-muted-foreground">
          <span>{cleanupSelectedIds.length} of {cleanupCandidates.length} selected</span>
          <span class="flex items-center gap-2">
            <Button
              variant="quiet"
              size="inline"
              onclick={cleanupSelectAllClean}
              class="hover:underline"
              title="Tick every listed thread that isn't marked To do or pinned and has no uncommitted changes or commits that would go with it"
            >
              {cleanupSelectAllLabel}
            </Button>
            {#if cleanupGhAvailable}
              <span class="text-muted-foreground/40" aria-hidden="true">·</span>
              <!-- Purple, as merged pull requests are everywhere. -->
              <Button
                variant="link"
                size="inline"
                onclick={cleanupSelectMerged}
                disabled={cleanupMergedCount === 0}
                class="text-purple-400 hover:text-purple-300 disabled:no-underline"
                title="Tick only threads whose pull request has been merged (and that aren't marked To do or pinned and have no uncommitted changes or commits that would go with them)"
              >
                Select merged ({cleanupMergedCount})
              </Button>
            {/if}
          </span>
        </div>
        <div class="flex flex-col gap-1 max-h-64 overflow-auto">
          {#each cleanupCandidates as session (session.id)}
            {@const pr = cleanupPrOf(session.id)}
            {@const prFlag = pr ? prStateFlag(pr) : null}
            <label class="flex items-center gap-2 px-2 py-1.5 bg-card border border-border cursor-pointer">
              <input
                type="checkbox"
                checked={cleanupSelection[session.id] ?? false}
                onchange={(e) => cleanupSelection[session.id] = e.currentTarget.checked}
              />
              <div class="min-w-0 flex-1">
                <div dir="auto" class="text-sm text-foreground truncate" title={session.branch}>
                  {sessionRowLabel(session)}
                </div>
                <div class="text-xs text-muted-foreground">
                  {repoShortName(session.repoPath)} · {relativeAge(session.ts)}
                  {#if pr && prFlag}
                    <span class="{prFlag.colorClass} font-medium" title={pr.title ? `${pr.title} (${pr.url})` : pr.url} data-testid="cleanup-pr-{session.id}">· PR #{pr.number} {prFlag.label}</span>
                  {:else if cleanupPr[session.id] === null}
                    <span data-testid="cleanup-pr-{session.id}">· no PR</span>
                  {:else if cleanupPr[session.id] === 'unknown'}
                    <span title="The GitHub CLI could not look up this branch's pull request (offline or not logged in)" data-testid="cleanup-pr-{session.id}">· PR unknown</span>
                  {/if}
                  {#if todoStore.has(session.id)}
                    <span class="text-foreground/80 font-medium" title="Marked To do in the sidebar" data-testid="cleanup-todo-{session.id}">· to do</span>
                  {/if}
                  {#if pinStore.has(session.id)}
                    <span class="text-foreground/80 font-medium" title="Pinned in the sidebar" data-testid="cleanup-pinned-{session.id}">· pinned</span>
                  {/if}
                  {#if cleanupStatusUnknown[session.id]}
                    <span class="text-amber-500 font-medium" title="Git couldn't read this worktree's status, so it may have uncommitted changes">· changes unknown</span>
                  {:else if cleanupDirty[session.id] && !cleanupCopies[session.id]?.only}
                    <span class="text-amber-500 font-medium">· uncommitted changes</span>
                  {/if}
                  {#if cleanupCopies[session.id]}
                    <span class="text-amber-500 font-medium" title="Copied from the project, and not the same as there: it may have changed here or in the project. Git ignores {cleanupCopies[session.id].files.length === 1 ? 'it' : 'them'}, so no branch has what is here" data-testid="cleanup-copies-{session.id}">· {nameList(cleanupCopies[session.id].files)} {cleanupCopies[session.id].files.length === 1 ? 'differs' : 'differ'} from the project's</span>
                  {/if}
                  {#if cleanupIgnored[session.id]}
                    <span title={cleanupIgnored[session.id].join('\n')} data-testid="cleanup-ignored-{session.id}">· ignored files go too: {nameList(cleanupIgnored[session.id])}</span>
                  {/if}
                  {#if cleanupLoose[session.id]}
                    <span class="text-amber-500 font-medium" title="Made while no branch was checked out. Removing the thread can lose them, even with its branch kept" data-testid="cleanup-loose-{session.id}">· {cleanupLoose[session.id]} {cleanupLoose[session.id] === 1 ? 'commit' : 'commits'} on no branch</span>
                  {/if}
                  {#if cleanupSubmodule[session.id]}
                    <span class="text-amber-500 font-medium" title="Its submodules, and any other repositories inside it, go with the thread. Unless you've pushed them, removing it can lose them, even with its branch kept" data-testid="cleanup-submodule-{session.id}">· {cleanupSubmodule[session.id]} {cleanupSubmodule[session.id] === 1 ? 'commit or stash' : 'commits or stashes'} not pushed from a repository inside it</span>
                  {/if}
                  {#if cleanupDeleteBranches && !session.direct}
                    {@const unmerged = cleanupUnmerged[session.id]}
                    {#if unmerged === null}
                      <span class="text-amber-500 font-medium" title="Git couldn't check this branch for commits that aren't on its base branch yet" data-testid="cleanup-commits-{session.id}">· commits unknown</span>
                    {:else if unmerged && unmerged.count > 0}
                      <span class="text-amber-500 font-medium" title="Unless you've pushed them, deleting the branch can lose them" data-testid="cleanup-commits-{session.id}">· {unmerged.count} {unmerged.count === 1 ? 'commit' : 'commits'} not on {unmerged.base}</span>
                    {/if}
                    {#if unmerged && unmerged.linked > 0}
                      <span class="text-amber-500 font-medium" title="On the branches this thread made in the other projects it works in. Unless you've pushed them, deleting the branches can lose them" data-testid="cleanup-linked-commits-{session.id}">· {unmerged.linked} {unmerged.linked === 1 ? 'commit' : 'commits'} in linked projects</span>
                    {/if}
                  {/if}
                </div>
              </div>
            </label>
          {/each}
        </div>
        <label class="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer">
          <Checkbox bind:checked={cleanupDeleteBranches} />
          Also delete their branches
        </label>
      {/if}
      {/if}

      {#if !cleanupStore.run}
        <p class="text-xs text-muted-foreground">
          To get space back and keep the threads, delete only their packages in
          <Button variant="link" size="inline" onclick={() => { showCleanup = false; diskSpaceStore.show(); }}>Disk space</Button>.
        </p>
      {/if}

      <Dialog.Footer>
        {#if cleanupStore.run}
          <Button variant="secondary" onclick={() => showCleanup = false}>Hide</Button>
        {:else}
          <Button variant="secondary" onclick={() => showCleanup = false}>Cancel</Button>
          <Button
            variant="destructive"
            disabled={cleanupSelectedIds.length === 0 || cleanupCommitsPending}
            onclick={() => confirmCleanup = true}
          >
            {cleanupCommitsPending
              ? 'Checking commits…'
              : `Remove ${cleanupSelectedIds.length} ${cleanupSelectedIds.length === 1 ? 'thread' : 'threads'}`}
          </Button>
        {/if}
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Clean-up confirmation -->
{#if confirmCleanup}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) confirmCleanup = false; }}>
    <Dialog.Content class="max-w-xs">
      <Dialog.Header>
        <Dialog.Title>Remove Threads?</Dialog.Title>
        <Dialog.Description>
          Permanently remove {cleanupSelectedIds.length} {cleanupSelectedIds.length === 1 ? 'thread' : 'threads'} and {cleanupSelectedIds.length === 1 ? 'its worktree' : 'their worktrees'}{cleanupDeleteBranches ? ', and delete their branches' : ' (branches are kept)'}?
          {cleanupSelectedIds.length === 1 ? 'Its conversation goes' : 'Their conversations go'} too, and can't be brought back.
          {#if cleanupSelectedDirtyCount > 0}
            <span class="text-amber-500 font-medium">
              {cleanupSelectedDirtyCount} of them {cleanupSelectedDirtyCount === 1 ? 'has' : 'have'} uncommitted changes that will be lost.
            </span>
          {/if}
          {#if cleanupSelectedLooseCount > 0}
            <span class="text-amber-500 font-medium">
              {cleanupSelectedLooseCount} of them {cleanupSelectedLooseCount === 1 ? 'has' : 'have'} work on no branch, or not pushed from a repository inside {cleanupSelectedLooseCount === 1 ? 'it' : 'them'}, which can be lost even when branches are kept.
            </span>
          {/if}
          {#if cleanupSelectedTodoCount > 0}
            <span class="text-foreground font-medium">
              {cleanupSelectedTodoCount} of them {cleanupSelectedTodoCount === 1 ? 'is' : 'are'} marked To do.
            </span>
          {/if}
          {#if cleanupSelectedPinnedCount > 0}
            <span class="text-foreground font-medium">
              {cleanupSelectedPinnedCount} of them {cleanupSelectedPinnedCount === 1 ? 'is' : 'are'} pinned.
            </span>
          {/if}
          {#if cleanupDeleteBranches && cleanupSelectedUnmergedCount > 0}
            <span class="text-amber-500 font-medium">
              {#if cleanupSelectedUnmergedCount === 1}
                1 of them has commits that aren't on its base branch yet. Unless you've pushed them, deleting its branch can lose them.
              {:else}
                {cleanupSelectedUnmergedCount} of them have commits that aren't on their base branch yet. Unless you've pushed them, deleting their branches can lose them.
              {/if}
            </span>
          {/if}
          {#if cleanupDeleteBranches && cleanupSelectedCommitsUnknown > 0}
            <span class="text-amber-500 font-medium">
              Couldn't check {cleanupSelectedCommitsUnknown} of them for commits that aren't on the base branch yet.
            </span>
          {/if}
        </Dialog.Description>
      </Dialog.Header>
      <Dialog.Footer>
        <Button variant="secondary" onclick={() => confirmCleanup = false}>Cancel</Button>
        <Button variant="destructive" onclick={runCleanup}>Remove</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Close confirmation: only asked when a conversation is working -->
{#if confirmClose}
  {@const { ids } = confirmClose}
  {@const one = ids.length === 1 ? store.sessions.find((s) => s.id === ids[0]) : null}
  {@const warning = closeWarning(confirmClose, !!one)}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) confirmClose = null; }}>
    <Dialog.Content class="max-w-sm">
      <Dialog.Header>
        <Dialog.Title>{ids.length === 1 ? 'Close thread?' : `Close ${ids.length} threads?`}</Dialog.Title>
        <Dialog.Description>
          {#if one}
            <span class="text-foreground font-medium">{sessionRowLabel(one)}</span> {warning.why}.
            {warning.then} You can open it again later.
          {:else}
            {warning.why}.
            {warning.then} You can open them again later.
          {/if}
        </Dialog.Description>
      </Dialog.Header>
      <Dialog.Footer>
        <Button variant="secondary" onclick={() => confirmClose = null}>Cancel</Button>
        <Button variant="destructive" onclick={closeConfirmed}>Stop and close</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Delete conversation confirmation dialog -->
{#if confirmDestroyId}
  {@const session = store.sessions.find(s => s.id === confirmDestroyId)}
  {@const branch = session?.branch ?? 'unknown'}
  {#snippet name()}{#if session}<span class="text-foreground font-medium">{sessionRowLabel(session)}</span>{:else}the thread{/if}{/snippet}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) confirmDestroyId = null; }}>
    <Dialog.Content class="max-w-sm">
      <Dialog.Header>
        <Dialog.Title>Delete thread?</Dialog.Title>
        <Dialog.Description>
          {#if session?.noGit}
            This stops {@render name()} and removes it. It worked in the project folder itself, so no files are deleted.
          {:else if session?.direct}
            This stops {@render name()} and removes it. It worked in the project folder on
            <span class="text-foreground font-medium">{branch}</span>, so no files are deleted.
          {:else}
            This removes {@render name()} and its copy of the project (the worktree for
            <span class="text-foreground font-medium">{branch}</span>).
          {/if}
          Its conversation goes too, and can't be brought back.
        </Dialog.Description>
      </Dialog.Header>
      {#if !session?.direct}
        {#if destroyCheckFailed.uncommitted}
          <p class="text-xs text-amber-500 mt-3" role="alert">
            Couldn't check the worktree for uncommitted changes. Any it has will be lost.
          </p>
        {:else if destroyUncommitted}
          <p class="text-xs text-amber-500 mt-3" role="alert">
            {destroyUncommitted} {destroyUncommitted === 1 ? 'file has' : 'files have'} uncommitted changes that will be lost.
          </p>
        {/if}
        {#if destroyLoose}
          <p class="text-xs text-amber-500 mt-2" role="alert" data-testid="destroy-loose">
            {destroyLoose} {destroyLoose === 1 ? "commit in the worktree isn't" : "commits in the worktree aren't"} on any branch, so deleting the
            thread can lose {destroyLoose === 1 ? 'it' : 'them'} even if you keep {branch}. To keep {destroyLoose === 1 ? 'it' : 'them'}, make a branch there first.
          </p>
        {/if}
        {#if destroySubmodule}
          <p class="text-xs text-amber-500 mt-2" role="alert" data-testid="destroy-submodule">
            {destroySubmodule} {destroySubmodule === 1 ? 'commit or stash' : 'commits or stashes'} in its submodules, or in other repositories inside it, {destroySubmodule === 1 ? "isn't" : "aren't"} pushed, so deleting the
            thread can lose {destroySubmodule === 1 ? 'it' : 'them'} even if you keep {branch}. To keep {destroySubmodule === 1 ? 'it' : 'them'}, commit and push from there first.
          </p>
        {/if}
        {#if destroyIgnored.length > 0}
          <p class="text-xs text-muted-foreground mt-2" title={destroyIgnored.join('\n')} data-testid="destroy-ignored">
            Files git ignores go too: {nameList(destroyIgnored)}.
          </p>
        {/if}
        <label class="flex items-center gap-2 text-sm text-muted-foreground mt-3 cursor-pointer">
          <Checkbox bind:checked={deleteBranchOnDestroy} />
          Also delete the branch
        </label>
        {#if deleteBranchOnDestroy && destroyCheckFailed.unmerged && destroyMissingBase}
          <p class="text-xs text-amber-500 mt-2" role="alert">
            This project has no branch named {destroyMissingBase}, so {branch} couldn't be checked for commits that
            aren't on it. If it uses another, change Base branch in Settings (Projects). Unless
            you've pushed them, deleting the branch can lose them.
          </p>
        {:else if deleteBranchOnDestroy && destroyCheckFailed.unmerged}
          <p class="text-xs text-amber-500 mt-2" role="alert">
            Couldn't check whether {branch} has commits that aren't on its base branch. Unless you've pushed
            them, deleting the branch can lose them.
          </p>
        {:else if deleteBranchOnDestroy && destroyUnmerged?.count}
          <p class="text-xs text-amber-500 mt-2" role="alert">
            {destroyUnmerged.count} {destroyUnmerged.count === 1 ? 'commit' : 'commits'} on {branch}
            {destroyUnmerged.count === 1 ? "isn't" : "aren't"} on {destroyUnmerged.base} yet. Unless you've pushed
            {destroyUnmerged.count === 1 ? 'it' : 'them'}, deleting the branch can lose {destroyUnmerged.count === 1 ? 'it' : 'them'}.
          </p>
        {:else if deleteBranchOnDestroy && destroyUnmerged?.mergedIn}
          <p class="text-xs text-muted-foreground mt-2" role="status">
            Everything on {branch} was merged into {destroyUnmerged.base} in #{destroyUnmerged.mergedIn}.
          </p>
        {/if}
        {#if destroyCheckFailed.linked}
          <p class="text-xs text-amber-500 mt-2" role="alert" data-testid="destroy-linked-failed">
            Couldn't check this thread's worktrees of other projects for uncommitted changes. They go with it, and any changes they have will be lost.
          </p>
        {:else if destroyLinked}
          {#if deleteBranchOnDestroy && destroyCheckFailed.linkedUnmerged}
            <p class="text-xs text-amber-500 mt-2" role="alert" data-testid="destroy-linked-unmerged-failed">
              Couldn't check the branches in this thread's other projects for commits that aren't on their default branch. Unless you've pushed them, deleting the branches can lose them.
            </p>
          {/if}
          {#each destroyLinked as link (link.repoPath)}
            {@const name = store.nameInThread(confirmDestroyId ?? '', link.repoPath)}
            {#if link.missing}
              <p class="text-xs text-muted-foreground mt-2" data-testid="destroy-linked-gone">
                Its worktree of {name} was deleted already, so there are no files to lose there.{#if deleteBranchOnDestroy}{' '}The branch there only goes if it's merged.{/if}
              </p>
            {/if}
            {#if link.uncommitted}
              <p class="text-xs text-amber-500 mt-2" role="alert" data-testid="destroy-linked-uncommitted">
                Its worktree of {name} goes too, and {link.uncommitted} {link.uncommitted === 1 ? 'file has' : 'files have'} uncommitted changes there that will be lost.
              </p>
            {/if}
            {#if link.loose}
              <p class="text-xs text-amber-500 mt-2" role="alert" data-testid="destroy-linked-loose">
                {link.loose} {link.loose === 1 ? 'commit' : 'commits'} in its worktree of {name} {link.loose === 1 ? "isn't" : "aren't"} on any branch, so deleting the thread can lose {link.loose === 1 ? 'it' : 'them'}.
              </p>
            {/if}
            {#if link.submoduleCommits}
              <p class="text-xs text-amber-500 mt-2" role="alert" data-testid="destroy-linked-submodule">
                {link.submoduleCommits} {link.submoduleCommits === 1 ? 'commit or stash' : 'commits or stashes'} in the submodules of its worktree of {name}, or in other repositories inside it, {link.submoduleCommits === 1 ? "isn't" : "aren't"} pushed, so deleting the thread can lose {link.submoduleCommits === 1 ? 'it' : 'them'}.
              </p>
            {/if}
            {#if link.ignored?.length}
              <p class="text-xs text-muted-foreground mt-2" title={link.ignored.join('\n')} data-testid="destroy-linked-ignored">
                Files git ignores in its worktree of {name} go too: {nameList(link.ignored)}.
              </p>
            {/if}
            {#if deleteBranchOnDestroy && link.unmerged && link.base}
              <p class="text-xs text-amber-500 mt-2" role="alert">
                {link.unmerged} {link.unmerged === 1 ? 'commit' : 'commits'} on {link.branch ?? 'its branch'} in {name}
                {link.unmerged === 1 ? "isn't" : "aren't"} on {link.base} yet. The branch is deleted there too if this thread made it. Unless you've pushed
                {link.unmerged === 1 ? 'it' : 'them'}, that can lose {link.unmerged === 1 ? 'it' : 'them'}.
              </p>
            {/if}
          {/each}
        {/if}
        {#if destroyNeedsAnyway}
          <label class="flex items-center gap-2 text-sm text-muted-foreground mt-3 cursor-pointer">
            <Checkbox bind:checked={destroyAnyway} />
            Delete anyway
          </label>
        {/if}
      {/if}
      <Dialog.Footer>
        <Button variant="secondary" onclick={() => confirmDestroyId = null}>
          Cancel
        </Button>
        <Button variant="destructive" onclick={confirmDestroy} disabled={destroyChecking || (destroyNeedsAnyway && !destroyAnyway)}>
          {destroyChecking ? 'Checking…' : 'Delete'}
        </Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}

<!-- Remove project confirmation: deletes its conversations too, with the same checks as deleting one -->
{#if confirmRemoveRepo}
  {@const repoSessions = store.sessions.filter((s) => removeRepoIds.includes(s.id))}
  {@const n = repoSessions.length}
  {@const hasWorktrees = repoSessions.some((s) => !s.direct)}
  {@const running = repoSessions.filter((s) => s.status === 'running' || s.status === 'starting' || s.status === 'installing')}
  {@const midTurn = running.filter((s) => messageStore.getIsRunning(s.id)).length}
  {@const linkers = linkingThreads(confirmRemoveRepo)}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o && !removingRepo) confirmRemoveRepo = null; }}>
    <Dialog.Content class="max-w-sm">
      <Dialog.Header>
        <Dialog.Title>Remove project?</Dialog.Title>
        <Dialog.Description>
          Remove <span class="text-foreground font-medium">{store.repoDisplayName(confirmRemoveRepo)}</span> from Grove Bench?
          {#if n > 0}
            This also deletes its {n} {n === 1 ? 'thread' : 'threads'}{hasWorktrees ? ' and their copies of the project (worktrees)' : ''}. {n === 1 ? "The thread's conversation goes" : 'Their conversations go'} too, and can't be brought back.
          {/if}
          {#if store.isMissingProject(confirmRemoveRepo)}
            Its folder wasn't found when Grove Bench started, so its threads aren't listed. Those with their own copy of the project stay, and come back if you add the project again. Those that run in the project folder are deleted with their conversations, which can't be brought back. To keep them too, connect its drive and restart Grove Bench instead.
          {/if}
          The project folder itself isn't touched.
        </Dialog.Description>
      </Dialog.Header>
      {#if removeRepoRechecked}
        <p class="text-xs text-muted-foreground mt-3">New threads started in this project, so it checked again.</p>
      {/if}
      {#if linkers.length}
        <!-- Main refuses too; caught here before any thread is deleted. -->
        <p class="text-xs text-amber-500 mt-3" role="alert" data-testid="remove-repo-linked">
          {linkers.length === 1 ? 'A thread in another project works' : `${linkers.length} threads in other projects work`} in this project:
          {linkers.map((s) => s.displayName || s.branch).join(', ')}. Delete {linkers.length === 1 ? 'it' : 'them'} first.
        </p>
      {/if}
      {#if running.length}
        <p class="text-xs text-amber-500 mt-3" role="alert">
          {running.length} {running.length === 1 ? 'thread is' : 'threads are'} running and will be stopped{midTurn ? `, ${midTurn} in the middle of a turn` : ''}.
        </p>
      {/if}
      {#if removeRepoDirty}
        <p class="text-xs text-amber-500 mt-3" role="alert">
          {removeRepoDirty} {removeRepoDirty === 1 ? 'thread has' : 'threads have'} uncommitted changes that will be lost.
        </p>
      {/if}
      {#if removeRepoLoose}
        <p class="text-xs text-amber-500 mt-3" role="alert" data-testid="remove-repo-loose">
          {removeRepoLoose} {removeRepoLoose === 1 ? 'thread has' : 'threads have'} work on no branch, or not pushed from a repository inside {removeRepoLoose === 1 ? 'it' : 'them'}, which can be lost even if you keep their branches.
        </p>
      {/if}
      {#if removeRepoCopies.threads}
        {@const { threads, files } = removeRepoCopies}
        <p class="text-xs text-amber-500 mt-3" role="alert" title={files.join('\n')} data-testid="remove-repo-copies">
          {threads} {threads === 1 ? 'thread has' : 'threads have'} {files.length === 1 ? 'a file' : 'files'} copied from the project that {files.length === 1 ? "isn't" : "aren't"} the same as the project's: {nameList(files)}. {files.length === 1 ? 'It goes too, and no branch has it' : 'They go too, and no branch has them'}.
        </p>
      {/if}
      {#if removeRepoIgnored.length > 0}
        <p class="text-xs text-muted-foreground mt-3" title={removeRepoIgnored.join('\n')} data-testid="remove-repo-ignored">
          Files git ignores go too: {nameList(removeRepoIgnored)}.
        </p>
      {/if}
      {#if removeRepoCheckFailed.uncommitted}
        {@const failed = removeRepoCheckFailed.uncommitted}
        <p class="text-xs text-amber-500 mt-3" role="alert">
          Couldn't check {failed} {failed === 1 ? 'thread' : 'threads'} for uncommitted changes. Any {failed === 1 ? 'it has' : 'they have'} will be lost.
        </p>
      {/if}
      {#if hasWorktrees}
        <label class="flex items-center gap-2 text-sm text-muted-foreground mt-3 cursor-pointer">
          <Checkbox bind:checked={removeRepoDeleteBranches} disabled={removingRepo} />
          Also delete their branches
        </label>
        {#if removeRepoDeleteBranches && removeRepoUnmerged?.count}
          <p class="text-xs text-amber-500 mt-2" role="alert">
            {removeRepoUnmerged.count} {removeRepoUnmerged.count === 1 ? "branch has commits that aren't" : "branches have commits that aren't"} on {removeRepoUnmerged.base} yet.
            Unless you've pushed them, deleting the branches can lose them.
          </p>
        {/if}
        {#if removeRepoDeleteBranches && removeRepoLinkedUnmerged > 0}
          <p class="text-xs text-amber-500 mt-2" role="alert" data-testid="remove-repo-linked-unmerged">
            {removeRepoLinkedUnmerged} {removeRepoLinkedUnmerged === 1 ? 'thread has' : 'threads have'} commits on a branch in another project they work in that aren't on its default branch yet.
            Those branches go too if the threads made them. Unless you've pushed them, that can lose them.
          </p>
        {/if}
        {#if removeRepoDeleteBranches && removeRepoCheckFailed.unmerged && removeRepoMissingBase}
          <p class="text-xs text-amber-500 mt-2" role="alert">
            This project has no branch named {removeRepoMissingBase}, so its threads' branches couldn't be checked for
            commits that aren't on it. If it uses another, change Base branch in Settings (Projects).
            Unless you've pushed them, deleting the branches can lose them.
          </p>
        {:else if removeRepoDeleteBranches && removeRepoCheckFailed.unmerged}
          {@const failed = removeRepoCheckFailed.unmerged}
          <p class="text-xs text-amber-500 mt-2" role="alert">
            Couldn't check {failed} {failed === 1 ? 'branch' : 'branches'} for commits that aren't on {removeRepoUnmerged?.base ?? 'the base branch'} yet.
            Unless you've pushed them, deleting the branches can lose them.
          </p>
        {/if}
      {/if}
      {#if removeRepoNeedsAnyway}
        <label class="flex items-center gap-2 text-sm text-muted-foreground mt-3 cursor-pointer">
          <Checkbox bind:checked={removeRepoAnyway} disabled={removingRepo} />
          Remove anyway
        </label>
      {/if}
      <Dialog.Footer>
        <Button variant="secondary" onclick={() => confirmRemoveRepo = null} disabled={removingRepo}>
          Cancel
        </Button>
        <Button variant="destructive" onclick={confirmRemoveProject} busy={removingRepo} disabled={linkers.length > 0 || removeRepoChecking || (removeRepoNeedsAnyway && !removeRepoAnyway)}>
          {removingRepo ? 'Removing…' : removeRepoChecking ? 'Checking…' : 'Remove'}
        </Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}
