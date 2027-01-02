<script module lang="ts">
  /** Each thread's commit box on screen: told which message was committed, as
   *  the commit may have been started from one that has gone since. */
  const commitBoxes = new Map<string, (used: string) => void>();
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import GitOperationNotice from './GitOperationNotice.svelte';
  import { messageStore } from '../stores/messages.svelte.js';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { otherTabHint, scopeWith } from '../lib/changes-tabs.js';
  import { store as sessionStore } from '../stores/sessions.svelte.js';
  import { reviewStore } from '../stores/review.svelte.js';
  import type { ReviewComment } from '../lib/diff-types.js';
  import { backgroundAgentStore } from '../stores/background-agent.svelte.js';
  import { changesFocusStore } from '../stores/changesFocus.svelte.js';
  import { gitRequestStore } from '../stores/gitRequests.svelte.js';
  import type { DiffScope, GitStatusEntry, PrInfo, PrReviewEvent, PrReviewSubmitResult } from '../../shared/types.js';
  import ReviewDiffPanel from './ReviewDiffPanel.svelte';
  import LinkedChangesPanel from './LinkedChangesPanel.svelte';
  import { lazyComponent } from '../lib/lazy-component.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import ProjectSwitch from './ProjectSwitch.svelte';
  import ChangesTabs from './ChangesTabs.svelte';
  import CommitPicker from './CommitPicker.svelte';
  import UnpushedNote from './UnpushedNote.svelte';
  import { linkedStore } from '../stores/linked.svelte.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { stripIpcErrorPrefix } from '$lib/mcp-errors.js';
  import { errorMessage } from '../../shared/error-message.js';
  import { isOwnRepository } from '../../shared/own-repository.js';
  import { nameList } from '../lib/name-list.js';
  import { keepFocus, moveFocus } from '../lib/return-focus.js';
  import { COMMIT_MESSAGE, forgetTyped, loadTyped, saveTyped } from '../lib/typed-text.js';

  /**
   * The Changes tab: git status (what the branch's commits changed since its
   * base, or the uncommitted working tree) fed into the shared review panel, plus the git client actions that only make sense here:
   * stage/unstage, revert, commit, branch operations, and reviewing the
   * thread's PR on GitHub.
   */
  let { sessionId }: { sessionId: string } = $props();

  // ── Which project's changes: the thread's own, or a linked project's
  // (read only, LinkedChangesPanel; docs/linked-projects-plan.md) ──
  let threadEntry = $derived(sessionStore.sessions.find((s) => s.id === sessionId));
  let linkedRepos = $derived(threadEntry?.linkedRepos ?? []);
  /** The linked project shown, or null for the thread's own. Shared with the
   *  PR tab. */
  let shownLinked = $derived(linkedStore.shown(sessionId));
  let tabActive = $derived(sessionStore.activeSessionId === sessionId && messageStore.getActiveTab(sessionId) === 'changes');
  $effect(() => {
    if (messageStore.getActiveTab(sessionId) === 'changes') untrack(() => gitStatusStore.opened(sessionId));
  });
  // Open in Changes (from an edit in the thread): the file it named, a way
  // back while the tab stays open, and a note when the file isn't there.
  let request = $derived(changesFocusStore.requested[sessionId] ?? null);
  /** Where to offer the way back to. Beside the thread there is no need to
   *  go back to it. */
  let backTo = $derived.by(() => {
    const from = changesFocusStore.from[sessionId];
    return from === 'activity' && messageStore.isThreadShown(sessionId) ? undefined : from;
  });
  let notFound = $derived(changesFocusStore.notFound[sessionId] ?? null);
  $effect(() => {
    if (!tabActive) untrack(() => changesFocusStore.forget(sessionId));
  });
  // Show the project the file is in. A linked project no longer linked
  // can't show it.
  $effect(() => {
    const r = request;
    if (!r) return;
    untrack(() => {
      if (r.repo !== null && !linkedRepos.includes(r.repo)) changesFocusStore.missing(sessionId);
      else linkedStore.show(sessionId, r.repo);
    });
  });
  /** The request whose file the thread's own list has been read for since
   *  it was made, so an older list (from before the edit) never decides. */
  let readFor = $state<number | null>(null);
  $effect(() => {
    const r = request;
    if (r?.repo !== null || untrack(() => readFor) === r.id) return;
    // Untracked: a change of tab mustn't start another read.
    untrack(() => void readForRequest(r.id, r.path));
  });
  /** Read the list for a file asked for, and show the tab that has it. */
  async function readForRequest(id: number, path: string) {
    const asked = () => changesFocusStore.requested[sessionId]?.id === id;
    const status = await gitStatusStore.reload(sessionId);
    const scope = status && scopeWith(status, path, focusFirst);
    // All of the branch's commits: the one shown may not have the file.
    if (asked() && scope && (scope !== scopeState.scope || scopeState.commit)) await gitStatusStore.showScope(sessionId, scope);
    if (asked()) readFor = id;
  }
  /** Of a file in both tabs, an edit's newest changes are in Uncommitted; a
   *  comment on the pull request is about its commits. */
  let focusFirst = $derived<DiffScope>(changesFocusStore.from[sessionId] === 'pr' ? 'branch' : 'working');
  let ownFocus = $derived(request?.repo === null && readFor === request.id ? request.path : null);

  /** Rebase / squash / cherry-pick dialog (branch operations between agent branches). */
  let gitOpsOpen = $state(false);
  // Asked for from the command palette, which opens this tab for it.
  $effect(() => { if (gitRequestStore.take(sessionId, 'git-ops')) gitOpsOpen = true; });
  const loadGitOpsDialog = lazyComponent(() => import('./GitOpsDialog.svelte'));

  let gitStatus = $derived(gitStatusStore.getStatus(sessionId));
  /** The files of the tab shown, or null until they have been read. */
  let entries = $derived(gitStatusStore.getEntries(sessionId));
  let isLoading = $derived(gitStatusStore.isLoading(sessionId));
  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  let stagedEntries = $derived((entries ?? []).filter(e => e.staged));
  // Scope: Uncommitted (git-client view) or Committed, the branch's commits
  // since it left the base (pull-request view).
  let scopeState = $derived(gitStatusStore.getScope(sessionId));
  let isBranchScope = $derived(scopeState.scope === 'branch');
  /** The one commit Committed shows, if picked. */
  let commit = $derived(isBranchScope ? scopeState.commit : undefined);
  /** A merge, rebase, cherry-pick or revert stopped part way (GitOperationNotice). */
  let operation = $derived(gitStatus.operation);
  let conflictCount = $derived(gitStatus.conflicts ?? 0);
  /** A rebase, cherry-pick or revert finishes with Continue, keeping each
   *  commit's own message, not with a commit: no commit box meanwhile. */
  let continuesOp = $derived(!!operation && operation.kind !== 'merge');
  /** A merge finishes with a commit, which waits for its conflicts. */
  let mergeConflicts = $derived(operation?.kind === 'merge' && conflictCount > 0);
  /** Its conflicts resolved, a merge commits even with nothing staged: each
   *  file may have been resolved to the branch's own version. Only in
   *  Uncommitted, whose list is what the commit takes. */
  let mergeReady = $derived(operation?.kind === 'merge' && !!entries && !isBranchScope && conflictCount === 0);
  /** What a merge commit leaves out: a resolution unstaged again, say. */
  let mergeLeavesOut = $derived(operation?.kind === 'merge' ? (entries ?? []).filter((e) => !e.staged && e.status !== 'conflicted').length : 0);
  let canCommit = $derived((stagedEntries.length > 0 || mergeReady) && !continuesOp);
  // git's own message for a merge commit, filled in once per merge, and
  // taken out again, if still as filled in, when the merge ends some other
  // way (aborted, or committed by the agent).
  let filledForMerge = '';
  let filledMessage = '';
  $effect(() => {
    // A status that failed says nothing about the merge.
    if (gitStatus.error) return;
    const op = operation;
    const key = op?.kind === 'merge' && op.message ? `${op.incoming} into ${op.branch}` : '';
    if (filledForMerge === key) return;
    filledForMerge = key;
    untrack(() => {
      if (filledMessage && commitMessage === filledMessage) commitMessage = '';
      filledMessage = '';
      if (op?.kind === 'merge' && op.message && !commitMessage.trim()) commitMessage = filledMessage = op.message;
    });
  });

  let sourceKey = $derived(commit ? `commit:${commit}` : isBranchScope ? `branch:${gitStatus.asPr ? 'pr:' : ''}${gitStatus.base ?? ''}` : 'working');

  /** Where line comments were written, so each shows only on its comparison.
   *  Named by the chosen base, not the resolved ref, which can move between
   *  `main` and `origin/main` and would hide comments already written. */
  let commentContext = $derived(commit ? `commit ${commit.slice(0, 10)}` : isBranchScope ? `branch vs ${gitStatus.base ?? 'base'}` : undefined);

  // ── PR review (Committed only, for the PR of the branch it shows) ──
  // Not from one commit, whose lines aren't where the pull request has them.
  let reviewablePr = $derived(isBranchScope && !commit ? prStore.reviewablePr(sessionId) : null);
  let reviewState = $derived(reviewStore.bySession[sessionId]);
  let branchComments = $derived.by(() => {
    reviewState;
    if (!isBranchScope) return [];
    return reviewStore.getComments(sessionId).filter((c) => (c.context ?? '') === (commentContext ?? ''));
  });
  /** The PR the dialog is open for, and the comments that go with it. Kept
   *  from when it opened: a PR merged or closed meanwhile would take the
   *  dialog, and what you wrote in it, away. */
  let reviewing = $state.raw<{ pr: PrInfo; comments: ReviewComment[] } | null>(null);
  function openReview() {
    if (reviewablePr) reviewing = { pr: reviewablePr, comments: branchComments };
  }
  let reviewButton = $state<HTMLElement | null>(null);
  const loadPrReviewDialog = lazyComponent(() => import('./PrReviewDialog.svelte'));
  let posted = $state<{ prNumber: number; event: PrReviewEvent; result: PrReviewSubmitResult } | null>(null);

  const POSTED_TEXT: Record<PrReviewEvent, string> = {
    APPROVE: 'Approved',
    REQUEST_CHANGES: 'Requested changes on',
    COMMENT: 'Commented on',
  };

  function onReviewPosted(prNumber: number, p: { event: PrReviewEvent; result: PrReviewSubmitResult; commentIds: string[] }) {
    reviewStore.removeComments(sessionId, p.commentIds);
    posted = { prNumber, event: p.event, result: p.result };
  }

  let emptyTitle = $derived(
    !entries
      ? 'Loading changes…'
      : gitStatus.error !== undefined
        ? "Couldn't read the changes"
        : commit
          ? 'This commit changed no files'
          : isBranchScope
          ? (gitStatus.scopeError ?? `Nothing committed on this branch vs ${gitStatus.baseRef ?? 'base'}`)
          : 'Working tree clean',
  );
  let emptyHint = $derived.by(() => {
    if (!entries || gitStatus.error !== undefined) return undefined;
    if (isRunning && !isBranchScope) return 'Edits show up here as the agent makes them';
    return otherTabHint(gitStatus, scopeState.scope);
  });
  let unpushed = $derived(isBranchScope ? prStore.unpushedCount(sessionId) : 0);

  // Pass `staged` so the index-vs-HEAD and working-tree-vs-index diffs differ
  // for a path that appears in both the Staged and Changes sections. In
  // Committed every file is diffed from the merge base to HEAD instead.
  function loadDiff(entry: GitStatusEntry) {
    return window.groveBench.getFileDiff(sessionId, entry.filePath, entry.staged, {
      ...committedVs(),
      ...(entry.status === 'renamed' ? { renamedFrom: entry.origPath } : {}),
    });
  }
  function loadFileLines(entry: GitStatusEntry) {
    return window.groveBench.getFileLines(sessionId, entry.filePath, entry.staged, committedVs());
  }
  /** Committed's diffs: the commits since this base, or the one picked, never
   *  the working files. */
  function committedVs() {
    return isBranchScope && gitStatus.base ? { base: gitStatus.base, asPr: gitStatus.asPr, ...(commit ? { commit } : {}) } : {};
  }

  // ── Staging ──
  /** Why staging or unstaging the selected file failed, by the entry's key:
   *  main refuses to mark a conflict resolved while it still has conflict
   *  markers, say. */
  let stageError = $state<{ key: string; message: string } | null>(null);
  function clearStagingErrors() {
    stageError = null;
    stageAllLeft = [];
    stageAllFailed = null;
  }
  function stageEntry(entry: GitStatusEntry) {
    const key = `${entry.filePath}:${entry.staged}`;
    clearStagingErrors();
    gitStatusStore.stageFile(sessionId, entry.filePath).catch(e => {
      console.error('Failed to stage:', e);
      stageError = { key, message: errorMessage(e) };
    });
  }
  function unstageEntry(entry: GitStatusEntry) {
    const key = `${entry.filePath}:${entry.staged}`;
    clearStagingErrors();
    gitStatusStore.unstageFile(sessionId, entry.filePath).catch(e => {
      console.error('Failed to unstage:', e);
      stageError = { key, message: errorMessage(e) };
    });
  }
  /** What Stage all left out, which isn't staged one by one either. */
  let stageAllLeft = $state.raw<string[]>([]);
  let stageAllNote = $derived(stageAllLeft.length === 0 ? '' : `Left out ${nameList(stageAllLeft.map((p) => p.replace(/\/$/, '')))}: ${stageAllLeft.length === 1 ? 'a git repository of its own' : 'git repositories of their own'}.`);
  /** The files Stage all or Unstage all left as they were, and why. */
  let stageAllFailed = $state.raw<{ verb: 'stage' | 'unstage'; files: { path: string; why: string }[] } | null>(null);
  let stageAllError = $derived(stageAllFailed ? `Couldn't ${stageAllFailed.verb} ${nameList(stageAllFailed.files.map((f) => f.path))}: ${stageAllFailed.files[0].why}` : '');
  // Both are said of files in the list: one staged, committed or deleted
  // since is dropped for good, so it can't be named again with its next edit.
  $effect(() => {
    if (!entries || isBranchScope || gitStatus.error !== undefined) return;
    const list = entries;
    const left = stageAllLeft.filter((p) => list.some((e) => e.filePath === p && isOwnRepository(e)));
    if (left.length < stageAllLeft.length) stageAllLeft = left;
    if (!stageAllFailed) return;
    const { verb, files } = stageAllFailed;
    const still = files.filter((f) => list.some((e) => e.filePath === f.path && e.staged === (verb === 'unstage')));
    if (still.length < files.length) stageAllFailed = still.length > 0 ? { verb, files: still } : null;
  });
  async function stageEach(paths: string[], verb: 'stage' | 'unstage', act: (path: string) => Promise<void>) {
    const failed: { path: string; why: string }[] = [];
    for (const [i, path] of paths.entries()) {
      try {
        await act(path);
      } catch (e) {
        console.error(`Failed to ${verb}:`, e);
        const why = errorMessage(e);
        failed.push({ path, why });
        // Main waited for another git to be done: not once more for each file.
        if (why.includes('index.lock')) {
          failed.push(...paths.slice(i + 1).map((p) => ({ path: p, why })));
          break;
        }
      }
    }
    if (failed.length > 0) stageAllFailed = { verb, files: failed };
  }
  async function stageAll(entries: GitStatusEntry[]) {
    clearStagingErrors();
    stageAllLeft = entries.filter(isOwnRepository).map(e => e.filePath);
    const paths = [...new Set(entries.filter(e => !isOwnRepository(e)).map(e => e.filePath))];
    await stageEach(paths, 'stage', (path) => gitStatusStore.stageFile(sessionId, path));
  }
  async function unstageAll(entries: GitStatusEntry[]) {
    clearStagingErrors();
    // Last first: a file comes before those in a folder now in its place,
    // and git can't take it back while they are staged.
    const paths = [...new Set(entries.map(e => e.filePath))].reverse();
    await stageEach(paths, 'unstage', (path) => gitStatusStore.unstageFile(sessionId, path));
  }

  // ── Commit ──
  let commitMessage = $state(untrack(() => {
    const saved = loadTyped(sessionId, COMMIT_MESSAGE);
    return typeof saved === 'string' ? saved : '';
  }));
  $effect(() => {
    // git's own for a merge is filled in again.
    saveTyped(sessionId, COMMIT_MESSAGE, commitMessage === filledMessage ? '' : commitMessage, 'commit message');
  });
  // Unless the next one was written meanwhile.
  const dropUsed = (used: string) => { if (commitMessage === used) commitMessage = ''; };
  $effect(() => {
    const id = sessionId;
    commitBoxes.set(id, dropUsed);
    return () => { if (commitBoxes.get(id) === dropUsed) commitBoxes.delete(id); };
  });
  let committing = $state(false);
  let pushing = $state(false);
  /** The project is only on this computer, so there is nowhere to push. */
  let noRemote = $derived(prStore.getSync(sessionId).unpublished === 'no-remote');
  let generatingMsg = $state(false);
  let commitError = $state('');
  /** Said after a commit that was made: what is still staged, and why. */
  let commitNote = $state('');
  let commitBoxEl = $state<HTMLElement | null>(null);

  async function generateMessage() {
    if (generatingMsg || committing || stagedEntries.length === 0) return;
    generatingMsg = true;
    commitError = '';
    try {
      // A thread whose agent is gone asks which agent to use first.
      const substitute = await backgroundAgentStore.substituteFor(sessionId, 'write a commit message', 'commitMessages');
      if (substitute === null) return;
      commitMessage = await window.groveBench.generateCommitMessage(sessionId, substitute);
    } catch (e) {
      commitError = errorMessage(e, 'Failed to generate commit message');
    } finally {
      generatingMsg = false;
    }
  }

  async function doCommit(andPush = false) {
    if (!commitMessage.trim() || !canCommit || mergeConflicts || committing) return;
    committing = true;
    commitError = '';
    commitNote = '';
    let committed = false;
    const id = sessionId;
    const message = commitMessage;
    try {
      commitNote = await gitStatusStore.commit(id, message) ?? '';
      committed = true;
      // The panel may have gone meanwhile, and with it what saves the box.
      if (loadTyped(id, COMMIT_MESSAGE) === message) forgetTyped(id, COMMIT_MESSAGE);
      commitBoxes.get(id)?.(message);
      void prStore.readPosition(sessionId);
      // Commit can't be pressed with no message, and would drop the keyboard.
      if (commitBoxEl?.contains(document.activeElement)) void moveFocus(() => commitBoxEl?.querySelector('textarea'));
      if (andPush) {
        pushing = true;
        await prStore.runOnce(sessionId, 'push', () => prStore.push(sessionId));
      }
    } catch (e) {
      // A failed push after a good commit is kept by prStore and shown in
      // the status bar as "push failed": the commit box disappears once
      // nothing is staged, so an error here would never be seen.
      if (!committed) commitError = errorMessage(e, 'Commit failed');
    } finally {
      committing = false;
      pushing = false;
    }
  }

  // The commit box shows and hides with something to commit. Drop an error
  // from before then, so it can't come back, out of date, with the next
  // staged file. (A commit refused because nothing is staged any more sets
  // its own after this, and it shows in place of the box.)
  $effect(() => {
    void canCommit;
    commitError = '';
    commitNote = '';
  });

  // ── Revert / discard (destructive, confirmed first) ──
  let confirmEntry = $state<GitStatusEntry | null>(null);
  /** What reverting it would throw away as it was when asked, by content
   *  hash: a staged row takes the file's unstaged edits too. */
  let confirmShown: (string | undefined)[] = [];
  let revertingFiles = $state<Set<string>>(new Set());
  /** Why the last revert failed, by the entry's key: git refuses, or main
   *  does (a rename or a deleted file whose path is taken, or a file that
   *  changed since). */
  let revertError = $state<{ key: string; message: string } | null>(null);

  function askRevert(entry: GitStatusEntry) {
    confirmShown = (entries ?? []).filter((e) => e.filePath === entry.filePath && (entry.staged || !e.staged)).map((e) => e.contentHash);
    confirmEntry = entry;
  }

  function confirmRevert() {
    const entry = confirmEntry;
    confirmEntry = null;
    if (entry) void revertFile(entry, confirmShown);
  }

  async function revertFile(entry: GitStatusEntry, shown: (string | undefined)[]) {
    const key = `${entry.filePath}:${entry.staged}`;
    revertingFiles = new Set([...revertingFiles, key]);
    revertError = null;
    try {
      // A rename's old path comes back; a copy's source was never removed.
      await gitStatusStore.revertFile(sessionId, entry.filePath, entry.staged, entry.status === 'renamed' ? entry.origPath : undefined, entry.status === 'deleted', shown);
    } catch (e) {
      revertError = { key, message: stripIpcErrorPrefix(e instanceof Error ? e.message : String(e)) };
    } finally {
      const next = new Set(revertingFiles);
      next.delete(key);
      revertingFiles = next;
    }
  }
</script>

{#snippet sidebarTop()}
  <div class="flex-1 min-w-0 space-y-1.5">
    <div class="flex"><ChangesTabs scope={scopeState.scope} status={gitStatus} onpick={(scope: DiffScope) => void gitStatusStore.setScope(sessionId, scope)} /></div>
    <CommitPicker id={sessionId} />
  </div>
{/snippet}

{#snippet sidebarSummaryNote()}
  {#if isBranchScope && !commit && gitStatus.baseRef}
    <span class="truncate min-w-0" title="Compared against the merge base with {gitStatus.baseRef}">vs {gitStatus.baseRef}</span>
  {/if}
{/snippet}

{#snippet sidebarSummaryExtra()}
  <Button
    size="2xs"
    variant="subtle"
    onclick={() => gitOpsOpen = true}
    class="shrink-0"
    title="Rebase, squash, or cherry-pick between this branch and other threads' branches"
  >
    Branch…
  </Button>
{/snippet}

{#snippet commitBox()}
  {#if canCommit}
    <div bind:this={commitBoxEl} class="border-t border-border p-2 shrink-0 space-y-1.5">
      <div class="relative">
        <textarea
          bind:value={commitMessage}
          aria-label="Commit message"
          placeholder={generatingMsg ? 'Generating…' : 'Commit message…'}
          rows="2"
          onkeydown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void doCommit(); } }}
          class="w-full text-xs bg-background/50 border border-border/50 px-2 py-1 pr-6 text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary resize-none"
        ></textarea>
        <Button
          size="icon-2xs"
          variant="quiet"
          onclick={generateMessage}
          busy={generatingMsg || committing}
          disabled={stagedEntries.length === 0}
          class="absolute right-0.5 top-0.5 disabled:cursor-not-allowed"
          title="Generate a commit message from the staged changes"
          aria-label="Generate a commit message from the staged changes"
        >
          {#if generatingMsg}
            <Pulse motion="spin" tone="muted" size="sm" />
          {:else}
            <svg class="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3l1.9 5.7a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-2a2 2 0 0 0 1.3-1.2L12 3z"/>
            </svg>
          {/if}
        </Button>
      </div>
      {#if mergeLeavesOut > 0}
        <div class="text-micro text-amber-300">{mergeLeavesOut} file{mergeLeavesOut === 1 ? '' : 's'} not staged: the merge commit leaves {mergeLeavesOut === 1 ? 'it' : 'them'} out.</div>
      {/if}
      {#if commitError}
        <div class="text-micro text-destructive">{commitError}</div>
      {/if}
      {#if commitNote}
        <div class="text-micro text-amber-300" role="status">{commitNote}</div>
      {/if}
      <div class="flex gap-1.5">
        <Button
          size="xs"
          onclick={() => doCommit()}
          busy={committing}
          disabled={!committing && (!commitMessage.trim() || mergeConflicts)}
          class="flex-1 disabled:cursor-not-allowed"
          title={mergeConflicts ? 'Mark each conflict resolved first' : undefined}
        >
          {committing && !pushing ? 'Committing…' : stagedEntries.length === 0 ? 'Commit merge' : `Commit ${stagedEntries.length} file${stagedEntries.length !== 1 ? 's' : ''}`}
        </Button>
        <Button
          size="xs"
          variant="subtle"
          onclick={() => doCommit(true)}
          busy={committing}
          disabled={!committing && (!commitMessage.trim() || mergeConflicts || noRemote || prStore.isUnderWay(sessionId, 'push'))}
          class="disabled:cursor-not-allowed"
          title={noRemote ? "This project isn't on GitHub. Publish it from the Branch tab to push" : prStore.isUnderWay(sessionId, 'push') ? 'The branch is being pushed. The Branch tab can stop it' : 'Commit staged files, then push the branch to origin'}
        >
          {pushing ? 'Pushing…' : '& Push'}
        </Button>
      </div>
    </div>
  {:else if commitError}
    <Notice tone="danger" class="shrink-0"><p>{commitError}</p></Notice>
  {/if}
{/snippet}

{#snippet prReviewBox()}
  {#if reviewablePr}
    {@const reviewPr = reviewablePr}
    <div class="border-t border-border p-2 shrink-0 space-y-1.5">
      {#if posted && posted.prNumber === reviewPr.number}
        {@const done = posted}
        <Notice tone="success" class="px-2 py-1.5">
          {#snippet actions()}
            <Button size="icon-2xs" variant="quiet" onclick={() => { posted = null; void keepFocus(() => reviewButton); }} aria-label="Dismiss" title="Dismiss">
              <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" /></svg>
            </Button>
          {/snippet}
          <p>
            {POSTED_TEXT[done.event]} PR #{reviewPr.number}.
            {#if done.result.url}
              <Button size="inline" variant="external" onclick={() => window.groveBench.openExternal(done.result.url!)}>View</Button>
            {/if}
          </p>
          {#if done.result.inline + done.result.quoted > 0}
            <p class="text-micro text-muted-foreground">
              {done.result.inline} line comment{done.result.inline === 1 ? '' : 's'} on {done.result.inline === 1 ? 'its line' : 'their lines'}{#if done.result.quoted > 0}, {done.result.quoted} quoted in the summary{/if}
            </p>
          {/if}
        </Notice>
      {/if}
      <div class="flex items-center gap-1.5 text-micro text-muted-foreground min-w-0">
        <span class="shrink-0">PR #{reviewPr.number}</span>
        {#if reviewPr.title}<span dir="auto" class="truncate" title={reviewPr.title}>{reviewPr.title}</span>{/if}
        {#if reviewPr.reviewDecision === 'APPROVED'}
          <span class="ml-auto shrink-0 text-green-400">approved</span>
        {:else if reviewPr.reviewDecision === 'CHANGES_REQUESTED'}
          <span class="ml-auto shrink-0 text-amber-500" title="Changes requested">changes</span>
        {/if}
      </div>
      <Button
        bind:ref={reviewButton}
        size="xs"
        onclick={openReview}
        class="w-full"
        title="Comment on, approve, or request changes on this PR on GitHub"
      >
        Review changes…
        {#if branchComments.length > 0}
          <span class="opacity-80">({branchComments.length} comment{branchComments.length === 1 ? '' : 's'})</span>
        {/if}
      </Button>
    </div>
  {/if}
{/snippet}

{#snippet sidebarFooter()}
  {#if unpushed > 0}<UnpushedNote count={unpushed} />{/if}
  {#if stageAllNote && !isBranchScope}<Notice tone="warning" class="shrink-0"><p class="break-words">{stageAllNote}</p></Notice>{/if}
  {#if stageAllError && !isBranchScope}<Notice tone="danger" class="shrink-0"><p class="break-words">{stageAllError}</p></Notice>{/if}
  {@render commitBox()}
  {@render prReviewBox()}
{/snippet}

{#snippet reviewBarActions()}
  {#if reviewablePr && branchComments.length > 0}
    <Button size="2xs" variant="subtle" onclick={openReview} title="Post these comments to PR #{reviewablePr.number} on GitHub, with a summary">
      Post to PR #{reviewablePr.number}…
    </Button>
  {/if}
{/snippet}

{#snippet headerActions(entry: GitStatusEntry)}
  <!-- A conflict can't be reverted (revertFile refuses it): it is resolved,
       then marked resolved, or the merge is aborted in the terminal. Nor is
       a repository inside the project deleted. -->
  {#if !isBranchScope && entry.status !== 'conflicted' && !isOwnRepository(entry)}
    {@const isUntracked = entry.status === 'untracked'}
    {@const reverting = revertingFiles.has(`${entry.filePath}:${entry.staged}`)}
    <Button
      size="xs"
      variant="outline-destructive"
      onclick={() => askRevert(entry)}
      busy={reverting}
      title={isUntracked ? 'Delete this untracked file' : 'Revert this file to its state before changes'}
    >
      {#if reverting}
        <!-- Pulse has no destructive tone: a plain square, as before. -->
        <span class="w-2 h-2 bg-destructive animate-pulse inline-block"></span>
      {:else}
        {isUntracked ? 'Discard' : 'Revert'}
      {/if}
    </Button>
    {#if revertError?.key === `${entry.filePath}:${entry.staged}`}
      <span role="alert" class="text-micro text-destructive min-w-0">{revertError.message}</span>
    {/if}
  {/if}
  {#if stageError?.key === `${entry.filePath}:${entry.staged}`}
    <span role="alert" class="text-micro text-destructive min-w-0">{stageError.message}</span>
  {/if}
{/snippet}

{#snippet pathName(p: string)}<span class="font-mono text-xs break-all">{p}</span>{/snippet}

{#snippet dialogs()}
  <!-- Confirmation for destructive revert/discard -->
  <Dialog.Root open={confirmEntry !== null} onOpenChange={(v) => { if (!v) confirmEntry = null; }}>
    <Dialog.Content class="max-w-md">
      {#if confirmEntry}
        {@const isUntracked = confirmEntry.status === 'untracked'}
        <!-- Revert on a staged entry runs `git checkout HEAD`, which also
             drops edits not staged yet, and on a new file `git rm -f`, which
             deletes it: one staged as new or as a copy, or an unstaged add or
             copy, which is a file added with `git add -N` (revertFile reads both
             the same way, and refuses a conflict). Say so, rather than "the
             changes shown here". -->
        {@const entryPath = confirmEntry.filePath}
        {@const isNewStaged = confirmEntry.staged && (confirmEntry.status === 'added' || confirmEntry.status === 'copied')}
        {@const isIntentToAdd = !confirmEntry.staged && (confirmEntry.status === 'added' || confirmEntry.status === 'copied')}
        {@const alsoUnstaged = confirmEntry.staged && !!entries?.some((e) => !e.staged && e.filePath === entryPath)}
        {@const alsoStaged = !confirmEntry.staged && !!entries?.some((e) => e.staged && e.filePath === entryPath)}
        <Dialog.Header>
          <Dialog.Title>{isUntracked || isNewStaged || isIntentToAdd ? 'Discard file?' : 'Revert file?'}</Dialog.Title>
          <Dialog.Description>
            {#if isUntracked}
              {@render pathName(confirmEntry.filePath)} will be permanently deleted from disk. This cannot be undone.
            {:else if confirmEntry.status === 'renamed' && confirmEntry.origPath}
              {@render pathName(confirmEntry.filePath)} was renamed from {@render pathName(confirmEntry.origPath)}. Reverting puts {@render pathName(confirmEntry.origPath)} back {confirmEntry.staged ? 'as last committed' : 'as staged'} and deletes {@render pathName(confirmEntry.filePath)}, with the changes shown here{alsoUnstaged ? ' and its unstaged edits' : ''}. This cannot be undone.
            {:else if isNewStaged}
              {@render pathName(confirmEntry.filePath)} is a new file, so reverting it deletes it from disk{alsoUnstaged ? ', including its unstaged edits' : ''}. This cannot be undone.
            {:else if isIntentToAdd}
              {@render pathName(confirmEntry.filePath)} was added with <span class="font-mono text-xs">git add -N</span>, so git has none of its content, and reverting it deletes it from disk. This cannot be undone.
            {:else if alsoUnstaged}
              {@render pathName(confirmEntry.filePath)} will be reset to its last committed state. That discards the staged changes shown here and its unstaged edits too.
            {:else if alsoStaged}
              {@render pathName(confirmEntry.filePath)} will be reset to its staged version, discarding the unstaged edits shown here.
            {:else}
              {@render pathName(confirmEntry.filePath)} will be reset to its last committed state, discarding the changes shown here.
            {/if}
          </Dialog.Description>
        </Dialog.Header>
        <Dialog.Footer>
          <Button variant="subtle" onclick={() => confirmEntry = null}>Cancel</Button>
          <Button variant="destructive" onclick={confirmRevert}>{isUntracked || isNewStaged || isIntentToAdd ? 'Discard' : 'Revert'}</Button>
        </Dialog.Footer>
      {/if}
    </Dialog.Content>
  </Dialog.Root>

  {#if gitOpsOpen}
    {#await loadGitOpsDialog() then GitOpsDialog}
      <GitOpsDialog {sessionId} onclose={() => gitOpsOpen = false} />
    {/await}
  {/if}

  {#if reviewing}
    {@const { pr: reviewPr, comments } = reviewing}
    {#await loadPrReviewDialog() then PrReviewDialog}
      <PrReviewDialog
        {sessionId}
        pr={reviewPr}
        {comments}
        onclose={() => reviewing = null}
        onposted={(p: Parameters<typeof onReviewPosted>[1]) => onReviewPosted(reviewPr.number, p)}
      />
    {/await}
  {/if}
{/snippet}

<!-- The project switch, and while opened from an edit in the thread, the
     way back and what became of the file. Above the list, so it shows with
     no file selected and for a linked project too. -->
{#if linkedRepos.length > 0 || backTo || notFound}
  <div class="flex items-center gap-2 px-2 py-1 border-b border-border shrink-0 min-w-0 text-xs text-muted-foreground">
    <!-- Picked by hand: a file still being looked for in another project
         shouldn't pull the tab back to it. -->
    <ProjectSwitch {sessionId} onpick={() => changesFocusStore.found(sessionId)} linkedNote="also worked in by this thread, read only here" testid="changes-project-switch" />
    {#if notFound}
      <span class="truncate min-w-0" role="status" title="It has no changes now: the edit may have been undone, or git ignores the file.">
        {notFound.split('/').pop()} isn't among these changes
      </span>
    {/if}
    {#if backTo}
      <Button size="xs" variant="quiet" class="ml-auto shrink-0" onclick={() => changesFocusStore.back(sessionId)} title={backTo === 'pr' ? 'Back to the comments, where you opened this file (Alt+6)' : 'Back to the thread, where you opened this file (Alt+1)'}>
        ‹ Back to {backTo === 'pr' ? 'the PR' : 'the thread'}
      </Button>
    {/if}
  </div>
{/if}

{#if shownLinked}
  {#key shownLinked}
    <LinkedChangesPanel
      {sessionId}
      repoPath={shownLinked}
      active={tabActive}
      focus={request?.repo === shownLinked ? request : null}
      onFocusFound={() => changesFocusStore.found(sessionId)}
      {focusFirst}
      onFocusMissing={() => changesFocusStore.missing(sessionId)}
    />
  {/key}
{:else}
{#if operation}
  <GitOperationNotice {sessionId} {operation} conflicts={conflictCount} />
{/if}
<ReviewDiffPanel
  {sessionId}
  {sourceKey}
  viewedIn={commit ? `commit:${commit}` : scopeState.scope}
  entries={entries ?? []}
  {operation}
  active={tabActive}
  loading={isLoading}
  changesLabel={isBranchScope ? 'Committed' : 'Changes'}
  {loadDiff}
  {loadFileLines}
  onRefresh={() => void gitStatusStore.reload(sessionId)}
  onStage={isBranchScope ? undefined : stageEntry}
  onUnstage={isBranchScope ? undefined : unstageEntry}
  onStageAll={isBranchScope ? undefined : stageAll}
  onUnstageAll={isBranchScope ? undefined : unstageAll}
  {commentContext}
  {emptyTitle}
  {emptyHint}
  emptyError={entries ? gitStatus.error : undefined}
  emptyScene="changes"
  panel="changesFiles"
  {sidebarTop}
  {sidebarSummaryExtra}
  {sidebarSummaryNote}
  {sidebarFooter}
  {reviewBarActions}
  {headerActions}
  {dialogs}
  focusFile={ownFocus}
  onFocusFound={() => changesFocusStore.found(sessionId)}
  onFocusMissing={() => changesFocusStore.missing(sessionId)}
/>
{/if}
