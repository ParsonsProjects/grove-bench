<script lang="ts">
  /**
   * One project's branch and pull request in the Branch tab, read from top to
   * bottom. The branch, which is also where you switch it (the branch
   * picker), with what there is to push and pull; then its PR, with a ⋯ menu
   * for what is rarely needed; the PR's checks (PrChecks); its comments,
   * to read and hand to the agent (PrComments); its other PRs. The next step
   * and its one main action stay in view at the foot (PrFoot).
   *
   * What it asks the agent for goes in the thread's queue while the agent
   * works (prStore, AgentAsk).
   *
   * Before there is a PR it is where the branch is pushed, switched and
   * turned into one. PrButton, which opens it, keeps it polled. Leaving it
   * counts as having looked, so the "new" marks clear (markAlertsSeen).
   */
  import { gitStatusStore } from '../stores/gitStatus.svelte.js';
  import { operationTitle } from '../lib/git-operation.js';
  import { threadWorking } from '../lib/thread-working.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { onDestroy, onMount } from 'svelte';
  import { ipcErrorText } from '../lib/mcp-errors.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { keepPanelFocus } from '../lib/panel-focus.svelte.js';
  import { prStore, updateBranchNote } from '../stores/pr.svelte.js';
  import { prerequisitesStore } from '../stores/prerequisites.svelte.js';
  import { linkedStore } from '../stores/linked.svelte.js';
  import { gitRequestStore } from '../stores/gitRequests.svelte.js';
  import { parseCheckoutId, threadOf } from '../../shared/checkout-id.js';
  import { NOT_ON_GITHUB } from '../../shared/github-links.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import BranchPicker from './BranchPicker.svelte';
  import StatusBarPopover from './StatusBarPopover.svelte';
  import PrChecks from './PrChecks.svelte';
  import PrComments from './PrComments.svelte';
  import type { PrCommentThread } from '../lib/pr-comments.js';
  import PrFoot from './PrFoot.svelte';
  import PrOthers from './PrOthers.svelte';
  import { prStateWord } from '../lib/linked-summary.js';
  import type { PrReviewer } from '../../shared/types.js';
  import ShipDot from './ShipDot.svelte';
  import { moreWork, type ShipStepId } from '../lib/ship-track.js';
  import type { AskAction } from './PrFoot.svelte';
  import DropdownMenu, { type DropdownItem } from './DropdownMenu.svelte';
  import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
  import GitBranchIcon from '@lucide/svelte/icons/git-branch';
  import EllipsisIcon from '@lucide/svelte/icons/ellipsis';

  let { id }: {
    /** The checkout (shared/checkout-id.ts): the thread's own project, or one
     *  linked to it. */
    id: string;
  } = $props();

  let parts = $derived(parseCheckoutId(id));
  let sessionId = $derived(parts.threadId);
  let isLinked = $derived(parts.linkedRepo !== null);

  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  let branch = $derived(prStore.branchOf(id));
  let repoPath = $derived(prStore.repoOf(id));
  /** The linked project's state, once read. */
  let linked = $derived(linkedStore.get(sessionId).find((l) => l.repoPath === parts.linkedRepo));
  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  /** A switch moves files under any agent at work here, a background one too
   *  (the picker tells main the same, which refuses it). */
  let working = $derived(threadWorking(sessionId));
  /** A merge, rebase, cherry-pick or revert stopped part way in the
   *  thread's own worktree. A linked one's isn't read. */
  let operation = $derived(isLinked ? undefined : gitStatusStore.getStatus(sessionId).operation);
  function openChanges() {
    messageStore.setActiveTab(sessionId, 'changes');
  }
  /** The primary PR: what the tab, alerts, and automation follow. */
  let prInfo = $derived(prStore.getPr(id));
  let intoText = $derived(!prInfo?.baseRefName ? '' : `${prInfo.state === 'MERGED' ? 'merged' : 'merges'} into ${prInfo.baseRefName}`);
  let gitSync = $derived(prStore.getSync(id));
  /** The PR's own branch, when it isn't the one checked out. */
  let otherHead = $derived(prInfo?.headRefName && prInfo.headRefName !== branch ? prInfo.headRefName : null);
  /** A PR can be made. After a merge, only once there is something to put in
   *  a new one, or that can't be told. */
  let showCreatePr = $derived(prStore.canCreatePr(id) && (prInfo?.state !== 'MERGED' || moreWork(gitSync) || gitSync.uncounted || (prStore.uncommittedIn(id) ?? 0) > 0));
  let track = $derived(prStore.branchShip(id).track);
  /** gh isn't there, so no PR can be found or made: said rather than left out. */
  let noGh = $derived(!prInfo && store.prerequisites?.gh?.available === false);
  // Installed since the last look, perhaps: looked for as this opens, and on
  // coming back from doing that.
  $effect(() => {
    if (!noGh) return;
    const look = () => prerequisitesStore.refreshGh();
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  });

  // ── Push ──
  let pushing = $derived(prStore.isUnderWay(id, 'push'));
  /** The last failed push from here or the Changes tab. The store drops it
   *  once nothing is left to push or the branch changes. */
  let pushError = $derived(prStore.getPushError(id));

  async function doPush() {
    // An origin with nothing on it gets the base branch before this one.
    const base = gitSync.unpublished === 'empty';
    try {
      await prStore.runOnce(id, 'push', () => (base ? prStore.pushBase(id) : prStore.push(id)));
    } catch {
      // Kept in prStore and shown as "push failed".
    }
  }

  /** Never pushed, with commits to push (or it isn't known): pushing it is
   *  offered, not called for. */
  let canFirstPush = $derived.by(() => {
    const sync = prStore.syncBySession[id];
    if (!sync || sync.upstream || sync.unpublished || sync.ahead > 0 || prInfo || !branch || pushError || retrying) return false;
    return isLinked ? linked?.unmerged !== 0 : gitStatusStore.getStatus(sessionId).committed !== 0;
  });

  // A failed push shows its error in the PR tab, with Retry and Dismiss. The
  // store clears the error as a push starts, so the PR tab keeps showing the
  // last one while a retry runs, then drops it if it went through.
  let retrying = $state(false);
  let shownPushError = $state('');
  $effect(() => { if (pushError) shownPushError = pushError; });

  async function retryPush() {
    retrying = true;
    try {
      await doPush();
    } finally {
      retrying = false;
    }
  }

  // ── The keyboard ──
  let rootEl = $state<HTMLElement | null>(null);
  let branchButton = $state<HTMLElement | null>(null);
  /** Where it goes when the control that had it went: the next step, or the
   *  branch at the top. */
  const placeFor = [
    () => rootEl?.querySelector('[data-region-focus]:not(:disabled)'),
    () => branchButton,
    () => rootEl?.querySelector('button:not(:disabled)'),
  ];
  const onlost = () => void keepFocus(...placeFor);
  /** The next step as text: the track is made anew with each comment read or
   *  resolved, and the comments keep the keyboard themselves (PrComments). */
  let nextWords = $derived(`${track.next?.action} ${track.next?.headline}`);
  // What GitHub, git or the agent says next can take a control away too.
  keepPanelFocus(
    () => rootEl,
    () => [prInfo, nextWords, prStore.getActionOptions(id), working, pushing],
    // Follow: the PR followed before is in the list now, with its own.
    (was) => (was.getAttribute('aria-label')?.startsWith('Follow #') ? rootEl?.querySelector('[aria-label^="Follow #"]') : null),
    ...placeFor,
  );

  // ── The branch ──
  let branchPickerOpen = $state(false);
  // A turn starting mid-pick would switch files under the agent.
  $effect(() => {
    if (working) branchPickerOpen = false;
  });
  // Asked for from the command palette, which opens this tab for it.
  $effect(() => {
    if (!isLinked && gitRequestStore.take(sessionId, 'switch-branch') && !working) branchPickerOpen = true;
  });

  /** The PR's state on its badge: neutral while open (green is for acting
   *  and finishing), purple once merged, as merged PRs are. */
  const PR_TONE = { merged: 'accent', closed: 'muted', draft: 'muted', open: 'neutral' } as const;
  let prWord = $derived(prInfo ? prStateWord(prInfo) : 'open');
  /** The branch against origin, said on its line only when the next step
   *  doesn't say it. */
  let syncText = $derived.by((): string | null => {
    if (pushError || retrying || gitSync.unpublished) return null;
    const { ahead, behind, upstream, unfetched } = gitSync;
    const both = ahead > 0 && (behind > 0 || unfetched);
    if (!both && (track.next?.action === 'push' || track.next?.action === 'catch-up')) return null;
    if (ahead > 0 || behind > 0 || unfetched) return [ahead > 0 && `${ahead} to push`, unfetched ? 'more on GitHub to pull' : behind > 0 && `${behind} to pull`].filter(Boolean).join(' · ');
    return track.next ? null : upstream ? 'Up to date with origin' : 'Not pushed yet';
  });

  // ── How it stands with reviewers and merging, under the branch ──
  let prOpen = $derived(prInfo?.state === 'OPEN');
  let reviewText = $derived(
    prInfo?.reviewDecision === 'APPROVED' ? 'approved'
      : prInfo?.reviewDecision === 'CHANGES_REQUESTED' ? 'changes requested'
      : prInfo?.reviewDecision === 'REVIEW_REQUIRED' ? 'approval needed'
      : 'not required',
  );
  /** Said by each reviewer's own words when they are why. */
  let decidedBy = $derived(prInfo?.reviewDecision === 'APPROVED' ? 'approved' : prInfo?.reviewDecision === 'CHANGES_REQUESTED' ? 'changes_requested' : null);
  let showDecision = $derived(!decidedBy || !prInfo?.reviewers?.some((r) => r.state === decidedBy));
  /** Nobody asked, nobody reviewed, none needed: nothing to say. */
  let showReview = $derived(!!prInfo && (!!prInfo.reviewDecision || !!prInfo.reviewers?.length || !!prInfo.requestedReviewers?.length));
  /** One reviewer's latest review, in words and its colour. */
  function reviewWords(r: PrReviewer): { text: string; tone: string } {
    if (r.state === 'approved') return { text: 'approved', tone: 'text-green-400' };
    if (r.state === 'changes_requested') return { text: 'requested changes', tone: 'text-status-attention' };
    return { text: 'commented', tone: 'text-muted-foreground' };
  }
  /** What GitHub says about merging, when the next step is something else
   *  and doesn't say it: a conflict to come back to, or that it can merge
   *  even so. */
  let mergeText = $derived.by((): string | null => {
    if (!prInfo || !prOpen || prInfo.isDraft || track.next?.step === 'merge') return null;
    const base = prInfo.baseRefName ?? 'the base branch';
    if (prInfo.mergeState === 'dirty') return `conflicts with ${base}`;
    if (prInfo.mergeState === 'behind') return `behind ${base}`;
    if (prInfo.autoMerge) return 'auto-merge is on';
    return prInfo.mergeState === 'unstable' && (prInfo.checks?.failed ?? 0) > 0 ? "can, the failed checks aren't required" : null;
  });
  const stepState = (id: ShipStepId) => track.steps.find((step) => step.id === id)?.state ?? 'todo';
  let otherPrs = $derived(prStore.getPrs(id).filter((p) => p.number !== prInfo?.number));

  // Mounted only while the tab is open. Leaving it, or its thread, counts
  // as having looked.
  $effect(() => {
    if (store.activeSessionId === sessionId) return () => prStore.markAlertsSeen(id);
  });

  // ── What the agent is asked for ──
  /** Why one couldn't be sent. Said at the foot. */
  let notice = $state<string | null>(null);
  const NOT_RUNNING = "The thread's agent isn't running, so it can't be asked";

  /** Sent: back to the thread, to see it work, unless you have gone to
   *  another tab since. Queued: the button and the
   *  queue over the message box say so, and you can go on here. */
  function asked(result: 'sent' | 'queued' | false) {
    notice = result === false ? NOT_RUNNING : null;
    if (result === 'sent' && messageStore.getActiveTab(sessionId) === 'pr') messageStore.showThread(sessionId);
  }

  /** The comments are being read again to send, or the base branch looked
   *  up, so a double click can't ask twice. */
  let preparing = $derived(prStore.isUnderWay(id, 'ask'));

  async function sendAllComments() {
    if (preparing) return;
    notice = null;
    try {
      const result = await prStore.runOnce(id, 'ask', () => prStore.addressReviewsWithAgent(id));
      if (result === 'empty') notice = 'No comments left to send on the PR';
      else if (result) asked(result === 'busy' ? false : result);
    } catch {
      notice = 'Could not read the comments: check gh auth';
    }
  }

  async function createPrWithAgent() {
    try {
      const result = await prStore.runOnce(id, 'ask', () => prStore.createPrWithAgent(id));
      if (result !== undefined) asked(result);
    } catch (e) {
      notice = ipcErrorText(e);
    }
  }

  function ask(what: AskAction) {
    if (what === 'fix-ci') asked(prStore.fixCiWithAgent(id));
    else if (what === 'resolve-conflicts') asked(prStore.resolveConflictsWithAgent(id));
    else if (what === 'catch-up') asked(prStore.catchUpWithAgent(id));
    else if (what === 'address-reviews') void sendAllComments();
    else void createPrWithAgent();
  }

  // ── The ⋯ menu: the PR actions that aren't the next step (pr-actions.ts) ──

  $effect(() => {
    if (prInfo) void prStore.loadActionOptions(id);
  });
  let prOptions = $derived(prStore.getActionOptions(id));

  // Commits made since the last poll, in Changes or a terminal, show at once.
  onMount(() => void prStore.readPosition(id));

  /** The ⋯ menu's action under way, and what the last one came to, kept in
   *  prStore: the tab can close and open again meanwhile. Shown under the
   *  branch. One at a time, with the next step's. */
  let prActionState = $derived(prStore.prActionBySession[id]);
  let menuAction = $derived(prActionState?.from === 'menu' ? prActionState : null);

  let closed = false;
  onDestroy(() => {
    closed = true;
    prStore.clearPrAction(id, 'menu'); // read, unless it's still running
  });

  function prAction(label: string, run: () => Promise<string | null | undefined | void>) {
    return prStore.runPrAction(id, { from: 'menu', label, doing: `${label}…`, left: () => closed }, run);
  }

  let prMenuItems = $derived.by((): DropdownItem[] => {
    if (!prInfo) return [];
    const open = prInfo.state === 'OPEN';
    const method = prStore.mergeMethod(id, prOptions?.methods);
    const items: DropdownItem[] = [];
    // One action at a time. The menu's button stays on: it has the keyboard.
    const disabled = !!prActionState?.busy;
    if (open && !prInfo.isDraft) items.push({ disabled, label: 'Mark as draft', detail: 'Stops it being merged for now', onclick: () => void prAction('Marking as draft', () => prStore.setDraft(id, true)) });
    if (open && prInfo.isDraft) items.push({ disabled, label: 'Mark ready for review', onclick: () => void prAction('Marking ready', () => prStore.setDraft(id, false)) });
    if (open && !prInfo.autoMerge && prOptions?.canEnableAutoMerge) {
      items.push({ disabled, label: 'Turn on auto-merge', detail: `Merges once nothing stops it (${method === 'merge' ? 'merge commit' : method})`, onclick: () => void prAction('Turning on auto-merge', () => prStore.setAutoMerge(id, true, method)) });
    }
    if (open && prInfo.autoMerge && prOptions?.canDisableAutoMerge !== false) items.push({ disabled, label: 'Turn off auto-merge', onclick: () => void prAction('Turning off auto-merge', () => prStore.setAutoMerge(id, false)) });
    if (open && prOptions?.canUpdateBranch) {
      items.push({ disabled, label: 'Update branch', detail: `Merges ${prInfo.baseRefName ?? 'the base branch'} into it on GitHub`, onclick: () => void prAction('Updating branch', async () => updateBranchNote(await prStore.updateBranch(id, false))) });
    }
    if (prInfo.state === 'MERGED' && prOptions?.canDeleteBranch && prOptions.stackedPrs === 0 && !prStore.branchDeleted(id)) {
      items.push({ disabled, label: 'Delete branch on GitHub', detail: 'The thread keeps its own copy', onclick: () => void prAction('Deleting branch', async () => (await prStore.deletePrBranch(id)).note) });
    }
    if (prInfo.state === 'CLOSED') items.push({ disabled, label: 'Reopen PR', onclick: () => void prAction('Reopening', () => prStore.setOpen(id, true)) });
    if (open) items.push({ disabled, label: 'Close PR', detail: 'Without merging. You can reopen it', tone: 'destructive', separator: items.length > 0, onclick: () => void prAction('Closing', () => prStore.setOpen(id, false)) });
    return items;
  });
</script>

<div class="flex min-h-0 flex-1 flex-col" bind:this={rootEl}>
  <!-- Stays put while the rest scrolls, and outside the scroller, which
       would cut its list of branches off. -->
  <div class="shrink-0 border-b border-border">
  <!-- At full width the text would run too long to read. -->
  <div class="mx-auto flex max-w-3xl flex-col gap-2 px-4 py-3" data-testid="branch-block">
    <div class="flex min-w-0 items-center gap-2">
      {#if isLinked}
        <!-- A linked project's worktree stays on its branch, unless the agent
             moves it. -->
        <span class="flex min-w-0 items-center gap-1.5 text-sm font-medium"><GitBranchIcon class="size-3.5 shrink-0 text-muted-foreground" /><span class="truncate" title={branch}>{branch || (linked ? 'no branch' : 'Reading…')}</span></span>
      {:else}
        <StatusBarPopover bind:open={branchPickerOpen} side="below" align="left" surface="none" panelClass="" class="min-w-0">
          {#snippet trigger()}
            <!-- Not dimmed while it can't be pressed: it is also what says
                 which branch this is. -->
            <Button
              bind:ref={branchButton}
              data-region-focus={track.next?.action ? undefined : ''}
              variant="subtle"
              size="sm"
              class="max-w-full min-w-0 text-foreground disabled:opacity-100 disabled:hover:text-foreground"
              onclick={() => (branchPickerOpen = !branchPickerOpen)}
              disabled={working}
              aria-label="{branch || 'No branch'}: switch branch"
              aria-expanded={branchPickerOpen}
              title="{branch || 'No branch'}. {working ? 'Switch branches once the agent finishes' : 'Switch to another branch, or create one'}"
              data-popover-trigger
            >
              <GitBranchIcon class="text-muted-foreground" />
              <span class="truncate">{branch || 'no branch'}</span>
              <ChevronDownIcon class={working ? 'opacity-40' : ''} />
            </Button>
          {/snippet}
          <BranchPicker
            {sessionId}
            {repoPath}
            currentBranch={branch}
            direct={session?.direct === true}
            onclose={() => { branchPickerOpen = false; void keepFocus(() => branchButton); }}
          />
        </StatusBarPopover>
      {/if}
      {#if syncText || canFirstPush}
        <span class="ml-auto flex shrink-0 items-center gap-2 text-muted-foreground">
          {syncText}
          {#if canFirstPush || (gitSync.ahead > 0 && track.next?.step !== 'push')}
            <Button size="2xs" variant="subtle" onclick={doPush} busy={pushing} title="Push this branch's commits to origin">
              {pushing ? 'Pushing…' : 'Push'}
            </Button>
          {/if}
        </span>
      {/if}
    </div>
    {#if linked?.missing}
      <p class="text-status-attention">This thread's worktree of {store.nameInThread(threadOf(id), linked.repoPath)} is gone. The next start-up tidy drops it.</p>
    {/if}
    {#if operation}
      <!-- Noticed here from any tab, finished or aborted in the Changes
           tab (GitOperationNotice). -->
      <button
        class="text-left text-status-attention hover:underline"
        title="Open the Changes tab to finish or abort it"
        onclick={openChanges}
      >
        {operationTitle(operation)} stopped part way: finish or abort it in the Changes tab
      </button>
    {/if}
  </div>
  </div>

  <!-- With no PR there is little above the foot, so it follows on rather
       than sit at the far end of an empty tab. -->
  <div class="min-h-0 overflow-y-auto {prInfo ? 'flex-1' : ''}">
  <div class="mx-auto max-w-3xl {prInfo ? 'pb-4' : ''}">
  {#if prInfo}
  <div class="flex flex-col gap-2 px-4 py-3" data-testid="pr-block">
    <div class="flex items-start gap-2 min-w-0">
      <h2 class="min-w-0 text-sm font-medium text-foreground break-words"><span class="text-muted-foreground">#{prInfo.number}</span> {#if prInfo.title}<span>{prInfo.title}</span>{/if}</h2>
      <Badge tone={PR_TONE[prWord]} class="mt-0.5 shrink-0">{prWord}</Badge>
      <span class="ml-auto flex shrink-0 items-center gap-1">
        {#if prMenuItems.length > 0}
          <DropdownMenu label="More actions" items={prMenuItems} align="right"><EllipsisIcon /></DropdownMenu>
        {/if}
        <Button
          variant="external"
          size="icon-2xs"
          onclick={() => window.groveBench.openExternal(prInfo.url)}
          title="Open #{prInfo.number} on GitHub"
          aria-label="Open #{prInfo.number} on GitHub"
        >
          <ExternalLink />
        </Button>
      </span>
    </div>
    {#if prInfo.baseRefName || otherHead}
      <!-- Its head may be another branch than the one checked out: a PR the
           agent opened from a second branch, or one followed. -->
      <p class="truncate text-muted-foreground" data-testid="pr-branches">{otherHead ? `From ${otherHead}` : ''}{otherHead && intoText ? ', ' : ''}{otherHead ? intoText : intoText.replace(/^./, (c) => c.toUpperCase())}</p>
      {#if otherHead && branch && prStore.isFollowing(id)}
        <Button variant="link" size="inline" class="self-start" onclick={() => { prStore.followBranch(id); onlost(); }} title="Stop following #{prInfo.number}: this tab, alerts and automatic turns go by the branch checked out here">Back to this branch</Button>
      {/if}
    {/if}
    {#if showReview}
      <div class="flex items-start gap-2 text-muted-foreground" data-testid="step-review">
        <span class="flex h-4 items-center"><ShipDot state={stepState('review')} /></span>
        <p>Review: {#if showDecision}<span class="text-foreground">{reviewText}</span>{/if}{#each prInfo.reviewers ?? [] as r, i (r.login)}{@const said = reviewWords(r)}{showDecision || i > 0 ? ' · ' : ''}{r.login} <span class={said.tone}>{said.text}</span>{/each}{#if prInfo.requestedReviewers?.length && track.next?.step !== 'review'}{' · '}asked of {prInfo.requestedReviewers.join(', ')}{/if}</p>
      </div>
    {/if}
    {#if mergeText}
      <div class="flex items-center gap-2 text-muted-foreground" data-testid="step-merge">
        <ShipDot state={stepState('merge')} />
        <p>Merge: <span class="text-foreground">{mergeText}</span></p>
      </div>
    {/if}
    {#if menuAction?.busy}
      <p class="text-muted-foreground" role="status">{menuAction.busy.doing}</p>
    {:else if menuAction?.error}
      <p class="text-red-400" role="alert">{menuAction.error}</p>
    {:else if menuAction?.note}
      <p class="text-muted-foreground" role="status">{menuAction.note}</p>
    {/if}
  </div>
  {/if}

  {#if prInfo}
    <PrChecks {id} {prInfo} state={stepState('checks')} offerFix={track.next?.action !== 'fix-ci'} onfix={() => ask('fix-ci')} />
    <PrComments {id} {prInfo} offerAll={track.next?.action !== 'address-reviews'} sending={preparing} onsend={(thread: PrCommentThread) => asked(prStore.sendComments(id, thread.comments))} onsendall={() => ask('address-reviews')} />
  {:else if noGh}
    <p class="px-4 py-3 text-muted-foreground">
      {gitSync.unpublished === 'no-remote' ? 'Publishing the project and opening pull requests need' : 'Pull requests need'} the GitHub CLI (gh), installed and signed in.
    </p>
  {:else if prStore.offGithubBySession[id]}
    <p class="px-4 py-3 text-muted-foreground">
      {NOT_ON_GITHUB}, so its pull requests don't show here. For GitHub Enterprise, sign in to its host with gh auth login.
    </p>
  {/if}
  {#if otherPrs.length > 0}<PrOthers {id} prs={otherPrs} />{/if}
  </div>
  </div>

  <PrFoot
    {id}
    {track}
    {prInfo}
    sync={gitSync}
    {pushing}
    {retrying}
    pushError={pushError || retrying ? shownPushError : null}
    {showCreatePr}
    {preparing}
    {isRunning}
    {notice}
    onpush={doPush}
    onretrypush={retryPush}
    onask={ask}
    oncreatepr={() => (prStore.creatingPrFor = id)}
    onpublish={() => (prStore.publishingFor = id)}
    {onlost}
  />
</div>
