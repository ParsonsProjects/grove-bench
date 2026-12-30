<script lang="ts">
  import { untrack } from 'svelte';
  import type { DiffScope, GitStatusEntry } from '../../shared/types.js';
  import type { ReadStatus } from '../stores/gitStatus.svelte.js';
  import ReviewDiffPanel from './ReviewDiffPanel.svelte';
  import ChangesTabs from './ChangesTabs.svelte';
  import UnpushedNote from './UnpushedNote.svelte';
  import { messageStore } from '../stores/messages.svelte.js';
  import { store as sessionStore } from '../stores/sessions.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { checkoutId } from '../../shared/checkout-id.js';
  import { linkedReviewKey } from '../stores/review.svelte.js';
  import { resolveBaseBranch } from '../lib/base-branch.js';
  import { filesIn, openingScope, otherTabHint, scopeWith } from '../lib/changes-tabs.js';
  import { errorMessage } from '../../shared/error-message.js';
  import type { ChangesRequest } from '../stores/changesFocus.svelte.js';

  /**
   * The Changes tab's view of one of the thread's linked projects
   * (docs/linked-projects-plan.md): its worktree's changes, what its commits
   * changed since its base or what isn't committed yet, read only. Staging,
   * reverting, committing and PR reviews stay with the thread's own
   * project. Line comments still go to the thread's agent, and say which
   * project and worktree they are about. Read when shown, when the scope
   * changes, every few seconds while the agent works, at the end of each
   * turn and when the window comes back into focus.
   */
  let {
    sessionId,
    repoPath,
    active,
    focus = null,
    onFocusFound,
    focusFirst = 'working',
    onFocusMissing,
  }: {
    sessionId: string;
    repoPath: string;
    active: boolean;
    /** A file in this project to select ("open in Changes"): looked for
     *  once in a list read after it was asked, in the tab that has it
     *  (`focusFirst` when both do); then found or missing. */
    focus?: ChangesRequest | null;
    onFocusFound?: () => void;
    focusFirst?: DiffScope;
    onFocusMissing?: () => void;
  } = $props();

  /** How often the files are read again while the agent works. */
  const WHILE_WORKING_MS = 5_000;

  /** Until the user picks one, the tab with something in it when this opened
   *  (openingScope). */
  let scope = $state<DiffScope>('working');
  let picked = false;
  let opening = false;
  /** What was last read, and compared with: the linked branch's PR's base,
   *  else the Default base branch setting, else the project's default branch
   *  (resolveBaseBranch). */
  let status = $state<ReadStatus | null>(null);
  let entries = $derived(status?.scope === scope ? status.entries : null);
  let loading = $state(false);
  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  let name = $derived(sessionStore.repoDisplayName(repoPath));
  let isBranchScope = $derived(scope === 'branch');
  let prBase = $derived(prStore.reviewablePr(checkoutId(sessionId, repoPath))?.baseRefName);

  let projectBase: string | undefined;
  /** Bumped per read, so an older answer can't replace a newer one. */
  let generation = 0;
  async function refresh() {
    const mine = ++generation;
    loading = true;
    try {
      const base = prBase ? { base: prBase, asPr: true } : { base: (projectBase ??= await resolveBaseBranch(repoPath)) };
      if (mine !== generation) return;
      const read = () => window.groveBench.getGitStatus(sessionId, { scope, ...base, linkedRepo: repoPath });
      let result = await read();
      if (mine !== generation) return;
      if (opening && result.error === undefined) {
        opening = false;
        const next = status && filesIn(result, scope) ? scope : openingScope(result, !!prBase);
        if (next !== scope) {
          scope = next;
          result = await read();
          if (mine !== generation) return;
        }
      }
      status = { ...result, ...base, scope };
    } catch (e) {
      // Skipped or failed: what was shown stays, if anything was.
      if (mine === generation && !entries) status = { entries: [], error: errorMessage(e, "Couldn't read the changes"), scope };
    } finally {
      if (mine === generation) loading = false;
    }
  }

  // The branch's PR is known only once its status is read, often after the
  // first read here: its base is what to compare with.
  $effect(() => {
    if (!prBase) return;
    untrack(() => { if (active && status && !(status.asPr && status.base === prBase)) void refresh(); });
  });

  // Read when shown.
  $effect(() => {
    if (!active) return;
    untrack(() => {
      opening = !picked;
      if (opening && status && status.error === undefined) scope = openingScope(status, !!prBase);
      void refresh();
    });
  });

  // A turn may have changed, committed or pushed files there.
  let prevRunning = false;
  $effect(() => {
    const running = isRunning;
    if (prevRunning && !running && active) untrack(() => void refresh());
    prevRunning = running;
  });

  $effect(() => {
    if (!active || !isRunning) return;
    const timer = setInterval(() => void refresh(), WHILE_WORKING_MS);
    return () => clearInterval(timer);
  });

  $effect(() => {
    if (!active) return;
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  });

  /** The user picked a tab, or a file asked for is in it. */
  function show(next: DiffScope, byUser = false) {
    if (byUser) picked = true;
    opening = false;
    scope = next;
    return refresh();
  }

  /** The request the list has been read for since it was asked, so a list
   *  from before the edit never decides. */
  let readFor = $state<number | null>(null);
  let focusId = $derived(focus?.id ?? null);
  $effect(() => {
    const id = focusId;
    if (id === null || untrack(() => readFor) === id) return;
    untrack(() => void readForRequest(id));
  });
  async function readForRequest(id: number) {
    await refresh();
    if (focus?.id !== id) return;
    const has = status && scopeWith(status, focus.path, focusFirst);
    if (has && has !== scope) await show(has);
    if (focus?.id === id) readFor = id;
  }
  let focusFile = $derived(focus && readFor === focus.id ? focus.path : null);

  let sourceKey = $derived(`linked:${repoPath}:${isBranchScope ? `branch:${status?.asPr ? 'pr:' : ''}${status?.base ?? ''}` : 'working'}`);
  /** Said with each line comment the agent gets: the files are another
   *  project's, in the worktree the thread has of it (the prompt says
   *  where). Not the path, which arrives with the status after the first
   *  read: a comment written before it would then stop showing. */
  let where = $derived(`in ${name}, in this thread's worktree of it`);
  let commentContext = $derived(isBranchScope ? `${where}, branch vs ${status?.base ?? 'base'}` : `${where}, uncommitted`);
  let emptyTitle = $derived(
    !status || !entries
      ? 'Loading changes…'
      : status.error !== undefined
        ? "Couldn't read the changes"
        : isBranchScope
          ? (status.scopeError ?? `Nothing committed in ${name} vs ${status.baseRef ?? 'base'}`)
          : `No uncommitted changes in ${name}`,
  );
  let emptyHint = $derived.by(() => {
    if (!status || !entries || status.error !== undefined) return undefined;
    if (isRunning && !isBranchScope) return `Edits in ${name} show up here as the agent makes them`;
    return otherTabHint(status, scope);
  });
  let unpushed = $derived(isBranchScope ? prStore.unpushedCount(checkoutId(sessionId, repoPath)) : 0);

  function loadDiff(entry: GitStatusEntry) {
    return window.groveBench.getFileDiff(sessionId, entry.filePath, entry.staged, {
      ...committedVs(),
      ...(entry.status === 'renamed' ? { renamedFrom: entry.origPath } : {}),
      linkedRepo: repoPath,
    });
  }
  function loadFileLines(entry: GitStatusEntry) {
    return window.groveBench.getFileLines(sessionId, entry.filePath, entry.staged, { ...committedVs(), linkedRepo: repoPath });
  }
  /** Committed's diffs: the commits since this base, never the working files. */
  function committedVs() {
    return isBranchScope && status?.base ? { base: status.base, asPr: status.asPr } : {};
  }
</script>

{#snippet sidebarTop()}
  <ChangesTabs {scope} status={status ?? { entries: [] }} where=" in {name}" onpick={(next: DiffScope) => void show(next, true)} />
{/snippet}

{#snippet sidebarSummaryNote()}
  {#if isBranchScope && status?.baseRef}
    <span class="truncate min-w-0" title="Compared against the merge base with {status.baseRef}">vs {status.baseRef}</span>
  {/if}
{/snippet}

{#snippet sidebarFooter()}
  {#if unpushed > 0}<UnpushedNote count={unpushed} />{/if}
  <!-- Clear of the grove on the message box's top border (16px), which this
       stands on when it covers the thread. -->
  <p class="border-t border-border px-2 pt-2 pb-5 shrink-0 text-micro text-muted-foreground" data-testid="linked-changes-note">
    Read only. Commit, push and open pull requests in {name} yourself, or ask the agent.
  </p>
{/snippet}

<ReviewDiffPanel
  {sessionId}
  {sourceKey}
  entries={entries ?? []}
  {active}
  {loading}
  changesLabel={isBranchScope ? 'Committed' : 'Changes'}
  {loadDiff}
  {loadFileLines}
  onRefresh={() => void refresh()}
  {commentContext}
  {emptyTitle}
  {emptyHint}
  emptyError={entries ? status?.error : undefined}
  emptyScene="changes"
  panel="changesFiles"
  reviewKey={linkedReviewKey(sessionId, repoPath)}
  linkedRepo={repoPath}
  {sidebarTop}
  {sidebarSummaryNote}
  {sidebarFooter}
  {focusFile}
  {onFocusFound}
  {onFocusMissing}
/>
