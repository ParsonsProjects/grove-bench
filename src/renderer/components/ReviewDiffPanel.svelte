<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import { messageStore, type ChatToolCallMessage } from '../stores/messages.svelte.js';
  import DiffView from './DiffView.svelte';
  import ReviewCommentCard from './ReviewCommentCard.svelte';
  import { parseDiffLines } from '../lib/diff-parse.js';
  import { findChangedFile } from '../lib/changed-file.js';
  import { fullEditDiff, quickEditDiff, type EditDiff } from '../lib/edit-diff.js';
  import OldThenNewNotice from './OldThenNewNotice.svelte';
  import { toolViewOf } from '../../shared/tool-view.js';
  import type { CommentActions, CommentAnchor, CommentPlace, ContextGap, DiffLine, Placed, ReviewComment, ReviewDraft } from '../lib/diff-types.js';
  import { diffSize, editSize, hunkLineIndices, isLargeDiff } from '../lib/diff-highlight.js';
  import { withExpandableContext, reveal, expansionFor, type RevealedRanges } from '../lib/diff-context.js';
  import { buildReviewPrompt, type SentComment } from '../lib/review-prompt.js';
  import { diffNotes } from '../lib/diff-notes.js';
  import { visibleCode } from '../lib/visible-text.js';
  import { commentLines, placer } from '../lib/comment-lines.js';
  import { reviewStore } from '../stores/review.svelte.js';
  import type { GitStatusEntry, FileDiffResult, FileLinesResult, GitOperation } from '../../shared/types.js';
  import CopyButton from './CopyButton.svelte';
  import { isMarkdownFile } from '../../shared/attachments.js';
  import { isOwnRepository, ownRepositoryReason } from '../../shared/own-repository.js';
  import { CONFLICT_KINDS, isConflictMarker } from '../../shared/git-conflicts.js';
  import { openFileInEditor, openWorktreeFile } from '$lib/worktree-files.js';
  import { formatFileSize } from '$lib/file-attachments.js';
  import ImageDiffView from './ImageDiffView.svelte';
  import LargeDiffNotice from './LargeDiffNotice.svelte';
  import FindBar from './FindBar.svelte';
  import { DiffFinder, type Found } from '../lib/diff-find.js';
  import SelectionMenu from './SelectionMenu.svelte';
  import { settingsStore } from '../stores/settings.svelte.js';
  import GroveEmptyState from './GroveEmptyState.svelte';
  import { conversationAgent } from '../lib/session-sprite-state.js';
  import type { GroveTab } from '../lib/agent-sprite.js';
  import type { CollapsiblePanel } from '../../shared/types.js';
  import { panelStore } from '../stores/panels.svelte.js';
  import PanelToggle from './PanelToggle.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { PanelHeader } from '$lib/components/ui/panel-header/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { menuPanel, menuItem, menuItemActive } from '$lib/components/ui/menu/index.js';
  import { findIsFor, matchesKey } from '../lib/keyboard-shortcuts.js';
  import { focusLost, focusMessageBox, keepFocus, moveFocus } from '../lib/return-focus.js';
  import { ipcErrorText } from '$lib/mcp-errors.js';

  /**
   * Shared review UI: a file sidebar (search, sections, viewed marks, comment
   * counts) next to a diff viewer (word-level marks, expandable context,
   * line comments batched into one prompt). The Changes tab feeds it git
   * status; the Checkpoints tab feeds it a checkpoint comparison. Everything
   * source-specific (staging, revert, commit, scope, rewind) comes in through
   * props and snippets so this component never talks to git itself.
   */
  let {
    sessionId,
    sourceKey,
    viewedIn = sourceKey,
    entries,
    active = true,
    loading = false,
    changesLabel = 'Changes',
    loadDiff: fetchDiff,
    loadFileLines: fetchFileLines,
    onRefresh,
    onStage,
    onUnstage,
    onStageAll,
    onUnstageAll,
    shortcuts = {},
    commentContext,
    emptyTitle,
    emptyHint,
    emptyError,
    emptyScene,
    panel,
    sidebarTop,
    sidebarSummaryExtra,
    sidebarSummaryNote,
    sidebarFooter,
    reviewBarActions,
    headerActions,
    dialogs,
    operation,
    reviewKey: reviewKeyProp,
    linkedRepo,
    focusFile = null,
    onFocusFound,
    onFocusMissing,
  }: {
    sessionId: string;
    /** Identity of what is being compared. When it changes every per-file
     *  cache (diffs, expansions) resets. */
    sourceKey: string;
    /** What viewed marks are for, when they outlast a comparison: the tab,
     *  which goes on when its base changes. The content hash tells whether
     *  that changed a file. */
    viewedIn?: string;
    entries: GitStatusEntry[];
    /** Whether this panel is on screen. Hidden, it doesn't fetch diffs on
     *  each status refresh (one runs after every file edit); it fetches
     *  them when shown again. */
    active?: boolean;
    loading?: boolean;
    /** Heading for the unstaged section. */
    changesLabel?: string;
    loadDiff: (entry: GitStatusEntry) => Promise<FileDiffResult>;
    loadFileLines: (entry: GitStatusEntry) => Promise<FileLinesResult>;
    onRefresh?: () => void;
    /** Staging controls appear only when these are provided. */
    onStage?: (entry: GitStatusEntry) => void;
    onUnstage?: (entry: GitStatusEntry) => void;
    onStageAll?: (entries: GitStatusEntry[]) => void;
    onUnstageAll?: (entries: GitStatusEntry[]) => void;
    /** Extra single-key shortcuts acting on the selected file. */
    shortcuts?: Record<string, (entry: GitStatusEntry) => void>;
    /** Where the comments were made, for the prompt heading and so a comment
     *  only renders on the comparison it was written against. */
    commentContext?: string;
    emptyTitle: string;
    emptyHint?: string;
    /** Why the files couldn't be read: shown under the empty message, with
     *  Try again (onRefresh), so a failed read doesn't look like no changes. */
    emptyError?: string;
    /** Which tab's props the grove scene over the empty message shows. */
    emptyScene?: GroveTab;
    /** Which saved flag folds the file sidebar down to a rail. */
    panel: CollapsiblePanel;
    sidebarTop?: Snippet;
    /** A file to select ("open in Changes"), relative to the project:
     *  given once the list has been read since it was asked. Selected if
     *  the list has it (onFocusFound), else onFocusMissing. */
    focusFile?: string | null;
    onFocusFound?: () => void;
    onFocusMissing?: () => void;
    sidebarSummaryExtra?: Snippet;
    /** Right after the change count ("12 changes vs main"). */
    sidebarSummaryNote?: Snippet;
    sidebarFooter?: Snippet;
    /** More ways to send the batched comments, before Discard. */
    reviewBarActions?: Snippet;
    headerActions?: Snippet<[GitStatusEntry]>;
    dialogs?: Snippet;
    /** A merge, rebase, cherry-pick or revert git stopped part way: names
     *  the sides of a conflicted file's markers. */
    operation?: GitOperation;
    /** Where viewed marks and draft comments are kept, when not the
     *  thread's own (linkedReviewKey). Comments still go to the thread's
     *  agent. */
    reviewKey?: string;
    /** The files are in the thread's worktree of this linked project
     *  (docs/linked-projects-plan.md): opening one opens it there, there is
     *  no Markdown preview, and the last turn's edits (which name the
     *  thread's own files) aren't matched against them. */
    linkedRepo?: string;
  } = $props();
  /** Viewed marks' and comments' key. */
  let reviewKey = $derived(reviewKeyProp ?? sessionId);

  let isLoading = $derived(loading);
  /** The conversation's agent on its bench above the empty message. */
  let groveAgent = $derived(settingsStore.current.groveCharacters ? conversationAgent(sessionId) : null);
  let hasStaging = $derived(!!onStage && !!onUnstage);

  // Group entries by section
  let conflictEntries = $derived(entries.filter(e => e.status === 'conflicted'));
  let stagedEntries = $derived(entries.filter(e => e.staged));
  let unstagedEntries = $derived(entries.filter(e => !e.staged && e.status !== 'untracked' && e.status !== 'conflicted'));
  let untrackedEntries = $derived(entries.filter(e => e.status === 'untracked'));

  // Folded down to a rail: one status letter per file, in section order. The
  // search box and section headers are hidden there, so neither filters it.
  let collapsed = $derived(panelStore.isCollapsed(panel));
  let railEntries = $derived([...conflictEntries, ...stagedEntries, ...unstagedEntries, ...untrackedEntries]);

  // ── Viewed tracking ──
  let reviewState = $derived(reviewStore.bySession[reviewKey]);
  /** A mark is for what it was made in (viewedIn): having read what is
   *  uncommitted in a file says nothing about what is committed, or about
   *  its staged part. */
  function viewedKey(entry: GitStatusEntry): string {
    return `${viewedIn}${entry.staged ? ':staged' : ''}\n${entry.filePath}`;
  }
  function isViewed(entry: GitStatusEntry): boolean {
    reviewState;
    return reviewStore.isViewed(reviewKey, viewedKey(entry), entry.contentHash);
  }
  function changedSinceViewed(entry: GitStatusEntry): boolean {
    reviewState;
    return reviewStore.changedSinceViewed(reviewKey, viewedKey(entry), entry.contentHash);
  }
  let viewedCount = $derived(entries.filter(isViewed).length);

  /** Toggle viewed; marking a file viewed moves on to the next unviewed file
   *  (like GitHub collapsing the file you just ticked). */
  function toggleViewed(entry: GitStatusEntry) {
    const next = !isViewed(entry);
    reviewStore.setViewed(reviewKey, viewedKey(entry), entry.contentHash, next);
    if (next) {
      const ordered = visibleEntries;
      const idx = ordered.findIndex(e => fileKey(e) === fileKey(entry));
      const following = ordered.slice(idx + 1).find(e => !isViewed(e)) ?? ordered.slice(0, idx).find(e => !isViewed(e));
      if (following) {
        const inDiff = !!diffContainer?.contains(document.activeElement);
        selectFile(following);
        scrollSidebarItemIntoView(fileKey(following));
        // Marked with x from the diff: on to the next file's first line.
        if (inDiff) void moveFocus(() => diffView?.tabStop(), selectedRow);
      }
    }
  }

  // ── Review comments (line-anchored, batched into one prompt) ──
  let comments = $derived.by(() => { reviewState; return reviewStore.getComments(reviewKey); });
  /** Open comment boxes, for any comparison. */
  let drafts = $derived(reviewStore.drafts(reviewKey));
  /** Whether a comment or an open box is on this entry of the list. One on
   *  a file's staged part isn't on the rest of it, nor the other way round,
   *  unless the part it was on has gone (staged, unstaged or committed). */
  function isOn(c: ReviewComment | ReviewDraft, entry: GitStatusEntry): boolean {
    return c.filePath === entry.filePath && (c.context ?? '') === (commentContext ?? '')
      && (c.staged === entry.staged || !entries.some((e) => e.filePath === c.filePath && e.staged === c.staged));
  }

  // Edit history from tool calls (for the expandable sub-section)
  let editHistory = $derived(linkedRepo ? [] : messageStore.getLastTurnFileChanges(sessionId));
  let editHistoryByFile = $derived(
    new Map(editHistory.map(fc => [fc.filePath, fc]))
  );

  // Per-file UI state
  let selectedFileKey = $state<string | null>(null);
  let sideBySide = $state(settingsStore.current.diffViewMode === 'side-by-side');
  let editHistoryExpanded = $state<Set<string>>(new Set());
  let fileDiffs = $state<Record<string, FileDiffResult>>({});
  /** Why a file's diff couldn't be read, by file key, until it is. */
  let diffErrors = $state<Record<string, string>>({});

  // Search filter
  let searchQuery = $state('');
  let searchInputEl = $state<HTMLInputElement | null>(null);
  let fileListEl = $state<HTMLDivElement | null>(null);
  let searchFocused = $state(false);
  let dropdownIndex = $state(-1);

  // Derived: selected entry
  let selectedEntry = $derived(
    entries.find(e => fileKey(e) === selectedFileKey) ?? null
  );

  function matchesSearch(entry: GitStatusEntry): boolean {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return entry.filePath.toLowerCase().includes(q);
  }

  let filteredConflictEntries = $derived(conflictEntries.filter(matchesSearch));
  let filteredStagedEntries = $derived(stagedEntries.filter(matchesSearch));
  let filteredUnstagedEntries = $derived(unstagedEntries.filter(matchesSearch));
  let filteredUntrackedEntries = $derived(untrackedEntries.filter(matchesSearch));
  let filteredTotal = $derived(filteredConflictEntries.length + filteredStagedEntries.length + filteredUnstagedEntries.length + filteredUntrackedEntries.length);

  // Dropdown items: all matching entries in display order
  let dropdownEntries = $derived(
    searchQuery
      ? [...filteredConflictEntries, ...filteredStagedEntries, ...filteredUnstagedEntries, ...filteredUntrackedEntries]
      : []
  );
  let showDropdown = $derived(searchFocused && dropdownEntries.length > 0);

  function selectDropdownEntry(entry: GitStatusEntry) {
    const key = fileKey(entry);
    selectFile(entry);
    searchQuery = '';
    searchFocused = false;
    searchInputEl?.blur();
    scrollSidebarItemIntoView(key);
  }

  const uid = $props.id();
  const optionId = (i: number) => `${uid}-match-${i}`;
  async function moveInDropdown(to: number) {
    dropdownIndex = to;
    await tick();
    document.getElementById(optionId(to))?.scrollIntoView?.({ block: 'nearest' });
  }

  function handleSearchKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && searchQuery) {
      // Clears the filter and stays in the box.
      e.preventDefault();
      searchQuery = '';
      return;
    }
    if (!showDropdown) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      void moveInDropdown(Math.min(dropdownIndex + 1, dropdownEntries.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      void moveInDropdown(Math.max(dropdownIndex - 1, 0));
    } else if (e.key === 'Enter' && dropdownIndex >= 0 && dropdownIndex < dropdownEntries.length) {
      e.preventDefault();
      selectDropdownEntry(dropdownEntries[dropdownIndex]);
      void moveFocus(selectedRow, () => fileListEl);
    }
  }

  // Reset dropdown index when query changes
  $effect(() => {
    searchQuery;
    dropdownIndex = 0;
  });

  // Collapsed sections
  let collapsedSections = $state<Set<string>>(new Set());

  // Flat list of the files on screen, in order: the rail's, or the sections'
  // (respects collapsed sections and search). Arrow keys walk this.
  let visibleEntries = $derived(collapsed ? railEntries : [
    ...(collapsedSections.has('conflicts') ? [] : filteredConflictEntries),
    ...(collapsedSections.has('staged') ? [] : filteredStagedEntries),
    ...(collapsedSections.has('unstaged') ? [] : filteredUnstagedEntries),
    ...(collapsedSections.has('untracked') ? [] : filteredUntrackedEntries),
  ]);

  // On status change: drop cached diffs for entries that disappeared, fix the
  // selection, and re-fetch the selected file's diff in place. The previous
  // patch stays on screen until the new one arrives (stale-while-revalidate),
  // so a working tree that changes mid-turn updates like a live diff view
  // instead of blanking and reloading on every git status refresh.
  let lastSourceKey = '';
  /** The files as listed before the last status, in the order shown. */
  let listedBefore: string[] = [];

  /** The file to select when the selected one has left the list: the same
   *  file staged or unstaged meanwhile, else the next one that was listed,
   *  or the one before. */
  function followSelection(list: GitStatusEntry[], keys: Set<string>): string | null {
    const gone = selectedFileKey;
    if (gone === null) return null;
    const moved = list.find((e) => `${e.filePath}:${!e.staged}` === gone);
    if (moved) return fileKey(moved);
    const at = listedBefore.indexOf(gone);
    if (at < 0) return null;
    return listedBefore.slice(at + 1).find((k) => keys.has(k)) ?? listedBefore.slice(0, at).findLast((k) => keys.has(k)) ?? null;
  }

  // A new status can take away what has the keyboard: the row of a file just
  // staged, its button, the commit box. It then goes to the selected file.
  let panelEl = $state<HTMLElement | null>(null);
  let hadKeyboard = false;
  $effect.pre(() => {
    void entries;
    hadKeyboard = !!panelEl?.contains(document.activeElement);
  });

  $effect(() => {
    const list = entries;
    const key = sourceKey;
    const currentKeys = new Set(list.map(e => fileKey(e)));

    untrack(() => {
      // A source switch changes what every diff means; drop the cache wholesale.
      const scopeChanged = key !== lastSourceKey;
      lastSourceKey = key;
      const kept: Record<string, FileDiffResult> = {};
      if (!scopeChanged) {
        const byKey = new Map(list.map(e => [fileKey(e), e]));
        for (const [key, diff] of Object.entries(fileDiffs)) {
          const e = byKey.get(key);
          // Keep a diff while its file is as it was when fetched, which only
          // its content hash can tell (a long list of files comes without).
          // Only the selected file and its neighbours reload below, so a
          // changed file kept here would show its old patch when selected.
          // The selected one stays on screen until its reload lands.
          if (e && ((e.contentHash && diffSigByKey.get(key) === entrySig(e)) || key === selectedFileKey)) kept[key] = diff;
        }
      } else {
        // Replies still on their way are for the old comparison.
        diffGen++;
        diffInFlight.clear();
      }
      fileDiffs = kept;
      diffErrors = Object.fromEntries(Object.entries(diffErrors).filter(([k]) => k in kept));
      if (scopeChanged) { revealedByKey = {}; fileLinesByKey = {}; largeDiffShown = {}; largeEditShown = {}; }

      // Auto-select first file if no selection or selection no longer exists:
      // a conflict, if there is one, as it waits on you.
      if (list.length > 0 && (selectedFileKey === null || !currentKeys.has(selectedFileKey))) {
        selectedFileKey = (scopeChanged ? null : followSelection(list, currentKeys))
          ?? fileKey(list.find(e => e.status === 'conflicted') ?? list[0]);
      } else if (list.length === 0) {
        selectedFileKey = null;
      }
      listedBefore = railEntries.map(fileKey);
      if (hadKeyboard && !typingIn) void keepFocus(selectedRow, () => fileListEl);

      refreshDiffs(true);
    });
  });

  // When the user moves to another file: reset hunk position and lazily load
  // its diff (plus immediate neighbors, so arrow-key navigation feels instant).
  // Keyed on the file key rather than the entry object so a status refresh that
  // keeps the same file selected doesn't reset the hunk position.
  $effect(() => {
    selectedFileKey;
    untrack(() => {
      hunkIdx = 0;
      reviewStore.closeUntouchedDrafts(reviewKey, commentContext);
      refreshDiffs(false);
    });
  });

  // Set while hidden when a load was skipped; shown again, reload then.
  let reloadWhenShown = false;
  function refreshDiffs(forceReload: boolean) {
    if (!active) { reloadWhenShown = true; return; }
    loadSelectedAndNeighbors(forceReload);
  }
  $effect(() => {
    if (!active) return;
    untrack(() => {
      if (!reloadWhenShown) return;
      reloadWhenShown = false;
      loadSelectedAndNeighbors(true);
    });
  });

  function loadSelectedAndNeighbors(forceReload: boolean) {
    const entry = selectedEntry;
    if (!entry) return;
    void loadDiff(entry, forceReload);
    const ordered = visibleEntries;
    const idx = ordered.findIndex(e => fileKey(e) === fileKey(entry));
    if (idx >= 0) {
      if (ordered[idx + 1]) void loadDiff(ordered[idx + 1], forceReload);
      if (ordered[idx - 1]) void loadDiff(ordered[idx - 1], forceReload);
    }
  }

  function fileKey(entry: GitStatusEntry): string {
    return `${entry.filePath}:${entry.staged}`;
  }

  // Per-file request sequence so an older in-flight fetch can't overwrite a
  // newer one when refreshes overlap. A key is in flight while its latest
  // request has not resolved yet.
  const diffRequestSeq = new Map<string, number>();
  const diffInFlight = new Set<string>();
  /** Bumped when the comparison changes, so older replies are dropped. */
  let diffGen = 0;
  /** The file state each cached diff was fetched for. */
  const diffSigByKey = new Map<string, string>();
  function entrySig(e: GitStatusEntry): string {
    return [e.status, e.origPath ?? '', e.contentHash ?? '', e.additions ?? '', e.deletions ?? ''].join('|');
  }

  async function loadDiff(entry: GitStatusEntry, forceReload = false) {
    const key = fileKey(entry);
    // A diff that failed is read again when asked for (selected, or a
    // neighbour of the one selected), not kept as the answer. So is the
    // selected file's without a content hash to say it's still as it was.
    const known = fileDiffs[key] !== undefined && !(key in diffErrors) && (!!entry.contentHash || key !== selectedFileKey);
    if (!forceReload && (diffInFlight.has(key) || known)) return;
    const seq = (diffRequestSeq.get(key) ?? 0) + 1;
    const gen = diffGen;
    diffRequestSeq.set(key, seq);
    diffInFlight.add(key);
    let diff: FileDiffResult;
    let failure: string | null = null;
    try {
      diff = await fetchDiff(entry);
    } catch (e) {
      diff = { kind: 'text', patch: '' };
      failure = ipcErrorText(e);
    }
    if (gen !== diffGen || diffRequestSeq.get(key) !== seq) return;
    diffInFlight.delete(key);
    diffSigByKey.set(key, entrySig(entry));
    fileDiffs = { ...fileDiffs, [key]: diff };
    if (failure !== null) diffErrors = { ...diffErrors, [key]: failure };
    else if (key in diffErrors) {
      const { [key]: _fixed, ...rest } = diffErrors;
      diffErrors = rest;
    }
  }

  function selectFile(entry: GitStatusEntry) {
    boxWanted = null;
    selectedFileKey = fileKey(entry);
    void loadDiff(entry);
  }

  // Asked to show a file (open in Changes): select it over whatever was
  // selected first, or say it isn't in the list.
  $effect(() => {
    const wanted = focusFile;
    if (!wanted || loading) return;
    const match = findChangedFile(entries, wanted);
    untrack(() => {
      if (match) {
        if (selectedFileKey !== fileKey(match)) selectFile(match);
        scrollSidebarItemIntoView(fileKey(match));
        onFocusFound?.();
      } else {
        onFocusMissing?.();
      }
    });
  });

  function toggleEditHistory(key: string) {
    const next = new Set(editHistoryExpanded);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    editHistoryExpanded = next;
  }

  function toggleSection(section: string) {
    const next = new Set(collapsedSections);
    if (next.has(section)) next.delete(section);
    else next.add(section);
    collapsedSections = next;
  }

  function stageEntry(entry: GitStatusEntry) { onStage?.(entry); }
  function unstageEntry(entry: GitStatusEntry) { onUnstage?.(entry); }

  // Hunk navigation
  let diffContainer = $state<HTMLDivElement | null>(null);
  let hunkIdx = $state(0);
  /** "3 edits" in the diff's header, which shows the Edit History. */
  let editsButton = $state<HTMLElement | null>(null);

  let diffView = $state<{ tabStop(): HTMLElement | null; lineButton(side: string, line: number): HTMLElement | null; goToHunk(hunk: Element, focus: boolean): void }>();

  /** Scrolls to a hunk and moves the diff's Tab stop there, with the
   *  keyboard if it is in the diff. */
  function gotoHunk(dir: 1 | -1) {
    if (!diffContainer) return;
    const hunks = [...diffContainer.querySelectorAll('[data-hunk]')];
    if (hunks.length === 0) return;
    const at = document.activeElement;
    const inDiff = !!at && diffContainer.contains(at);
    // From the line the keyboard is on, which the arrow keys may have moved.
    if (inDiff) hunkIdx = hunks.findLastIndex((h) => h.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING);
    hunkIdx = Math.max(0, Math.min(hunks.length - 1, hunkIdx + dir));
    const hunk = hunks[hunkIdx];
    diffView?.goToHunk(hunk, inDiff);
    hunk.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }

  /** After something in the diff pane has gone: its line, else the file. */
  function keepInPanel(...first: (() => Element | null | undefined)[]) {
    void keepFocus(...first, () => diffView?.tabStop(), selectedRow, () => fileListEl);
  }

  // ── Find (Ctrl+F) in the file shown ──
  let findOpen = $state(false);
  let findQuery = $state('');
  let found = $state<Found | null>(null);
  let findBar = $state<{ focus(): void }>();
  let finder: DiffFinder | null = null;
  /** What had the keyboard before. */
  let findFrom: Element | null = null;
  $effect(() => {
    if (!active || !findOpen || !diffContainer) return;
    const mine = new DiffFinder(diffContainer, (now) => { found = now; });
    finder = mine;
    mine.search(untrack(() => findQuery));
    return () => {
      mine.destroy();
      finder = null;
      found = null;
    };
  });
  $effect(() => {
    void selectedFileKey;
    void sideBySide;
    finder?.restart();
  });

  async function openFind() {
    const at = document.activeElement;
    if (!at?.closest('[role="search"]')) findFrom = at;
    findOpen = true;
    await tick();
    findBar?.focus();
  }
  /** Close it, with the keyboard on the match's line, where Enter comments,
   *  or where it was. The diff stays where it was scrolled to. */
  function closeFind() {
    const onLine = finder?.line?.parentElement?.querySelector('.diff-add-comment');
    for (const el of [onLine, findFrom, panelEl]) {
      if (!(el instanceof HTMLElement) || el === document.body) continue;
      el.focus({ preventScroll: true });
      if (document.activeElement === el) break;
    }
    findOpen = false;
  }

  function isTextField(el: Element): boolean {
    return el.matches('input:not([type="checkbox"], [type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"])');
  }

  // Letter keys, for the selected file. Only pressed inside this panel: one
  // pressed in the thread list, a menu or a dialog (the panel's own ones are
  // drawn outside it) must not stage a file. A click on the diff's text puts
  // the keyboard in the panel (its tabindex), so they work after that too.
  function handleShortcuts(e: KeyboardEvent) {
    if (active && selectedEntry && findIsFor(e, panelEl, messageStore.isThreadShown(sessionId))) {
      e.preventDefault();
      void openFind();
      return;
    }
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!(e.target instanceof Element) || !panelEl?.contains(e.target) || isTextField(e.target)) return;
    if (!diffContainer || !selectedEntry) return;
    if (matchesKey(e, 'n')) { e.preventDefault(); gotoHunk(1); }
    else if (matchesKey(e, 'p')) { e.preventDefault(); gotoHunk(-1); }
    else if (e.repeat) return;
    else if (matchesKey(e, 'v')) { e.preventDefault(); sideBySide = !sideBySide; }
    else if (matchesKey(e, 'x')) { e.preventDefault(); toggleViewed(selectedEntry); }
    else if (matchesKey(e, 's')) {
      if (!hasStaging || resolveBlocked || isOwnRepository(selectedEntry)) return;
      e.preventDefault();
      if (selectedEntry.staged) unstageEntry(selectedEntry);
      else stageEntry(selectedEntry);
    } else {
      const extra = shortcuts[e.key];
      if (extra) { e.preventDefault(); extra(selectedEntry); }
    }
  }

  // Parsed lines for the selected file, memoized on the patch text: neighbor
  // prefetches and git-status refreshes reassign `fileDiffs` several times per
  // selection, and each reassignment would otherwise reparse (and re-highlight)
  // the whole patch.
  // Keyed on the file key, a string: every status refresh hands back new
  // entry objects, and reading the entry here would rebuild the lines below
  // (and re-render every row of the diff) even when the patch is the same.
  let selectedKey = $derived(selectedEntry ? fileKey(selectedEntry) : null);
  let parsedDiff: { key: string; patch: string; lines: DiffLine[] } | null = null;
  let selectedPatch = $derived.by((): string => {
    const result = selectedKey === null ? undefined : fileDiffs[selectedKey];
    return result?.kind === 'text' ? result.patch : '';
  });
  let selectedDiffLines = $derived.by((): DiffLine[] => {
    const key = selectedKey;
    const patch = selectedPatch;
    if (key === null || !patch) return [];
    if (parsedDiff && parsedDiff.key === key && parsedDiff.patch === patch) return parsedDiff.lines;
    const lines = parseDiffLines(patch);
    parsedDiff = { key, patch, lines };
    return lines;
  });
  /** What changed in the selected file that its lines don't show. */
  let selectedNotes = $derived(selectedEntry?.nowIgnored
    ? [{ tone: 'neutral' as const, text: "Git ignores this file now, so later checkpoints don't have it. It is still on disk." }]
    : diffNotes(selectedPatch, selectedDiffLines));
  let selectedHunkCount = $derived(hunkLineIndices(selectedDiffLines).length);
  /** A conflicted file can't be marked resolved (staged) while its diff
   *  against HEAD shows conflict markers, or until that diff is in: one
   *  fetched before the file went into conflict doesn't count. Main refuses
   *  it too (stageFile), which also covers a diff that couldn't be shown. */
  let resolveBlocked = $derived.by((): 'markers' | 'loading' | null => {
    if (selectedKey === null || selectedEntry?.status !== 'conflicted') return null;
    if (!fileDiffs[selectedKey] || diffSigByKey.get(selectedKey) !== entrySig(selectedEntry)) return 'loading';
    // HEAD has none of the markers git wrote, so they are added lines.
    return selectedDiffLines.some((l) => l.type === 'add' && isConflictMarker(l.text)) ? 'markers' : null;
  });

  /** File keys whose large diff the user chose to see, for this comparison. */
  let largeDiffShown = $state<Record<string, true>>({});
  /** Edit ids whose large edit the user chose to see in Edit History. */
  let largeEditShown = $state<Record<string, true>>({});
  /** Edit ids the user chose to compare line by line in Edit History. */
  let editCompared = $state<Record<string, true>>({});

  /** An edit's size and, once worked out, its diff lines. Kept per edit, so a
   *  status refresh (which hands back a new entry object) doesn't redo
   *  createPatch and redraw every row of every shown edit. A changed edit is
   *  a new message with a new input object, so it's worked out again. */
  interface EditInfo { input: unknown; filePath: string; size: { lines: number; chars: number }; quick?: ReturnType<typeof quickEditDiff>; full?: EditDiff }
  const editInfo = new Map<string, EditInfo>();
  function editInfoFor(edit: ChatToolCallMessage, filePath: string): EditInfo {
    const known = editInfo.get(edit.id);
    if (known && known.input === edit.toolInput && known.filePath === filePath) return known;
    const info: EditInfo = { input: edit.toolInput, filePath, size: editSize(toolViewOf(edit)) };
    editInfo.set(edit.id, info);
    return info;
  }
  /** Whether the edit waits for "Show edit", and its lines if worked out. */
  function quickDiffFor(info: EditInfo, edit: ChatToolCallMessage): ReturnType<typeof quickEditDiff> {
    return (info.quick ??= quickEditDiff(toolViewOf(edit), info.filePath));
  }
  /** Its diff once shown (fullEditDiff), worked out in full once compared. */
  function editDiffFor(info: EditInfo, edit: ChatToolCallMessage, compared: boolean): EditDiff {
    info.full ??= fullEditDiff(toolViewOf(edit), info.filePath, quickDiffFor(info, edit).diff);
    if (compared && info.full.quick) info.full = fullEditDiff(toolViewOf(edit), info.filePath, null);
    return info.full;
  }

  let selectedDiffSize = $derived(diffSize(selectedDiffLines));
  let selectedDiffLarge = $derived(isLargeDiff(selectedDiffSize));
  /** A large diff waits for "Show diff". */
  let diffHeldBack = $derived(selectedDiffLarge && selectedKey !== null && !largeDiffShown[selectedKey]);

  // ── Expandable context ──
  // Revealed new-side line ranges and the new-side file lines, per file key.
  // Both reset when that file's patch changes (the line numbers would be stale).
  let revealedByKey = $state<Record<string, RevealedRanges>>({});
  let fileLinesByKey = $state<Record<string, string[] | null>>({});
  let patchSeen: Record<string, string> = {};
  $effect(() => {
    const entry = selectedEntry;
    if (!entry) return;
    const key = fileKey(entry);
    const result = fileDiffs[key];
    const patch = result?.kind === 'text' ? result.patch : '';
    untrack(() => {
      if (patchSeen[key] !== undefined && patchSeen[key] !== patch) {
        const { [key]: _r, ...restR } = revealedByKey; revealedByKey = restR;
        const { [key]: _f, ...restF } = fileLinesByKey; fileLinesByKey = restF;
      }
      patchSeen[key] = patch;
    });
  });
  let displayLines = $derived.by((): DiffLine[] => {
    const key = selectedKey;
    if (key === null) return [];
    return withExpandableContext(selectedDiffLines, fileLinesByKey[key] ?? null, revealedByKey[key] ?? []);
  });

  /** The lines of an entry's new side, or null when they can't be read. */
  const readFileLines = (entry: GitStatusEntry) => fetchFileLines(entry).then((res) => res?.lines ?? null, () => null);
  /** Read the selected file's lines into fileLinesByKey. */
  async function loadFileLines(entry: GitStatusEntry) {
    const key = fileKey(entry);
    const gen = diffGen;
    const patch = selectedPatch;
    const lines = await readFileLines(entry);
    // Now for another comparison's diff, or for the file as it was.
    const diff = fileDiffs[key];
    if (gen !== diffGen || diff?.kind !== 'text' || diff.patch !== patch) return;
    fileLinesByKey = { ...fileLinesByKey, [key]: lines };
  }

  async function expandContext(gap: ContextGap, dir: 'up' | 'down' | 'all') {
    const entry = selectedEntry;
    if (!entry) return;
    const key = fileKey(entry);
    if (fileLinesByKey[key] === undefined) await loadFileLines(entry);
    const lines = fileLinesByKey[key];
    if (!lines) return;
    // Clamp the gap to the real file length now that we know it.
    const clamped: ContextGap = { ...gap, toNew: Math.min(gap.toNew, lines.length) };
    if (clamped.toNew < clamped.fromNew) return;
    const [from, to] = expansionFor(clamped, dir);
    revealedByKey = { ...revealedByKey, [key]: reveal(revealedByKey[key] ?? [], from, to) };
  }

  // ── Review comments in the selected file ──
  /** Whether the file's lines are drawn, for comments to go under. */
  let linesDrawn = $derived(selectedDiffLines.length > 0 && !diffHeldBack);
  let placeOf = $derived(placer(displayLines, selectedKey === null ? null : fileLinesByKey[selectedKey]));
  const placeHere = (c: ReviewComment | ReviewDraft): CommentPlace =>
    (linesDrawn && selectedEntry && isOn(c, selectedEntry) ? placeOf(c) : { at: 'hidden' });
  function placed<T extends ReviewComment | ReviewDraft>(items: T[]): Placed<T>[] {
    const entry = selectedEntry;
    if (!entry || !fileDiffs[fileKey(entry)]) return [];
    return items.filter((c) => isOn(c, entry)).map((item) => ({ item, place: placeHere(item) }));
  }
  let placedComments = $derived(placed(comments));
  let placedDrafts = $derived(placed(drafts));
  /** Whether the file has to say if this comment's lines are still there. */
  const asksFile = (c: ReviewComment | ReviewDraft, place: CommentPlace) => c.side === 'new' && place.at !== 'here';
  /** The diff the file's lines were last asked for, to ask once for each. */
  let linesAskedFor = '';
  $effect(() => {
    if (!active || !linesDrawn || ![...placedComments, ...placedDrafts].some(({ item, place }) => asksFile(item, place))) return;
    const patch = selectedPatch;
    untrack(() => {
      const entry = selectedEntry;
      if (!entry || fileLinesByKey[fileKey(entry)] !== undefined) return;
      const asked = `${diffGen}\n${fileKey(entry)}\n${patch}`;
      if (linesAskedFor === asked) return;
      linesAskedFor = asked;
      void loadFileLines(entry);
    });
  });
  /** Those whose lines aren't drawn, or not as they were: shown over the diff. */
  let looseNotes = $derived.by(() => {
    const changing = new Map(drafts.map((d) => [d.commentId, d]));
    const loose = <T,>(notes: Placed<T>[]) => notes.filter((n) => n.place.at !== 'here');
    return [
      ...loose(placedComments).map(({ item, place }) => ({ comment: item, draft: changing.get(item.id), place })),
      ...loose(placedDrafts).filter(({ item }) => !item.commentId).map(({ item, place }) => ({ comment: undefined, draft: item, place })),
    ];
  });

  /** Open boxes with something typed in them that aren't in the file shown. */
  let awayDrafts = $derived(drafts.filter((d) => !(selectedEntry && isOn(d, selectedEntry)) && !reviewStore.isUntouched(reviewKey, d)));
  /** With no file here to go to: it left the list, or this is from another
   *  comparison. */
  const isStray = (c: ReviewComment | ReviewDraft) => !entries.some((e) => isOn(c, e));
  let strayDrafts = $derived(awayDrafts.filter(isStray));
  let strayComments = $derived(comments.filter(isStray));
  /** The strays opened over the comment bar, by the comment's id, or a new
   *  one's box's: that stays while it's being emptied. */
  const noteId = (d: ReviewDraft) => d.commentId ?? d.id;
  let straysOpen = $state<string[]>([]);
  let openStrays = $derived([
    ...strayComments.map((comment) => ({ id: comment.id, comment, draft: drafts.find((d) => d.commentId === comment.id) })),
    ...drafts.filter((d) => !d.commentId && isStray(d)).map((draft) => ({ id: draft.id, comment: undefined, draft })),
  ].filter(({ id }) => straysOpen.includes(id)));
  let strayCommentsOpen = $derived(strayComments.some((c) => straysOpen.includes(c.id)));
  function toggleStrayComments() {
    const ids = strayComments.map((c) => c.id);
    straysOpen = [...straysOpen.filter((id) => !ids.includes(id)), ...(strayCommentsOpen ? [] : ids)];
  }

  /** Put the keyboard in a box once it's drawn: its diff may have to load. */
  let boxWanted = $state<string | null>(null);
  $effect(() => {
    void placedDrafts;
    const box = boxWanted === null ? null : commentBox(boxWanted);
    if (!box) return;
    boxWanted = null;
    box.focus({ preventScroll: true });
    box.scrollIntoView?.({ block: 'center' });
  });

  /** The comment box being typed in, which is drawn anew when its line moves
   *  or its file goes. It keeps the keyboard: a letter typed on would be a
   *  shortcut anywhere else in the panel. */
  let typingIn: { id: string; from: number; to: number } | null = null;
  $effect.pre(() => {
    void entries;
    void placedDrafts;
    const at = document.activeElement;
    typingIn = at instanceof HTMLTextAreaElement && at.dataset.draft && panelEl?.contains(at)
      ? { id: at.dataset.draft, from: at.selectionStart, to: at.selectionEnd } : null;
  });
  function commentBox(id: string): HTMLTextAreaElement | null {
    return panelEl?.querySelector<HTMLTextAreaElement>(`textarea[data-draft="${id}"]`) ?? null;
  }
  async function keepTyping({ id, from, to }: { id: string; from: number; to: number }) {
    // Its file has gone from the list: over the comment bar, then.
    const stray = strayDrafts.find((d) => d.id === id);
    if (stray && !straysOpen.includes(noteId(stray))) straysOpen = [...straysOpen, noteId(stray)];
    await tick();
    const box = commentBox(id);
    if (box && focusLost()) {
      box.focus({ preventScroll: true });
      box.setSelectionRange(from, to);
    } else if (!box && drafts.some((d) => d.id === id)) {
      boxWanted = id; // its file was staged or unstaged, and that diff is loading
    } else {
      void keepFocus(selectedRow, () => fileListEl);
    }
  }
  $effect(() => {
    void placedDrafts;
    untrack(() => { if (typingIn) void keepTyping(typingIn); });
  });

  /** Back to a comment that wasn't finished: in its file, or here if it has none. */
  function goToUnfinished() {
    const draft = awayDrafts.find((d) => !strayDrafts.includes(d)) ?? strayDrafts[0];
    const entry = entries.find((e) => isOn(draft, e));
    if (entry) {
      selectFile(entry);
      scrollSidebarItemIntoView(fileKey(entry));
    } else {
      straysOpen = [...straysOpen, ...strayDrafts.map(noteId)];
    }
    boxWanted = draft.id;
  }

  function onAddComment({ side, lineNum, shiftKey, range }: { side: 'old' | 'new'; lineNum: number; shiftKey: boolean; range?: CommentAnchor }) {
    const entry = selectedEntry;
    if (!entry) return;
    const open = placedDrafts.flatMap(({ item, place }) => (!item.commentId && item.side === side && place.at === 'here' ? [{ draft: item, place }] : []));
    const last = open.at(-1);
    let id: string;
    if (shiftKey && !range && last) {
      id = last.draft.id;
      reviewStore.updateDraft(reviewKey, id, commentLines(displayLines, {
        side,
        startLine: Math.min(last.place.startLine, lineNum),
        endLine: Math.max(last.place.endLine, lineNum),
      }));
    } else {
      const { startLine, endLine } = range ?? { startLine: lineNum, endLine: lineNum };
      const same = open.find(({ draft, place }) => place.startLine === startLine && place.endLine === endLine && !reviewStore.isUntouched(reviewKey, draft));
      reviewStore.closeUntouchedDrafts(reviewKey, commentContext);
      id = same?.draft.id ?? reviewStore.openDraft(reviewKey, {
        ...commentLines(displayLines, { side, startLine, endLine }),
        filePath: entry.filePath,
        context: commentContext,
        staged: entry.staged,
        body: '',
      });
    }
    // Not `autofocus`: Svelte skips it while anything has the keyboard, here
    // the line's "+".
    void moveFocus(() => commentBox(id));
  }

  /** Once a card or box has gone: back to the line it was under. */
  function backToLine(c: ReviewComment | ReviewDraft) {
    const place = placeHere(c);
    keepInPanel(() => (place.at === 'here' ? diffView?.lineButton(c.side, place.endLine) : null));
  }
  const commentActions: CommentActions = {
    type: (draft, body) => reviewStore.updateDraft(reviewKey, draft.id, { body }),
    save: (draft) => {
      const place = placeHere(draft);
      // Where its lines are now, for the prompt or the pull request to name.
      if (place.at === 'here') reviewStore.updateDraft(reviewKey, draft.id, { startLine: place.startLine, endLine: place.endLine });
      reviewStore.saveDraft(reviewKey, draft.id);
      backToLine(draft);
    },
    cancel: (draft) => {
      reviewStore.closeDraft(reviewKey, draft.id);
      backToLine(draft);
    },
    edit: ({ createdAt: _made, ...comment }) => {
      boxWanted = reviewStore.openDraft(reviewKey, { ...comment, commentId: comment.id });
    },
    remove: (comment) => {
      for (const d of drafts.filter((d) => d.commentId === comment.id)) reviewStore.closeDraft(reviewKey, d.id);
      reviewStore.removeComment(reviewKey, comment.id);
      backToLine(comment);
    },
  };

  /** A comment with its lines as they're numbered in this diff. */
  function asNumberedIn(c: ReviewComment, diff: FileDiffResult | null, place: typeof placeOf): SentComment {
    if (diff?.kind !== 'text' || !diff.patch) return { ...c, unchecked: "the file's changes can't be read now" };
    const now = place(c);
    if (now.at === 'here') return { ...c, startLine: now.startLine, endLine: now.endLine };
    return now.at === 'changed' ? { ...c, outdated: true } : { ...c, unchecked: "the diff doesn't show them now" };
  }

  /** How long a comment waits for its file's diff before it's sent. */
  const DIFF_WAIT_MS = 10_000;
  let sendingReview = $state(false);
  /** Hand over the prompt for the comments, each with its lines as they're
   *  numbered now, and take them out of the bar. Waits only when a file was
   *  edited since its diff was read, as those not selected often were, or
   *  when its diff doesn't show a comment's lines and the file has to say
   *  whether they have gone. */
  async function takeReview(hand: (prompt: string) => void) {
    const key = reviewKey;
    const taken = comments;
    const context = commentContext ?? '';
    if (taken.length === 0 || sendingReview) return;
    sendingReview = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const on = new Map<string, GitStatusEntry>();
      for (const c of taken) {
        const entry = entries.find((e) => isOn(c, e));
        if (entry) on.set(c.id, entry);
      }
      const diffs = new Map<string, FileDiffResult | null>();
      const unread: GitStatusEntry[] = [];
      for (const entry of new Set(on.values())) {
        const file = fileKey(entry);
        const isCurrent = !(file in diffErrors) && !diffInFlight.has(file) && diffSigByKey.get(file) === entrySig(entry);
        if (isCurrent && fileDiffs[file]) diffs.set(file, fileDiffs[file]);
        else unread.push(entry);
      }
      const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), DIFF_WAIT_MS); });
      if (unread.length > 0) {
        await Promise.all(unread.map(async (entry) => {
          diffs.set(fileKey(entry), await Promise.race([fetchDiff(entry).catch(() => null), late]));
        }));
      }
      const placers = new Map<string, typeof placeOf>();
      const unsure = new Map<string, { entry: GitStatusEntry; lines: DiffLine[] }>();
      for (const [id, entry] of on) {
        const file = fileKey(entry);
        const diff = diffs.get(file) ?? null;
        // The lines shown, opened ones too, for the file on screen.
        const shown = file === selectedKey && diff === fileDiffs[file];
        const lines = shown ? displayLines : diff?.kind === 'text' ? parseDiffLines(diff.patch) : [];
        const place = placers.get(file) ?? (shown ? placeOf : placer(lines));
        placers.set(file, place);
        const comment = taken.find((c) => c.id === id);
        if (lines.length > 0 && !(shown && fileLinesByKey[file] !== undefined) && comment && asksFile(comment, place(comment))) unsure.set(file, { entry, lines });
      }
      if (unsure.size > 0) {
        await Promise.all([...unsure].map(async ([file, { entry, lines }]) => {
          placers.set(file, placer(lines, await Promise.race([readFileLines(entry), late])));
        }));
      }
      // Without those deleted meanwhile.
      const sent = reviewStore.getComments(key).filter((c) => taken.some((t) => t.id === c.id));
      if (sent.length === 0) return;
      const prompt = buildReviewPrompt(sent.map((c) => {
        const entry = on.get(c.id);
        if (!entry) return { ...c, unchecked: (c.context ?? '') === context ? "the file isn't in the list now" : 'on other changes than the ones listed now' };
        const file = fileKey(entry);
        return asNumberedIn(c, diffs.get(file) ?? null, placers.get(file) ?? placeOf);
      }));
      hand(prompt);
      reviewStore.removeComments(key, sent.map((c) => c.id));
    } finally {
      clearTimeout(timer);
      sendingReview = false;
    }
  }
  function sendReview() {
    const id = sessionId;
    return takeReview((prompt) => {
      messageStore.submitMessage(id, { displayText: prompt, outgoing: prompt });
      messageStore.showThread(id);
      keepInPanel();
    });
  }
  function reviewToPrompt() {
    const id = sessionId;
    return takeReview((prompt) => {
      messageStore.appendToPrompt(id, prompt);
      focusMessageBox(id);
    });
  }
  function discardReview() {
    if (!confirm('Discard all review comments?')) return;
    for (const d of drafts.filter((d) => d.commentId)) reviewStore.closeDraft(reviewKey, d.id);
    reviewStore.clearComments(reviewKey);
    keepInPanel();
  }

  /** A Markdown file as it is now, rendered, in the Focus panel. */
  /** Markdown files Preview found gone (an earlier turn's, in Checkpoints). */
  let previewMissing = $state<Record<string, true>>({});
  async function previewMarkdown(filePath: string) {
    try {
      if (!(await openWorktreeFile(sessionId, filePath))) previewMissing[filePath] = true;
    } catch (err) {
      console.warn(`Could not preview ${filePath}:`, err);
    }
  }

  function openInEditor(filePath: string) {
    openFileInEditor(sessionId, filePath, linkedRepo ? { linkedRepo } : undefined);
  }

  // A repository inside the project is a folder, with a slash at its end.
  const pathParts = (filePath: string) => filePath.replace(/\\/g, '/').replace(/\/$/, '').split('/');
  function fileName(filePath: string): string {
    const parts = pathParts(filePath);
    return visibleCode(parts[parts.length - 1]);
  }

  function dirPath(filePath: string): string {
    const parts = pathParts(filePath);
    if (parts.length <= 1) return '';
    return visibleCode(parts.slice(0, -1).join('/') + '/');
  }

  /** `name` is the status in words, for a screen reader. */
  function statusBadge(status: string, nowIgnored?: true): { label: string; name: string; color: string } {
    if (nowIgnored) return { label: 'I', name: 'Now ignored', color: 'text-muted-foreground' };
    switch (status) {
      case 'modified': return { label: 'M', name: 'Modified', color: 'text-yellow-400' };
      case 'added': return { label: 'A', name: 'Added', color: 'text-green-400' };
      case 'deleted': return { label: 'D', name: 'Deleted', color: 'text-red-400' };
      case 'renamed': return { label: 'R', name: 'Renamed', color: 'text-blue-400' };
      case 'copied': return { label: 'C', name: 'Copied', color: 'text-blue-400' };
      // git's letter for unmerged; amber, as for anything waiting on you.
      case 'conflicted': return { label: 'U', name: 'In conflict', color: 'text-amber-500' };
      case 'untracked': return { label: '?', name: 'Untracked', color: 'text-muted-foreground' };
      default: return { label: '?', name: 'Changed', color: 'text-muted-foreground' };
    }
  }


  /** Up and Down select a file and move focus to its row, so a screen reader
   *  reads it. The filter box's own list of matches keeps its arrow keys. */
  function handleFileListKeydown(e: KeyboardEvent) {
    if (visibleEntries.length === 0 || e.defaultPrevented) return;
    // The commit message and the choice of scope sit in the list too, and
    // have their own use for the arrow keys.
    if (e.target instanceof Element && e.target.closest('textarea, [role="radiogroup"]')) return;
    const currentIdx = visibleEntries.findIndex(entry => fileKey(entry) === selectedFileKey);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.min(currentIdx + 1, visibleEntries.length - 1);
      selectFile(visibleEntries[next]);
      sidebarItem(fileKey(visibleEntries[next]))?.focus({ preventScroll: true });
      scrollSidebarItemIntoView(fileKey(visibleEntries[next]));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.max(currentIdx - 1, 0);
      selectFile(visibleEntries[next]);
      sidebarItem(fileKey(visibleEntries[next]))?.focus({ preventScroll: true });
      scrollSidebarItemIntoView(fileKey(visibleEntries[next]));
    }
  }

  /** What is over and under the rows in the file list, which doesn't shrink. */
  let aboveRowsEl = $state<HTMLElement | null>(null);
  let belowRowsEl = $state<HTMLElement | null>(null);
  let aroundRows = $state(0);
  $effect(() => {
    const around = [aboveRowsEl, belowRowsEl].filter((el) => el !== null);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { aroundRows = around.reduce((sum, el) => sum + el.offsetHeight, 0); });
    for (const el of around) observer.observe(el);
    return () => observer.disconnect();
  });

  /** A file's row in this panel's list: a hidden panel (another conversation,
   *  or Changes beside Checkpoints) can show the same file. */
  function sidebarItem(key: string): HTMLElement | null {
    return fileListEl?.querySelector<HTMLElement>(`[data-file-key="${CSS.escape(key)}"]`) ?? null;
  }

  const selectedRow = () => (selectedFileKey === null ? null : sidebarItem(selectedFileKey));

  function scrollSidebarItemIntoView(key: string) {
    requestAnimationFrame(() => {
      sidebarItem(key)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }
</script>

{#snippet diffStat(entry: GitStatusEntry)}
  {#if entry.additions !== undefined || entry.deletions !== undefined}
    <span class="shrink-0 text-micro tabular-nums flex items-center gap-1">
      {#if entry.additions}<span class="text-green-400">+{entry.additions}</span>{/if}
      {#if entry.deletions}<span class="text-red-400">−{entry.deletions}</span>{/if}
    </span>
  {/if}
{/snippet}

{#snippet sidebarFileItem(entry: GitStatusEntry)}
  {@const key = fileKey(entry)}
  {@const badge = statusBadge(entry.status, entry.nowIgnored)}
  {@const isSelected = key === selectedFileKey}
  {@const viewed = isViewed(entry)}
  {@const changed = changedSinceViewed(entry)}
  {@const nComments = comments.filter((c) => isOn(c, entry)).length}
  <button
    onclick={() => selectFile(entry)}
    data-file-key={key}
    data-viewed={viewed ? 'true' : undefined}
    data-changed-since-viewed={changed ? 'true' : undefined}
    aria-current={isSelected ? 'true' : undefined}
    data-region-focus={isSelected ? '' : undefined}
    class="relative w-full flex items-center gap-2 px-3 py-1.5 text-xs text-left border-l-2 transition-colors
      {isSelected ? 'bg-sidebar-accent text-sidebar-accent-foreground border-primary' : 'border-transparent hover:bg-sidebar-accent/50'}
      {viewed && !isSelected ? 'text-muted-foreground' : ''}"
  >
    <span class="font-bold {badge.color} shrink-0 w-3 text-center" aria-hidden="true">{badge.label}</span>
    <span class="sr-only">{badge.name}{entry.staged ? ', staged' : ''}</span>
    <div class="min-w-0 flex-1">
      <div class="truncate">{fileName(entry.filePath)}</div>
      {#if dirPath(entry.filePath)}
        <div class="truncate text-micro text-muted-foreground">{dirPath(entry.filePath)}</div>
      {/if}
    </div>
    {#if nComments > 0}
      <span class="shrink-0 text-micro text-primary flex items-center gap-0.5" title="{nComments} review comment{nComments === 1 ? '' : 's'}">
        <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 10h8m-8 4h5m-9 6l3-3h11a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v14z"/></svg>{nComments}
      </span>
    {/if}
    {@render diffStat(entry)}
    {#if entry.staged}
      <span class="text-micro text-green-400 shrink-0" aria-hidden="true">S</span>
    {/if}
    {#if changed}
      <span class="shrink-0 w-1.5 h-1.5 bg-amber-500" title="Changed since you viewed it"></span>
    {:else if viewed}
      <svg class="w-3 h-3 shrink-0 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-label="Viewed"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>
    {/if}
  </button>
{/snippet}

{#snippet sidebarSectionHeader(title: string, sectionKey: string, count: number, colorClass: string, entries: GitStatusEntry[], mode: 'stage' | 'unstage' | 'none')}
  {#if count > 0}
    <div class="flex items-center w-full bg-card/30 group/sec">
      <button
        onclick={() => toggleSection(sectionKey)}
        aria-expanded={!collapsedSections.has(sectionKey)}
        class="flex items-center gap-2 px-3 py-1 text-xs font-medium text-muted-foreground hover:text-foreground flex-1 min-w-0 text-left"
      >
        <svg class="w-2.5 h-2.5 transition-transform {collapsedSections.has(sectionKey) ? '' : 'rotate-90'}" fill="currentColor" viewBox="0 0 20 20">
          <path fill-rule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clip-rule="evenodd" />
        </svg>
        <span class={colorClass}>{title}</span>
        <span class="text-muted-foreground">{count}</span>
      </button>
      {#if mode === 'stage' && onStageAll}
        <Button size="2xs" variant="quiet" onclick={() => onStageAll(entries)} class="mr-1 opacity-0 group-hover/sec:opacity-100 focus-visible:opacity-100">stage all</Button>
      {:else if mode === 'unstage' && onUnstageAll}
        <Button size="2xs" variant="quiet" onclick={() => onUnstageAll(entries)} class="mr-1 opacity-0 group-hover/sec:opacity-100 focus-visible:opacity-100">unstage all</Button>
      {/if}
    </div>
  {/if}
{/snippet}

<svelte:window onkeydown={handleShortcuts} />

{#snippet emptyPane(title: string, hint: string | undefined, error: string | undefined)}
  <div class="pixel-bg flex-1 flex items-center justify-center text-muted-foreground text-sm relative overflow-hidden">
    {#each Array(20) as _, i (i)}
      <span
        class="blue-pixel absolute"
        style="
          width: 4px; height: 4px;
          top: {Math.round((8 + (((i * 37 + 13) * 7) % 84)) / 100 * 800 / 6) * 6}px;
          left: {Math.round((5 + (((i * 53 + 7) * 11) % 90)) / 100 * 1400 / 6) * 6}px;
          animation-delay: {(i * 1.3) % 6}s;
        "
      ></span>
    {/each}
    {#snippet emptyDetails()}
      {#if error !== undefined}
        <Notice tone="danger" class="max-w-md text-left">
          {#snippet actions()}
            {#if onRefresh}
              <Button size="2xs" variant="subtle" onclick={onRefresh} busy={isLoading}>
                {isLoading ? 'Trying…' : 'Try again'}
              </Button>
            {/if}
          {/snippet}
          <p class="break-words">{error}</p>
        </Notice>
      {:else if hint}
        <span class="text-xs text-muted-foreground flex items-center gap-1.5">
          <Pulse size="xs" />
          {hint}
        </span>
      {/if}
    {/snippet}
    {#if groveAgent}
      <GroveEmptyState variant="agent" agent={groveAgent} tab={emptyScene}>
        <div class="mt-5 flex flex-col items-center gap-2">
          <span class="text-foreground/80">{title}</span>
          {@render emptyDetails()}
        </div>
      </GroveEmptyState>
    {:else}
      <div class="relative z-10 flex flex-col items-center gap-2">
        <span>{title}</span>
        {@render emptyDetails()}
      </div>
    {/if}
  </div>
{/snippet}

<!-- Beside a thread the panel can be 350px wide: the file list then sits over
     the diff instead of taking half its width. In a short window the list
     keeps room for a heading and three rows (9.25rem) and the diff for a few
     lines, and the two scroll together. -->
<div bind:this={panelEl} tabindex="-1" data-find={active && selectedEntry ? '' : undefined} class="@container flex-1 flex overflow-hidden outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset">
<div class="flex-1 min-w-0 flex overflow-hidden {collapsed ? '' : 'flex-col overflow-y-auto @2xl:flex-row @2xl:overflow-hidden'}">
  <!-- Left: File sidebar -->
  <!-- Rows are buttons, each read out as it gets focus. The arrow keys work
       from anywhere in the list, and after a click on its empty space. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    bind:this={fileListEl}
    class="{collapsed ? 'w-9 border-r' : 'w-full max-h-[max(40%,calc(var(--around-rows)+9.25rem))] border-b @2xl:w-56 @2xl:max-h-none @2xl:border-b-0 @2xl:border-r'} flex flex-col border-border bg-sidebar shrink-0 overflow-hidden focus:outline-none focus-visible:ring-1 focus-visible:ring-primary focus-visible:ring-inset"
    style:--around-rows="{aroundRows}px"
    role="group"
    aria-label="Changed files"
    tabindex="-1"
    onkeydown={handleFileListKeydown}
  >
    {#if collapsed}
      <!-- Rail: expand button, file count, one status letter per file -->
      <div class="border-b border-border py-1.5 shrink-0 flex flex-col items-center gap-1">
        <PanelToggle {panel} label="file list" />
        <span class="text-micro text-muted-foreground tabular-nums" title="{entries.length} change{entries.length !== 1 ? 's' : ''}">{entries.length}</span>
      </div>
      <div class="flex-1 overflow-y-auto">
        {#each railEntries as entry (fileKey(entry))}
          {@const key = fileKey(entry)}
          {@const badge = statusBadge(entry.status, entry.nowIgnored)}
          {@const isSelected = key === selectedFileKey}
          {@const viewed = isViewed(entry)}
          <button
            onclick={() => selectFile(entry)}
            data-file-key={key}
            data-viewed={viewed ? 'true' : undefined}
            aria-current={isSelected ? 'true' : undefined}
            data-region-focus={isSelected ? '' : undefined}
            aria-label="{badge.name}{entry.staged ? ', staged' : ''}, {entry.filePath}{viewed ? ', viewed' : ''}"
            title="{entry.filePath}{entry.staged ? ' (staged)' : entry.status === 'conflicted' ? ' (conflict)' : ''}"
            class="w-full h-6 flex items-center justify-center text-xs font-bold border-l-2 transition-colors
              {isSelected ? 'bg-sidebar-accent border-primary' : 'border-transparent hover:bg-sidebar-accent/50'}
              {viewed && !isSelected ? 'opacity-60' : ''}"
          >
            <span class={badge.color}>{badge.label}</span>
          </button>
        {/each}
      </div>
    {:else}
      <!-- Sidebar header: search + summary -->
      <div bind:this={aboveRowsEl} class="border-b border-border px-3 py-2 shrink-0">
        <div class="flex items-center gap-1">
          <div class="relative flex-1 min-w-0">
            <svg class="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 text-muted-foreground pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              bind:this={searchInputEl}
              bind:value={searchQuery}
              onfocus={() => searchFocused = true}
              onblur={() => { setTimeout(() => searchFocused = false, 150); }}
              onkeydown={handleSearchKeydown}
              type="text"
              role="combobox"
              aria-label="Filter files"
              aria-autocomplete="list"
              aria-expanded={showDropdown}
              aria-controls={showDropdown ? `${uid}-matches` : undefined}
              aria-activedescendant={showDropdown && dropdownIndex >= 0 ? optionId(dropdownIndex) : undefined}
              placeholder="Filter files..."
              class="w-full text-xs bg-background/50 border border-border/50 px-2 py-1 pl-7 text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary"
            />
            {#if searchQuery}
              <Button
                size="icon-2xs"
                variant="quiet"
                onclick={() => { searchQuery = ''; searchInputEl?.focus(); }}
                class="absolute right-0.5 top-1/2 -translate-y-1/2"
                aria-label="Clear filter"
                title="Clear filter"
              >
                <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </Button>
            {/if}

            <!-- Dropdown -->
            {#if showDropdown}
              <div id="{uid}-matches" role="listbox" aria-label="Matching files" class="{menuPanel({ padding: 'list' })} absolute left-0 right-0 top-full mt-1 max-h-56 overflow-y-auto z-50">
                {#each dropdownEntries as entry, i (entry.filePath + ':' + entry.staged)}
                  {@const badge = statusBadge(entry.status, entry.nowIgnored)}
                  <button
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === dropdownIndex}
                    tabindex="-1"
                    onmousedown={(e) => { if (e.button === 0) selectDropdownEntry(entry); else e.preventDefault(); }}
                    onmouseenter={() => dropdownIndex = i}
                    class="{menuItem()} {i === dropdownIndex ? menuItemActive : ''}"
                  >
                    <span class="font-bold {badge.color} shrink-0" aria-hidden="true">{badge.label}</span>
                    <span class="sr-only">{badge.name}</span>
                    <span class="truncate">
                      <span class="text-muted-foreground">{dirPath(entry.filePath)}</span><span class="text-foreground">{fileName(entry.filePath)}</span>
                    </span>
                    {#if entry.staged}
                      <span class="ml-auto text-micro text-green-400 shrink-0">staged</span>
                    {/if}
                  </button>
                {/each}
              </div>
            {/if}
          </div>
          <PanelToggle {panel} label="file list" class="-mr-1.5" />
        </div>
        {#if searchQuery && filteredTotal !== entries.length && !showDropdown}
          <div class="text-micro text-muted-foreground mt-1">
            {filteredTotal} of {entries.length} files
          </div>
        {/if}
        {#if sidebarTop}
          <div class="mt-1.5 flex items-center gap-2">{@render sidebarTop()}</div>
        {/if}
        <div class="text-micro text-muted-foreground mt-1.5 flex items-center gap-2 whitespace-nowrap">
          {#if sidebarSummaryExtra}{@render sidebarSummaryExtra()}{/if}
          <span>{entries.length} change{entries.length !== 1 ? 's' : ''}</span>
          {#if sidebarSummaryNote}{@render sidebarSummaryNote()}{/if}
          {#if conflictEntries.length > 0}
            <span class="text-amber-500" title="{conflictEntries.length} file{conflictEntries.length !== 1 ? 's' : ''} in conflict">{conflictEntries.length}U</span>
          {/if}
          {#if stagedEntries.length > 0}
            <span class="text-green-400">{stagedEntries.length}S</span>
          {/if}
          {#if unstagedEntries.length > 0}
            <span class="text-yellow-400">{unstagedEntries.length}M</span>
          {/if}
          {#if untrackedEntries.length > 0}
            <span class="text-muted-foreground">{untrackedEntries.length}?</span>
          {/if}
        </div>
        {#if viewedCount > 0}
          <div class="text-micro text-green-400 mt-1 flex items-center gap-1" title="Files marked viewed (press X on the selected file)">
            <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>
            {viewedCount} of {entries.length} viewed
          </div>
        {/if}
      </div>

      <!-- Scrollable file list -->
      <div class="flex-1 overflow-y-auto">
        <!-- Left in conflict by a merge, rebase or cherry-pick: first, as they need you -->
        {#if filteredConflictEntries.length > 0}
          {@render sidebarSectionHeader('Conflicts', 'conflicts', filteredConflictEntries.length, 'text-amber-500', filteredConflictEntries, 'none')}
          {#if !collapsedSections.has('conflicts')}
            {#each filteredConflictEntries as entry (entry.filePath + ':conflict')}
              {@render sidebarFileItem(entry)}
            {/each}
          {/if}
        {/if}

        <!-- Staged -->
        {#if filteredStagedEntries.length > 0}
          {@render sidebarSectionHeader('Staged', 'staged', filteredStagedEntries.length, 'text-green-400', filteredStagedEntries, 'unstage')}
          {#if !collapsedSections.has('staged')}
            {#each filteredStagedEntries as entry (entry.filePath + ':staged')}
              {@render sidebarFileItem(entry)}
            {/each}
          {/if}
        {/if}

        <!-- Unstaged (or, in branch scope, everything tracked since the base) -->
        {#if filteredUnstagedEntries.length > 0}
          {@render sidebarSectionHeader(changesLabel, 'unstaged', filteredUnstagedEntries.length, 'text-yellow-400', filteredUnstagedEntries, hasStaging ? 'stage' : 'none')}
          {#if !collapsedSections.has('unstaged')}
            {#each filteredUnstagedEntries as entry (entry.filePath + ':unstaged')}
              {@render sidebarFileItem(entry)}
            {/each}
          {/if}
        {/if}

        <!-- Untracked -->
        {#if filteredUntrackedEntries.length > 0}
          {@render sidebarSectionHeader('Untracked', 'untracked', filteredUntrackedEntries.length, 'text-muted-foreground', filteredUntrackedEntries, hasStaging ? 'stage' : 'none')}
          {#if !collapsedSections.has('untracked')}
            {#each filteredUntrackedEntries as entry (entry.filePath + ':untracked')}
              {@render sidebarFileItem(entry)}
            {/each}
          {/if}
        {/if}
      </div>

      {#if sidebarFooter}<div bind:this={belowRowsEl} class="shrink-0">{@render sidebarFooter()}</div>{/if}
    {/if}
  </div>

  <!-- Right: Diff viewer -->
  <div class="flex-1 {collapsed ? 'min-h-0' : 'min-h-48 @2xl:min-h-0'} flex flex-col overflow-hidden">
    {#if selectedEntry}
      {@const key = fileKey(selectedEntry)}
      {@const diffResult = fileDiffs[key]}
      {@const diffLines = selectedDiffLines}
      {@const badge = statusBadge(selectedEntry.status, selectedEntry.nowIgnored)}
      {@const history = editHistoryByFile.get(selectedEntry.filePath)}
      {@const historyExpanded = editHistoryExpanded.has(key)}

      <!-- Diff header -->
      <PanelHeader class="group/diff-hdr @max-sm:flex-wrap @max-sm:gap-y-1 @max-sm:[&>:first-child]:basis-full @max-sm:[&>:last-child]:shrink">
        <span class="text-xs font-bold {badge.color}">{badge.label}</span>

        <button
          onclick={() => openInEditor(selectedEntry.filePath)}
          class="text-xs text-foreground/80 hover:text-primary hover:underline cursor-pointer truncate"
          title="Open in editor"
        >
          <span class="text-muted-foreground">{dirPath(selectedEntry.filePath)}</span>{fileName(selectedEntry.filePath)}
        </button>

        {@render diffStat(selectedEntry)}

        {#if selectedEntry.conflict}
          <span class="text-micro text-amber-500 shrink-0">Conflict: {CONFLICT_KINDS[selectedEntry.conflict]}</span>
        {/if}

        {#if selectedEntry.origPath}
          <span class="text-xs text-muted-foreground truncate">← {selectedEntry.origPath}</span>
        {/if}

        <CopyButton text={selectedEntry.filePath} class="opacity-0 group-hover/diff-hdr:opacity-100 focus-visible:opacity-100 shrink-0" />

        {#if history && history.edits.length > 0}
          <Button
            bind:ref={editsButton}
            size="xs"
            variant="quiet"
            onclick={() => toggleEditHistory(key)}
            aria-expanded={historyExpanded}
            class={historyExpanded ? 'text-foreground' : ''}
            title="Show individual edits from this thread"
          >
            {history.edits.length} edit{history.edits.length !== 1 ? 's' : ''}
          </Button>
        {/if}

        {#if !linkedRepo && isMarkdownFile(selectedEntry.filePath) && selectedEntry.status !== 'deleted'}
          <Button
            size="xs"
            variant="quiet"
            onclick={() => previewMarkdown(selectedEntry.filePath)}
            disabled={previewMissing[selectedEntry.filePath]}
            title={previewMissing[selectedEntry.filePath]
              ? `${selectedEntry.filePath} is no longer in the worktree`
              : 'Read the file as it is now, rendered, in the Focus panel'}
          >
            Preview
          </Button>
        {/if}

        {#snippet actions()}
          <div class="flex items-center gap-2 @max-sm:flex-wrap @max-sm:gap-y-1">
            {#if selectedHunkCount > 1 && !diffHeldBack}
              <div class="flex items-center">
                <Button size="icon-xs" variant="quiet" onclick={() => gotoHunk(-1)} title="Previous hunk (P)" aria-label="Previous hunk" aria-keyshortcuts="p">
                  <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7" /></svg>
                </Button>
                <Button size="icon-xs" variant="quiet" onclick={() => gotoHunk(1)} title="Next hunk (N)" aria-label="Next hunk" aria-keyshortcuts="n">
                  <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" /></svg>
                </Button>
              </div>
            {/if}
            <label class="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer select-none" title="Mark this file as viewed (X). Clears automatically if the file changes again.">
              <!-- Bound, not `checked` alone: ticking it goes on to the next
                   file, whose answer is the same as this one's was, and Svelte
                   would then leave the tick there. -->
              <input type="checkbox" bind:checked={() => isViewed(selectedEntry), () => toggleViewed(selectedEntry)} aria-keyshortcuts="x" class="accent-green-500" />
              Viewed
              {#if changedSinceViewed(selectedEntry)}
                <span class="text-micro text-amber-500">· changed since</span>
              {/if}
            </label>
            {#if !hasStaging || isOwnRepository(selectedEntry)}
              <!-- No staging for this source (branch scope / checkpoints): the diff doesn't map onto the index.
                   Nor for a repository inside the project, which main refuses. -->
            {:else if selectedEntry.staged}
              <Button size="xs" variant="subtle" onclick={() => unstageEntry(selectedEntry)} title="Unstage this file (S)" aria-keyshortcuts="s">
                Unstage
              </Button>
            {:else if selectedEntry.status === 'conflicted'}
              <Button
                size="xs"
                variant="subtle-primary"
                onclick={() => stageEntry(selectedEntry)}
                disabled={resolveBlocked !== null}
                title={resolveBlocked === 'markers'
                  ? 'It still has conflict markers (<<<<<<< and >>>>>>>). Edit them out first, or ask the agent to'
                  : 'Mark the conflict resolved: stage the file as it is now, with git add (S)'}
                aria-keyshortcuts="s"
              >
                Mark resolved
              </Button>
            {:else}
              <Button size="xs" variant="subtle-primary" onclick={() => stageEntry(selectedEntry)} title="Stage this file (S)" aria-keyshortcuts="s">
                Stage
              </Button>
            {/if}
            <Button size="xs" variant="quiet" onclick={() => sideBySide = !sideBySide} title={sideBySide ? 'Show the changes in one column (V)' : 'Show the old and new file side by side (V)'} aria-keyshortcuts="v" class="select-none">
              {sideBySide ? 'unified' : 'side-by-side'}
            </Button>
            {#if onRefresh}
              <Button
                size="icon-2xs"
                variant="quiet"
                onclick={onRefresh}
                title="Refresh"
                aria-label="Refresh"
                busy={isLoading}
              >
                <svg class="size-3.5 {isLoading ? 'animate-spin' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
              </Button>
            {/if}
            {#if headerActions}{@render headerActions(selectedEntry)}{/if}
          </div>
        {/snippet}
      </PanelHeader>

      {#if findOpen}
        <FindBar
          bind:this={findBar}
          bind:query={() => findQuery, (q: string) => { findQuery = q; finder?.search(q); }}
          label="Find in this file"
          {found}
          none="No matches in the lines shown"
          onstep={(by: 1 | -1) => finder?.step(by)}
          onclose={closeFind}
        />
      {/if}

      <!-- Diff content -->
      <div class="flex-1 overflow-y-auto px-4 py-2" bind:this={diffContainer}>
        {#each selectedNotes as { tone, text } (text)}
          <Notice {tone} class="mb-2"><p>{text}</p></Notice>
        {/each}
        {#each looseNotes as { comment, draft, place } (comment?.id ?? draft?.id)}
          <ReviewCommentCard {comment} {draft} {place} actions={commentActions} />
        {/each}
        {#if isOwnRepository(selectedEntry)}
          <Notice tone="neutral"><p>{ownRepositoryReason(selectedEntry.filePath)}</p></Notice>
        {:else if diffResult?.kind === 'image'}
          <ImageDiffView before={diffResult.before} after={diffResult.after} />
        {:else if diffResult?.kind === 'binary'}
          <Notice tone="neutral"><p>Binary file — no text diff to display.</p></Notice>
        {:else if diffResult?.kind === 'tooLarge'}
          <Notice tone="neutral"><p>Too large to show here ({diffResult.atLeast ? 'over ' : ''}{formatFileSize(diffResult.bytes)}).</p></Notice>
        {:else if diffHeldBack}
          <LargeDiffNotice kind="diff" size={selectedDiffSize} onShow={() => { largeDiffShown = { ...largeDiffShown, [key]: true }; keepInPanel(); }} />
        {:else if diffLines.length > 0}
          <DiffView
            bind:this={diffView}
            lines={displayLines}
            {sideBySide}
            deferHighlight={selectedDiffLarge || isLargeDiff({ lines: displayLines.length, chars: selectedDiffSize.chars })}
            maxHeight="none"
            filePath={selectedEntry.filePath}
            onExpand={expandContext}
            comments={placedComments}
            drafts={placedDrafts}
            {commentActions}
            {onAddComment}
            onEscape={() => reviewStore.closeUntouchedDrafts(reviewKey, commentContext)}
            conflict={selectedEntry.status === 'conflicted' ? { operation } : null}
          />
        {:else if key in diffErrors}
          <Notice tone="danger" class="items-center">
            {#snippet actions()}
              <Button size="2xs" variant="subtle" onclick={() => void loadDiff(selectedEntry, true).then(() => keepInPanel())}>Try again</Button>
            {/snippet}
            <p class="break-words">Couldn't load the diff: {diffErrors[key]}</p>
          </Notice>
        {:else if diffResult === undefined}
          <!-- Its first read: a reload keeps the last diff on screen instead. -->
          <div class="text-xs text-muted-foreground py-2">Loading diff…</div>
        {:else if hasStaging && diffResult.kind === 'text' && !diffResult.patch && selectedEntry.status === 'modified' && !selectedEntry.staged}
          <!-- Git lists a file by its size, without reading it, until it's staged. -->
          <Notice tone="neutral"><p>Git finds no changes to show here. If the file stays in the list, only its line endings differ, or something else git evens out when it stores a file. Staging it takes it off the list.</p></Notice>
        {:else if selectedNotes.length === 0}
          <div class="text-xs text-muted-foreground py-2">No diff available</div>
        {/if}

        <!-- Edit history sub-section -->
        {#if history && historyExpanded}
          <div data-no-find class="mt-2 border-t border-border/50 pt-2">
            <div class="text-xs text-muted-foreground mb-1.5 font-medium">Edit History</div>
            {#each history.edits as edit, idx (edit.id)}
              {@const info = editInfoFor(edit, selectedEntry.filePath)}
              {@const held = quickDiffFor(info, edit).large && !largeEditShown[edit.id]}
              {@const editDiff = held ? null : editDiffFor(info, edit, !!editCompared[edit.id])}
              {#if held || (editDiff && editDiff.lines.length > 0)}
                <div class="mb-2 {idx > 0 ? 'border-t border-border/30 pt-2' : ''}">
                  <div class="text-micro text-muted-foreground mb-1">
                    {edit.toolName} #{idx + 1}
                  </div>
                  {#if held}
                    <!-- Held back before its diff is worked out in full. -->
                    <LargeDiffNotice kind="edit" size={info.size} label={`Show ${edit.toolName} #${idx + 1}`} onShow={() => { largeEditShown = { ...largeEditShown, [edit.id]: true }; keepInPanel(() => editsButton); }} />
                  {:else if editDiff}
                    {#if !editDiff.linedUp}<OldThenNewNotice diff={editDiff} label={`Compare ${edit.toolName} #${idx + 1} line by line`} onCompare={() => { editCompared = { ...editCompared, [edit.id]: true }; keepInPanel(() => editsButton); }} />{/if}
                    <!-- Idle-time colouring, as in the thread: a page of edits draws at once. -->
                    <DiffView lines={editDiff.lines} sideBySide={false} maxHeight="300px" filePath={selectedEntry.filePath} deferHighlight />
                  {/if}
                </div>
              {/if}
            {/each}
          </div>
        {/if}
      </div>
    {:else if entries.length === 0}
      {@render emptyPane(emptyTitle, emptyHint, emptyError)}
    {:else}
      {@render emptyPane('Select a file to view changes', undefined, undefined)}
    {/if}
    {#if openStrays.length > 0}
      <div class="border-t border-primary/30 bg-card/60 px-2 py-1 shrink-0 max-h-1/2 overflow-y-auto">
        {#each openStrays as { id, comment, draft } (id)}
          <ReviewCommentCard {comment} {draft} place={{ at: 'hidden' }} file={(comment ?? draft)?.filePath} actions={commentActions} />
        {/each}
      </div>
    {/if}
    {#if comments.length > 0 || awayDrafts.length > 0}
      <div data-review-bar class="border-t border-primary/30 bg-card/60 px-4 py-1.5 shrink-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {#if comments.length > 0}
          {@const files = new Set(comments.map(c => c.filePath)).size}
          <span class="text-foreground/80">{comments.length} review comment{comments.length === 1 ? '' : 's'}</span>
          <span class="text-muted-foreground">across {files} file{files === 1 ? '' : 's'}</span>
        {/if}
        {#if strayComments.length > 0}
          <Button size="2xs" variant="subtle" onclick={toggleStrayComments} aria-expanded={strayCommentsOpen} title="Show the comments on files that aren't in this list, to read, edit or delete them">
            {strayComments.length} not in this list
          </Button>
        {/if}
        {#if awayDrafts.length > 0}
          <Button size="2xs" variant="subtle" onclick={goToUnfinished} title="Go to a comment you started and haven't added">
            {awayDrafts.length} unfinished comment{awayDrafts.length === 1 ? '' : 's'}
          </Button>
        {/if}
        {#if comments.length > 0}
          <div class="ml-auto flex flex-wrap items-center gap-1.5">
            {#if reviewBarActions}{@render reviewBarActions()}{/if}
            <Button size="2xs" variant="outline-destructive" onclick={discardReview}>Discard</Button>
            <Button size="2xs" variant="subtle" onclick={reviewToPrompt} disabled={sendingReview} title="Put the batched comments into the prompt so you can edit before sending">To prompt</Button>
            <Button size="2xs" onclick={sendReview} disabled={sendingReview} title="Send all comments to the agent as one prompt (queued if it is busy)">
              Send to agent
            </Button>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>
</div>

<!-- Text-selection actions (Bookmark / To prompt) over the diff content -->
<SelectionMenu {sessionId} container={diffContainer} />

{#if dialogs}{@render dialogs()}{/if}
