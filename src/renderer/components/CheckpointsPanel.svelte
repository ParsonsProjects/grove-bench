<script lang="ts">
  import { untrack } from 'svelte';
  import { checkpointStore, FULL_THREAD_UUID, type CheckpointDiffMode } from '../stores/checkpoints.svelte.js';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { store as sessionStore } from '../stores/sessions.svelte.js';
  import ReviewDiffPanel from './ReviewDiffPanel.svelte';
  import GroveEmptyState from './GroveEmptyState.svelte';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { conversationAgent } from '../lib/session-sprite-state.js';
  import { panelStore } from '../stores/panels.svelte.js';
  import PanelToggle from './PanelToggle.svelte';
  import type { DiffStats, FileDiffResult, GitStatusEntry, LeftOutPath, RewindOptions } from '../../shared/types.js';
  import { canRewindThread } from '../lib/agent-commands.js';
  import { AGENTS_FIRST, AGENTS_STOP, FILES_REPLACED, linkedStay, othersGoToo, startsAfresh } from '../lib/rewind-text.js';
  import { agentsInBackground } from '../lib/thread-working.js';
  import { otherThreadsHere } from '../lib/folder-sharers.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { PanelHeader } from '$lib/components/ui/panel-header/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import ReopenFollowUps from './ReopenFollowUps.svelte';
  import { endedSince, reopenFollowUps } from '../lib/rewind-follow-ups.js';
  import { errorMessage } from '../../shared/error-message.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { nameList } from '../lib/name-list.js';

  let { sessionId }: { sessionId: string } = $props();

  let checkpoints = $derived(checkpointStore.getCheckpoints(sessionId));
  let isLoading = $derived(checkpointStore.isLoading(sessionId));
  /** The list has been read: before that, none listed means not read yet. */
  let loaded = $derived(checkpointStore.hasLoaded(sessionId));
  /** Why the list couldn't be read (the last one read stays). */
  let listError = $derived(checkpointStore.getError(sessionId));
  let selectedUuid = $derived(checkpointStore.getSelected(sessionId));
  let files = $derived(checkpointStore.getFiles(sessionId));
  let sourceKey = $derived(checkpointStore.getSourceKey(sessionId));
  let isDiffLoading = $derived(checkpointStore.isDiffLoading(sessionId));
  let rewindPoints = $derived(messageStore.getRewindPoints(sessionId));
  let history = $derived(checkpointStore.getHistory(sessionId));
  /** Those with a snapshot, the only ones to pick. */
  let taken = $derived(checkpoints.filter((c) => !c.missing));
  let diffMode = $derived(checkpointStore.getDiffMode(sessionId));
  /** The conversation's agent on its bench above the empty messages. */
  let groveAgent = $derived(settingsStore.current.groveCharacters ? conversationAgent(sessionId) : null);
  /** The turn list folded down to a rail of turn numbers. */
  let listCollapsed = $derived(panelStore.isCollapsed('checkpointList'));
  let rewinding = $state(false);
  let error = $state('');

  type RewindMode = 'files' | 'all' | 'conversation';
  const REWIND_OPTIONS: Record<RewindMode, RewindOptions | undefined> = {
    all: undefined,
    files: { filesOnly: true },
    conversation: { conversationOnly: true },
  };
  /** The rewind waiting on Confirm, and the checkpoint it was asked about:
   *  each one discards work, and nothing keeps the files as they are now,
   *  so none runs on the first click. */
  let confirming = $state<{ mode: RewindMode; uuid: string } | null>(null);
  /** The button that asked, which gets the keyboard back from the question. */
  let askedFrom: Element | null = null;
  let listEl = $state<HTMLElement | null>(null);

  let isFullThread = $derived(selectedUuid === FULL_THREAD_UUID);
  let statsByUuid = $derived(new Map(history.entries.map(e => [e.uuid, e])));
  let hasAnyChanges = $derived(history.total.filesChanged > 0);
  const leftOut = (why: LeftOutPath['why']) => (history.leftOut ?? []).filter((l) => l.why === why).map((l) => l.path);

  function getMessageText(uuid: string): string {
    // Prefer text stored in the checkpoint itself (persisted in git commit message),
    // fall back to in-memory rewind points, then generic label. Older builds
    // stored the sent text, which starts with attached file content; skip that.
    const cp = checkpoints.find(c => c.uuid === uuid);
    if (cp?.text && !/^<(file|folder) path="/.test(cp.text)) return cp.text;
    const point = rewindPoints.find(p => p.uuid === uuid);
    return point?.text ?? `Turn checkpoint`;
  }

  /** The other threads in this folder, whose changes go back too. */
  let others = $state<string[]>([]);

  function ask(mode: RewindMode) {
    if (!selectedUuid || isFullThread) return;
    others = [];
    if (mode !== 'conversation') void otherThreadsHere(sessionId).then((names) => { others = names; });
    askedFrom = document.activeElement;
    confirming = { mode, uuid: selectedUuid };
    reopen = true;
    // Show what it would undo: everything since this checkpoint, as of now.
    if (mode !== 'conversation') void checkpointStore.showSinceNow(sessionId);
  }

  function showMode(mode: CheckpointDiffMode) {
    // The question is about what Since here lists.
    if (confirming && confirming.mode !== 'conversation') confirming = null;
    void checkpointStore.setDiffMode(sessionId, mode);
  }

  function cancelAsk() {
    confirming = null;
    void keepFocus(() => askedFrom);
  }

  async function handleRewind({ mode, uuid }: { mode: RewindMode; uuid: string }) {
    if (rewinding) return;
    const toReopen = reopen ? undone : [];
    confirming = null;
    rewinding = true;
    error = '';
    void keepFocus(() => askedFrom);
    try {
      await messageStore.executeRewind(sessionId, uuid, REWIND_OPTIONS[mode]);
      void reopenFollowUps(toReopen);
      // The selected checkpoint (and any later ones) may now be pruned — drop the
      // stale selection/diff before reloading the list.
      checkpointStore.clearSelection(sessionId);
      void checkpointStore.refresh(sessionId);
      void keepFocus(() => listEl?.querySelector('[data-region-focus]'));
    } catch (e) {
      error = errorMessage(e, 'Rewind failed');
    } finally {
      rewinding = false;
    }
  }

  let selectedCheckpoint = $derived(checkpoints.find(c => c.uuid === selectedUuid));
  /** How many messages after the selected one have no snapshot: what their
   *  turns changed is in with its own. */
  let alsoCovers = $derived.by(() => {
    const at = checkpoints.findIndex((c) => c.uuid === selectedUuid);
    let from = at;
    while (from > 0 && checkpoints[from - 1].missing) from--;
    // Not those after a /clear, which takes a snapshot of its own.
    return at < 0 || checkpoints[at].beforeClear ? 0 : at - from;
  });
  /** Its message has left the thread (before a /clear, or the target of an
   *  earlier rewind): main restores only its files (rewindFiles). */
  let selectedFilesOnly = $derived(!!selectedCheckpoint?.beforeClear || selectedCheckpoint?.inThread === false);
  let agentName = $derived(agentsStore.get(sessionStore.sessions.find((s) => s.id === sessionId)?.agentType)?.displayName ?? 'The agent');
  let agentsRunning = $derived(agentsInBackground(sessionId));
  /** The question for the pending rewind, while its checkpoint is still the
   *  one selected and listed: what it discards (files back to before the
   *  turn, as the checkpoint is taken before its prompt) and its button. */
  let prompt = $derived.by(() => {
    if (!confirming || confirming.uuid !== selectedUuid || !selectedCheckpoint) return null;
    const at = `#${selectedCheckpoint.turn}`;
    const thread = 'This turn and later ones leave the thread, and the checkpoints after it are deleted.';
    const linked = (sessionStore.sessions.find((s) => s.id === sessionId)?.linkedRepos ?? []).map((r) => sessionStore.nameInThread(sessionId, r));
    const shared = (linked.length > 0 ? ` ${linkedStay(linked)}` : '') + (others.length > 0 ? ` ${othersGoToo(others)}` : '');
    const stops = agentsRunning ? ` ${AGENTS_STOP}` : '';
    const afresh = canRewindThread(sessionId) ? '' : ` ${startsAfresh(agentName)}`;
    switch (confirming.mode) {
      case 'files':
        return { message: `Restore files to ${at}? They go back to before this turn: ${FILES_REPLACED}.${shared}`, confirm: 'Restore' };
      case 'conversation':
        return { message: `Rewind the thread to ${at}? ${thread} Files stay as they are.${stops}${afresh}`, confirm: 'Rewind thread' };
      case 'all':
        return { message: `Rewind to ${at}? Files go back to before this turn: ${FILES_REPLACED}.${shared} ${thread}${stops}${afresh}`, confirm: 'Rewind' };
    }
  });
  /** Follow-ups whose work goes when the files go back. */
  let undone = $derived(!prompt || confirming?.mode === 'conversation' ? [] : endedSince(sessionId, selectedCheckpoint?.at));
  let reopen = $state(true);
  /** Why the pending question can't show what it would change in the files,
   *  or null. Until it can, they aren't put back: they'd go unseen. */
  let filesUnread = $derived(confirming && confirming.mode !== 'conversation' ? files?.error ?? files?.scopeError ?? null : null);
  let cantConfirm = $derived(!!confirming && confirming.mode !== 'conversation' && (files === null || filesUnread !== null || (confirming.mode === 'files' && agentsRunning)));

  /** By turn is on screen. */
  let active = $derived(sessionStore.activeSessionId === sessionId && messageStore.getActiveTab(sessionId) === 'checkpoints');
  // Opening the tab reads the list (WorkspacePane); this covers it showing
  // without that (its thread is opened again), so it can't sit on Loading.
  $effect(() => {
    if (active) return untrack(() => checkpointStore.watch(sessionId));
  });
  // Its git status is read again whenever its files may have changed (a tool
  // or a turn that ended, a command in the terminal, the window back in
  // focus, the thread back on screen, another thread in the folder), so this
  // goes by that. Opening the tab reads everything itself.
  let gitStatus = $derived(gitStatusStore.statusBySession[sessionId]);
  let seenStatus = untrack(() => gitStatus);
  $effect(() => {
    if (gitStatus === seenStatus) return;
    seenStatus = gitStatus;
    if (untrack(() => active)) checkpointStore.scheduleRefresh(sessionId);
  });

  /** What F6 and the tab's shortcut land on while no file is listed: the
   *  turn picked, or the newest. With files, the one selected is marked. */
  let landOn = $derived((files?.entries.length ?? 0) > 0 ? null : selectedUuid ?? taken[0]?.uuid ?? null);
  /** Index of the first pre-clear entry in the newest-first list (divider position). */
  let firstBeforeClearIdx = $derived(checkpoints.findIndex(c => c.beforeClear));

  function loadDiff(entry: GitStatusEntry) {
    // Its whole content would show as deleted, though it is still there.
    if (entry.nowIgnored) return Promise.resolve<FileDiffResult>({ kind: 'text', patch: '' });
    return checkpointStore.loadFileDiff(sessionId, entry);
  }
  function loadFileLines(entry: GitStatusEntry) { return checkpointStore.loadFileLines(sessionId, entry); }

  let comparisonLabel = $derived(
    isFullThread ? 'all turns' : `checkpoint #${selectedCheckpoint?.turn ?? '?'}, ${diffMode === 'since' ? 'since here' : alsoCovers > 0 ? `this turn and the ${alsoCovers} after it` : 'this turn'}`,
  );
  // The first load has no file list yet: say so in the diff pane, next to the
  // (empty) file sidebar, rather than swapping the whole layout out.
  let emptyTitle = $derived(
    isDiffLoading && !files
      ? 'Loading diff…'
      : files?.error !== undefined
        ? "Couldn't read the changes"
        : files?.scopeError
          ?? (isFullThread ? 'No file changes in this thread' : diffMode === 'turn' ? `No file changes in ${alsoCovers > 0 ? 'these turns' : 'this turn'}` : 'No file changes since this checkpoint'),
  );
</script>

{#snippet retry()}
  <Button size="2xs" variant="subtle" onclick={() => checkpointStore.reload(sessionId)} busy={isLoading}>
    {isLoading ? 'Trying…' : 'Try again'}
  </Button>
{/snippet}

{#snippet statsBadge(stats: DiffStats | undefined)}
  {#if stats && stats.filesChanged > 0}
    <span class="shrink-0 text-micro tabular-nums flex items-center gap-1 leading-none mt-0.5">
      {#if stats.additions}<span class="text-green-400">+{stats.additions}</span>{/if}
      {#if stats.deletions}<span class="text-red-400">−{stats.deletions}</span>{/if}
    </span>
  {/if}
{/snippet}

{#snippet noSnapshotRow(text: string, rail: boolean)}
  {@const why = 'The snapshot for this message failed, so what its turn changed counts as part of the one before it'}
  <div
    class="flex text-xs border-b border-border/50 text-muted-foreground {rail ? 'h-7 items-center justify-center' : 'items-start gap-2 px-3 py-2'}"
    title={rail ? `${text}: ${why}` : why}
    data-no-snapshot
  >
    <Badge tone="warning" class="font-mono {rail ? '' : 'mt-0.5'}">?</Badge>
    {#if !rail}
      <span class="flex-1 min-w-0 truncate leading-tight">{text}</span>
      <span class="shrink-0 text-micro mt-0.5">No snapshot</span>
    {/if}
  </div>
{/snippet}

{#if checkpoints.length === 0 && listError !== null}
  <div class="pixel-bg flex-1 flex items-center justify-center p-6 relative overflow-hidden">
    <div class="max-w-md flex flex-col items-center gap-2 text-center">
      <p class="text-sm text-foreground">Couldn't load the checkpoints</p>
      <Notice tone="danger" class="items-center text-left" actions={retry}>
        <p class="break-words">{listError}</p>
      </Notice>
    </div>
  </div>
{:else if checkpoints.length === 0 && !loaded}
  <div class="pixel-bg flex-1 flex items-center justify-center text-muted-foreground text-xs relative overflow-hidden">
    Loading checkpoints…
  </div>
{:else if checkpoints.length === 0}
  <div class="pixel-bg flex-1 flex items-center justify-center text-muted-foreground text-xs relative overflow-hidden">
    {#if groveAgent}
      <GroveEmptyState variant="agent" agent={groveAgent} tab="checkpoints">
        <p class="font-pixel text-base mt-5 mb-2 text-foreground/90">No checkpoints yet</p>
        <p class="text-xs text-muted-foreground max-w-md">Each message you send saves one, so you can see what its turn changed and rewind to it.</p>
      </GroveEmptyState>
    {:else}
      No checkpoints yet — send a message to create one.
    {/if}
  </div>
{:else}
  {#if listError !== null}
    <Notice tone="danger" class="items-center shrink-0 border-b border-b-border" actions={retry}>
      <p>Couldn't refresh the checkpoints: {listError}</p>
    </Notice>
  {/if}
  {#if history.leftOut?.length}
    <Notice tone="warning" class="shrink-0 border-b border-b-border">
      <p>
        {#if leftOut('no-commits').length > 0}
          Checkpoints leave out {nameList(leftOut('no-commits'))}: {leftOut('no-commits').length === 1 ? 'a git repository' : 'git repositories'} with no commits yet, which git can't take in.
        {/if}
        {#if leftOut('unreadable').length > 0}
          Checkpoints leave out {nameList(leftOut('unreadable'))}, which couldn't be read: another program may have {leftOut('unreadable').length === 1 ? 'it' : 'them'} open.
        {/if}
        {#if leftOut('too-large').length > 0}
          Checkpoints leave out {nameList(leftOut('too-large'))}, as {leftOut('too-large').length === 1 ? 'a file' : 'files'} over 100 MB that git doesn't track.
        {/if}
        Changes in there aren't shown here, and a rewind leaves them as they are.
      </p>
    </Notice>
  {/if}
  <!-- Beside a thread there is no room for the turns next to the files and
       the diff, so they go on top (as ReviewDiffPanel's files do). -->
  <div class="@container flex-1 flex overflow-hidden">
  <div class="flex-1 min-w-0 flex overflow-hidden {listCollapsed ? '' : 'flex-col @2xl:flex-row'}">
    <!-- Left: Checkpoint list -->
    <div bind:this={listEl} class="{listCollapsed ? 'w-9 border-r' : 'w-full max-h-1/4 border-b @2xl:w-56 @2xl:max-h-none @2xl:border-b-0 @2xl:border-r'} flex flex-col border-border bg-sidebar shrink-0 overflow-hidden">
      {#if listCollapsed}
        <!-- Rail: expand button, All turns, one turn number per checkpoint -->
        <div class="border-b border-border py-1.5 shrink-0 flex justify-center">
          <PanelToggle panel="checkpointList" label="checkpoint list" />
        </div>
        <button
          onclick={() => checkpointStore.selectFullThread(sessionId)}
          aria-current={isFullThread ? 'true' : undefined}
          data-region-focus={landOn === FULL_THREAD_UUID ? '' : undefined}
          class="w-full h-7 flex items-center justify-center border-b border-border border-l-2 transition-colors
            {isFullThread ? 'bg-sidebar-accent border-l-primary' : 'border-l-transparent hover:bg-accent/30'}"
          title="All turns: everything changed since the thread started"
          aria-label="All turns"
        >
          <svg class="w-3 h-3 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h7" />
          </svg>
        </button>
        <div class="flex-1 overflow-y-auto">
          {#each checkpoints as cp, i (cp.uuid)}
            {#if i === firstBeforeClearIdx}
              <div class="h-1 bg-muted/60" title="Turns below are from before /clear"></div>
            {/if}
            {#if cp.missing}{@render noSnapshotRow(getMessageText(cp.uuid), true)}{:else}
            <button
              onclick={() => checkpointStore.selectCheckpoint(sessionId, cp.uuid)}
              aria-current={cp.uuid === selectedUuid ? 'true' : undefined}
              data-region-focus={landOn === cp.uuid ? '' : undefined}
              class="w-full h-7 flex items-center justify-center text-micro font-mono border-b border-border/50 border-l-2 transition-colors
                {cp.uuid === selectedUuid ? 'bg-sidebar-accent border-l-primary text-foreground' : 'border-l-transparent hover:bg-accent/30 text-muted-foreground'}
                {cp.beforeClear && cp.uuid !== selectedUuid ? 'opacity-60' : ''}"
              title="#{cp.turn}: {getMessageText(cp.uuid)}"
              data-turn={cp.turn}
            >
              {cp.turn}
            </button>
            {/if}
          {/each}
        </div>
      {:else}
        <div class="border-b border-border pl-3 pr-1.5 py-1.5 shrink-0 flex items-center justify-between">
          <span class="text-xs text-muted-foreground">{taken.length} checkpoint{taken.length !== 1 ? 's' : ''}</span>
          <PanelToggle panel="checkpointList" label="checkpoint list" />
        </div>

        <!-- Full-thread cumulative diff entry -->
        <button
          onclick={() => checkpointStore.selectFullThread(sessionId)}
          aria-current={isFullThread ? 'true' : undefined}
          data-region-focus={landOn === FULL_THREAD_UUID ? '' : undefined}
          class="w-full flex items-start gap-2 px-3 py-2 text-left text-xs border-b border-border transition-colors
            {isFullThread ? 'bg-sidebar-accent border-l-2 border-l-primary' : 'hover:bg-accent/30'}"
          title="Cumulative diff of everything changed since the thread started"
        >
          <svg class="w-3 h-3 shrink-0 mt-0.5 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h7" />
          </svg>
          <span class="flex-1 min-w-0 truncate text-foreground/80 leading-tight font-medium">All turns</span>
          {#if hasAnyChanges}
            {@render statsBadge(history.total)}
          {/if}
        </button>

        <div class="flex-1 overflow-y-auto">
          {#each checkpoints as cp, i (cp.uuid)}
            {@const isSelected = cp.uuid === selectedUuid}
            {@const text = getMessageText(cp.uuid)}
            {@const stats = statsByUuid.get(cp.uuid)}
            {#if i === firstBeforeClearIdx}
              <SectionLabel
                class="px-3 py-1 bg-muted/30 border-b border-border/50"
                title="Turns from a thread that was cleared with /clear. Their files can still be restored."
              >
                Before /clear
              </SectionLabel>
            {/if}
            {#if cp.missing}{@render noSnapshotRow(text, false)}{:else}
            <button
              onclick={() => checkpointStore.selectCheckpoint(sessionId, cp.uuid)}
              aria-current={cp.uuid === selectedUuid ? 'true' : undefined}
              data-region-focus={landOn === cp.uuid ? '' : undefined}
              class="w-full flex items-start gap-2 px-3 py-2 text-left text-xs border-b border-border/50 transition-colors
                {isSelected ? 'bg-sidebar-accent border-l-2 border-l-primary' : 'hover:bg-accent/30'}"
            >
              <Badge variant="solid" tone="muted" class="font-mono mt-0.5">#{cp.turn}</Badge>
              <span class="flex-1 min-w-0 truncate leading-tight {cp.beforeClear ? 'text-muted-foreground' : 'text-foreground/80'}">
                {text.length > 80 ? text.slice(0, 80) + '...' : text}
              </span>
              {@render statsBadge(stats)}
            </button>
            {/if}
          {/each}
        </div>
      {/if}
    </div>

    <!-- Right: Detail pane -->
    <div class="pixel-bg flex-1 min-h-0 flex flex-col overflow-hidden relative">
      {#if !selectedUuid}
        <div class="flex-1 flex items-center justify-center text-muted-foreground text-xs">
          {#if groveAgent}
            <GroveEmptyState variant="agent" agent={groveAgent} tab="checkpoints">
              <p class="font-pixel text-base mt-5 mb-2 text-foreground/90">Select a checkpoint to view changes</p>
              <p class="text-xs text-muted-foreground max-w-md">Pick a turn on the left to see what it changed, or All turns for the whole thread.</p>
            </GroveEmptyState>
          {:else}
            Select a checkpoint to view changes
          {/if}
        </div>
      {:else}
        <!-- Header -->
        <PanelHeader>
          {#if isFullThread}
            <span class="text-xs text-foreground truncate font-medium">Full thread diff</span>
            {#if hasAnyChanges}
              <span class="text-micro text-muted-foreground shrink-0">
                {history.total.filesChanged} file{history.total.filesChanged !== 1 ? 's' : ''}
              </span>
              {@render statsBadge(history.total)}
            {/if}
          {:else}
            <Badge variant="solid" tone="muted" class="font-mono">#{selectedCheckpoint?.turn}</Badge>
            <span class="text-xs text-foreground truncate">
              {getMessageText(selectedUuid)}
            </span>
          {/if}
          {#snippet actions()}
            {#if !isFullThread}
              <!-- Diff mode toggle -->
              <Segmented.Root
                bind:value={() => diffMode, (v) => showMode(v as CheckpointDiffMode)}
                class="mr-1"
                aria-label="Diff mode"
              >
                <Segmented.Item value="turn" title="Show what this turn changed">This turn</Segmented.Item>
                <Segmented.Item value="since" title="Show everything changed since this checkpoint (what a rewind would undo)">
                  Since here
                </Segmented.Item>
              </Segmented.Root>
              {#if selectedFilesOnly}
                <!-- Its message has left the thread (a /clear, or an earlier
                     rewind); only the files can come back. -->
                <Button
                  size="xs"
                  variant="outline-destructive"
                  onclick={() => ask('files')}
                  busy={rewinding}
                  disabled={agentsRunning}
                  title={agentsRunning ? AGENTS_FIRST : 'Restore files to this checkpoint. Its message has left the thread, so the thread is left as is. Asks first.'}
                >
                  {rewinding ? 'Restoring...' : 'Restore files'}
                </Button>
              {:else}
                <Button
                  size="xs"
                  variant="outline-destructive"
                  onclick={() => ask('all')}
                  busy={rewinding}
                  title="Restore files and rewind thread to this point. Asks first."
                >
                  {rewinding ? 'Rewinding...' : 'Rewind all'}
                </Button>
                <Button
                  size="xs"
                  variant="subtle"
                  onclick={() => ask('conversation')}
                  busy={rewinding}
                  title="Only rewind thread, keep current files. Asks first."
                >
                  Thread only
                </Button>
              {/if}
            {/if}
            {#if files?.entries.length === 0 && files.error === undefined}
              <!-- With a file listed, this is in its header. -->
              <Button
                size="icon-2xs"
                variant="quiet"
                onclick={() => checkpointStore.reload(sessionId)}
                title="Refresh"
                aria-label="Refresh"
                busy={isDiffLoading}
              >
                <svg class="size-3.5 {isDiffLoading ? 'animate-spin' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
              </Button>
            {/if}
          {/snippet}
        </PanelHeader>

        {#if prompt}
          <Confirm
            class="shrink-0 border-b border-border px-3 py-2"
            message={prompt.message}
            confirm={prompt.confirm}
            disabled={cantConfirm}
            busy={rewinding}
            onkeydown={(e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); cancelAsk(); } }}
            oncancel={cancelAsk}
            onconfirm={() => confirming && handleRewind(confirming)}
          >
            <ReopenFollowUps followUps={undone} bind:checked={reopen} />
          </Confirm>
        {/if}

        {#if prompt && filesUnread !== null}
          <Notice tone="danger" class="shrink-0 border-b border-b-border" actions={retry}>
            <p>Couldn't show what this would change in your files, so they can't be put back yet: {filesUnread}</p>
          </Notice>
        {/if}

        {#if error}
          <Notice tone="danger" class="shrink-0 border-b border-b-border">
            <p>{error}</p>
          </Notice>
        {/if}

        {#if alsoCovers > 0 && !isFullThread && diffMode === 'turn'}
          <Notice tone="warning" class="shrink-0 border-b border-b-border">
            <p>
              {alsoCovers === 1 ? 'The next message has no snapshot' : `The next ${alsoCovers} messages have no snapshot`}, as git failed then, so this shows what {alsoCovers === 1 ? 'its turn' : 'their turns'} changed too.
            </p>
          </Notice>
        {/if}

        {#if files?.broughtIn}
          {@const one = files.broughtIn === 1}
          <Notice class="shrink-0 border-b border-b-border">
            <p>
              {one ? '1 file' : `${files.broughtIn} files`} left out: a merge, pull or rebase made all the changes in {one ? 'it' : 'them'}. {isFullThread ? 'Since here, on a turn, shows' : 'Since here shows'} {one ? 'it' : 'them'}.
            </p>
          </Notice>
        {/if}

        <!-- Diff content: the shared review panel (file sidebar + diff) -->
        <ReviewDiffPanel
          {sessionId}
          {sourceKey}
          entries={files?.entries ?? []}
          {active}
          loading={isDiffLoading}
          changesLabel={isFullThread ? 'Changed this thread' : diffMode === 'turn' ? (alsoCovers > 0 ? `Changed in ${alsoCovers + 1} turns` : 'Changed this turn') : 'Changed since checkpoint'}
          {loadDiff}
          {loadFileLines}
          onRefresh={() => checkpointStore.reload(sessionId)}
          commentContext={comparisonLabel}
          {emptyTitle}
          emptyError={files?.error}
          emptyScene="checkpoints"
          panel="checkpointFiles"
        />
      {/if}
    </div>
  </div>
  </div>
{/if}
