<script lang="ts">
  import { untrack } from 'svelte';
  import type { DiffScope, GitStatusEntry } from '../../shared/types.js';
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import ReviewDiffPanel from './ReviewDiffPanel.svelte';
  import ChangesTabs from './ChangesTabs.svelte';
  import CommitPicker from './CommitPicker.svelte';
  import UnpushedNote from './UnpushedNote.svelte';
  import { messageStore } from '../stores/messages.svelte.js';
  import { store as sessionStore } from '../stores/sessions.svelte.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { checkoutId } from '../../shared/checkout-id.js';
  import { linkedReviewKey } from '../stores/review.svelte.js';
  import { otherTabHint, scopeWith } from '../lib/changes-tabs.js';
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

  /** Its status and the tab picked are kept as the thread's own are, under
   *  this checkout's id. The panel isn't used for another project ({#key}). */
  const id = untrack(() => checkoutId(sessionId, repoPath));
  let scope = $derived(gitStatusStore.getScope(id).scope);
  let status = $derived(gitStatusStore.getStatus(id));
  /** The files of the tab shown, or null until they have been read. */
  let entries = $derived(gitStatusStore.getEntries(id));
  let loading = $derived(gitStatusStore.isLoading(id));
  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  let name = $derived(sessionStore.nameInThread(sessionId, repoPath));
  let isBranchScope = $derived(scope === 'branch');
  /** The one commit Committed shows, if picked. */
  let commit = $derived(isBranchScope ? gitStatusStore.getScope(id).commit : undefined);
  let prBase = $derived(prStore.reviewablePr(id)?.baseRefName);

  // The branch's PR is known only once its status is read, often after the
  // first read here: its base is what to compare with.
  $effect(() => {
    if (!prBase) return;
    untrack(() => { if (active && gitStatusStore.hasStatus(id) && !(status.asPr && status.base === prBase)) void gitStatusStore.reload(id); });
  });

  // Read when shown.
  $effect(() => {
    if (active) untrack(() => gitStatusStore.opened(id));
  });

  // A turn may have changed, committed or pushed files there.
  let prevRunning = false;
  $effect(() => {
    const running = isRunning;
    if (prevRunning && !running && active) untrack(() => void gitStatusStore.refresh(id));
    prevRunning = running;
  });

  $effect(() => {
    if (!active || !isRunning) return;
    const timer = setInterval(() => void gitStatusStore.refresh(id), WHILE_WORKING_MS);
    return () => clearInterval(timer);
  });

  $effect(() => {
    if (!active) return;
    const onFocus = () => void gitStatusStore.refresh(id);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  });

  /** The request the list has been read for since it was asked, so a list
   *  from before the edit never decides. */
  let readFor = $state<number | null>(null);
  let focusId = $derived(focus?.id ?? null);
  $effect(() => {
    const request = focusId;
    if (request === null || untrack(() => readFor) === request) return;
    untrack(() => void readForRequest(request));
  });
  async function readForRequest(request: number) {
    const read = await gitStatusStore.reload(id);
    if (focus?.id !== request) return;
    const has = read && scopeWith(read, focus.path, focusFirst);
    // All of the branch's commits: the one shown may not have the file.
    if (has && (has !== scope || commit)) await gitStatusStore.showScope(id, has);
    if (focus?.id === request) readFor = request;
  }
  let focusFile = $derived(focus && readFor === focus.id ? focus.path : null);

  let sourceKey = $derived(`linked:${repoPath}:${commit ? `commit:${commit}` : isBranchScope ? `branch:${status.asPr ? 'pr:' : ''}${status.base ?? ''}` : 'working'}`);
  /** Said with each line comment the agent gets: the files are another
   *  project's, in the worktree the thread has of it (the prompt says
   *  where), named with its own folder, as two can share a name. Not with
   *  the worktree's path, which arrives with the status after the first
   *  read, nor with `name`, which changes as projects are added: a comment
   *  written before would then stop showing. */
  let where = $derived(`in ${sessionStore.repoDisplayName(repoPath)} (the project at ${repoPath}), in this thread's worktree of it`);
  let commentContext = $derived(commit ? `${where}, commit ${commit.slice(0, 10)}` : isBranchScope ? `${where}, branch vs ${status.base ?? 'base'}` : `${where}, uncommitted`);
  let emptyTitle = $derived(
    !entries
      ? 'Loading changes…'
      : status.error !== undefined
        ? "Couldn't read the changes"
        : commit
          ? 'This commit changed no files'
          : isBranchScope
          ? (status.scopeError ?? `Nothing committed in ${name} vs ${status.baseRef ?? 'base'}`)
          : `No uncommitted changes in ${name}`,
  );
  let emptyHint = $derived.by(() => {
    if (!entries || status.error !== undefined) return undefined;
    if (isRunning && !isBranchScope) return `Edits in ${name} show up here as the agent makes them`;
    return otherTabHint(status, scope);
  });
  let unpushed = $derived(isBranchScope ? prStore.unpushedCount(id) : 0);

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
  /** Committed's diffs: the commits since this base, or the one picked, never
   *  the working files. */
  function committedVs() {
    return isBranchScope && status.base ? { base: status.base, asPr: status.asPr, ...(commit ? { commit } : {}) } : {};
  }
</script>

{#snippet sidebarTop()}
  <div class="flex-1 min-w-0 space-y-1.5">
    <div class="flex"><ChangesTabs {scope} {status} where=" in {name}" onpick={(next: DiffScope) => void gitStatusStore.setScope(id, next)} /></div>
    <CommitPicker {id} />
  </div>
{/snippet}

{#snippet sidebarSummaryNote()}
  {#if isBranchScope && !commit && status.baseRef}
    <span class="truncate min-w-0" title="Compared against the merge base with {status.baseRef}">vs {status.baseRef}</span>
  {/if}
{/snippet}

{#snippet sidebarFooter()}
  {#if unpushed > 0}<UnpushedNote count={unpushed} />{/if}
  <!-- Clear of the grove on the message box's top border (16px), which this
       stands on when it covers the thread. -->
  <p class="border-t border-border px-2 pt-2 pb-5 shrink-0 text-micro text-muted-foreground" data-testid="linked-changes-note">
    To push {name} or open its pull request, go to Branch. To stage, revert or commit there, ask the agent.
  </p>
{/snippet}

<ReviewDiffPanel
  {sessionId}
  {sourceKey}
  viewedIn={commit ? `commit:${commit}` : scope}
  entries={entries ?? []}
  {active}
  {loading}
  changesLabel={isBranchScope ? 'Committed' : 'Changes'}
  {loadDiff}
  {loadFileLines}
  onRefresh={() => void gitStatusStore.reload(id)}
  {commentContext}
  {emptyTitle}
  {emptyHint}
  emptyError={entries ? status.error : undefined}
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
