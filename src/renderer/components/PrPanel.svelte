<script lang="ts">
  /**
   * The PR tab, beside the thread like Changes: a pull request from its
   * first push to merged, read from top to bottom. The PR and its branch,
   * with Switch (the branch picker) and a ⋯ menu for what is rarely needed;
   * its checks (PrChecks); its comments, to read and hand to the agent
   * (PrComments); the thread's other PRs and linked projects. The next step
   * and its one main action stay in view at the foot (PrFoot).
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
  import { prStore, prActionError, updateBranchNote } from '../stores/pr.svelte.js';
  import { linkedStore } from '../stores/linked.svelte.js';
  import { buildCreatePrPrompt } from '../lib/pr-prompt.js';
  import { resolveBaseBranch } from '../lib/base-branch.js';
  import { lazyComponent } from '../lib/lazy-component.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import BranchPicker from './BranchPicker.svelte';
  import StatusBarPopover from './StatusBarPopover.svelte';
  import PrChecks from './PrChecks.svelte';
  import PrComments from './PrComments.svelte';
  import PrFoot from './PrFoot.svelte';
  import PrLinked from './PrLinked.svelte';
  import PrOthers from './PrOthers.svelte';
  import type { PrCommentThread } from '../lib/pr-comments.js';
  import { prStateWord } from '../lib/linked-summary.js';
  import type { PrReviewer } from '../../shared/types.js';
  import ShipDot from './ShipDot.svelte';
  import type { ShipStepId } from '../lib/ship-track.js';
  import DropdownMenu, { type DropdownItem } from './DropdownMenu.svelte';
  import EllipsisIcon from '@lucide/svelte/icons/ellipsis';

  let { sessionId }: { sessionId: string } = $props();

  // The dialog loads when first opened.
  const loadCreatePrDialog = lazyComponent(() => import('./CreatePrDialog.svelte'));

  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  let sessionBranch = $derived(session?.branch ?? '');
  let sessionRepoPath = $derived(session?.repoPath ?? '');
  let canLink = $derived(linkedStore.canLink(sessionId));
  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  /** A switch moves files under any agent at work here, a background one too
   *  (the picker tells main the same, which refuses it). */
  let working = $derived(threadWorking(sessionId));
  /** A merge, rebase, cherry-pick or revert stopped part way in the worktree. */
  let operation = $derived(gitStatusStore.getStatus(sessionId).operation);
  function openChanges() {
    messageStore.setActiveTab(sessionId, 'changes');
    void gitStatusStore.refresh(sessionId);
  }
  /** Turns sent from here need a live, idle session. */
  let canAgent = $derived(session?.status === 'running' && !isRunning);

  /** The primary PR: what the tab, alerts, and automation follow. */
  let prInfo = $derived(prStore.getPr(sessionId));
  let gitSync = $derived(prStore.getSync(sessionId));
  let showCreatePr = $derived(prStore.canCreatePr(sessionId));
  let track = $derived(prStore.branchShip(sessionId).track);
  /** gh isn't there, so no PR can be found or made: said rather than left out. */
  let noGh = $derived(!prInfo && store.prerequisites?.gh?.available === false);

  // ── Push ──
  let pushing = $state(false);
  /** The last failed push from here or the Changes tab. The store drops it
   *  once nothing is left to push or the branch changes. */
  let pushError = $derived(prStore.getPushError(sessionId));

  async function doPush() {
    if (pushing) return;
    pushing = true;
    try {
      await prStore.push(sessionId);
    } catch {
      // Kept in prStore and shown as "push failed".
    } finally {
      pushing = false;
    }
  }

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

  // ── The branch ──
  let branchPickerOpen = $state(false);
  // A turn starting mid-pick would switch files under the agent.
  $effect(() => {
    if (working) branchPickerOpen = false;
  });

  /** The PR's state on its badge: neutral while open (green is for acting
   *  and finishing), purple once merged, as merged PRs are. */
  const PR_TONE = { merged: 'accent', closed: 'muted', draft: 'muted', open: 'neutral' } as const;
  let prWord = $derived(prInfo ? prStateWord(prInfo) : 'open');
  /** The branch against origin, said on its line only when the next step
   *  doesn't say it. */
  let syncText = $derived.by((): string | null => {
    if (pushError || retrying) return null;
    const { ahead, behind, upstream } = gitSync;
    if (ahead > 0 && behind === 0 && track.next?.action === 'push') return null;
    if (ahead > 0 || behind > 0) return [ahead > 0 && `${ahead} to push`, behind > 0 && `${behind} to pull`].filter(Boolean).join(' · ');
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
  let otherPrs = $derived(prInfo ? prStore.getPrs(sessionId).filter((p) => p.number !== prInfo.number) : []);

  // Mounted only while the tab is open. Leaving it, or its thread, counts
  // as having looked.
  $effect(() => {
    if (store.activeSessionId === sessionId) return () => prStore.markAlertsSeen(sessionId);
  });

  // ── Turns for the agent ──
  /** Why one couldn't be sent. Said at the foot. */
  let notice = $state<string | null>(null);
  let addressing = $state(false);
  const BUSY = 'The agent is busy: try again when it goes idle';

  function fixCi() {
    notice = null;
    if (prStore.fixCiWithAgent(sessionId)) messageStore.showThread(sessionId);
    else notice = BUSY;
  }

  function sendThread(thread: PrCommentThread) {
    notice = null;
    if (prStore.sendComments(sessionId, thread.comments)) messageStore.showThread(sessionId);
    else notice = BUSY;
  }

  async function sendAllComments() {
    if (addressing) return;
    addressing = true;
    notice = null;
    try {
      const result = await prStore.addressReviewsWithAgent(sessionId);
      if (result === 'sent') messageStore.showThread(sessionId);
      else notice = result === 'empty' ? 'No open comments found on the PR' : BUSY;
    } catch {
      notice = 'Could not read the comments: check gh auth';
    } finally {
      addressing = false;
    }
  }

  // ── Creating a PR ──
  let createPrOpen = $state(false);

  // ── The ⋯ menu: the PR actions that aren't the next step (pr-actions.ts) ──

  $effect(() => {
    if (prInfo) void prStore.loadActionOptions(sessionId);
  });
  let prOptions = $derived(prStore.getActionOptions(sessionId));

  /** The ⋯ menu's action under way, and what the last one came to. Shown
   *  under the branch. */
  let menuBusy = $state<string | null>(null);
  let menuNote = $state<string | null>(null);
  let menuError = $state<string | null>(null);

  async function prAction(label: string, run: () => Promise<string | null | undefined | void>) {
    if (menuBusy) return;
    menuBusy = label;
    menuNote = null;
    menuError = null;
    try {
      menuNote = (await run()) ?? null;
    } catch (e) {
      menuError = prActionError(e, label);
    } finally {
      menuBusy = null;
    }
  }

  /** Another project to work in, through a worktree of its own
   *  (docs/linked-projects-plan.md). */
  const linkItem = {
    label: 'Work in another project…',
    detail: 'Through a worktree on this branch name',
    onclick: () => linkedStore.openLinkDialog(sessionId),
  };

  let prMenuItems = $derived.by((): DropdownItem[] => {
    if (!prInfo) return canLink ? [linkItem] : [];
    const open = prInfo.state === 'OPEN';
    const method = prStore.mergeMethod(sessionId, prOptions?.methods);
    const items: DropdownItem[] = [];
    if (open && !prInfo.isDraft) items.push({ label: 'Mark as draft', detail: 'Stops it being merged for now', onclick: () => void prAction('Marking as draft', () => prStore.setDraft(sessionId, true)) });
    if (open && prInfo.isDraft) items.push({ label: 'Mark ready for review', onclick: () => void prAction('Marking ready', () => prStore.setDraft(sessionId, false)) });
    if (open && !prInfo.autoMerge && prOptions?.canEnableAutoMerge) {
      items.push({ label: 'Turn on auto-merge', detail: `Merges once nothing stops it (${method === 'merge' ? 'merge commit' : method})`, onclick: () => void prAction('Turning on auto-merge', () => prStore.setAutoMerge(sessionId, true, method)) });
    }
    if (open && prInfo.autoMerge && prOptions?.canDisableAutoMerge !== false) items.push({ label: 'Turn off auto-merge', onclick: () => void prAction('Turning off auto-merge', () => prStore.setAutoMerge(sessionId, false)) });
    if (open && prOptions?.canUpdateBranch) {
      items.push({ label: 'Update branch', detail: `Merges ${prInfo.baseRefName ?? 'the base branch'} into it on GitHub`, onclick: () => void prAction('Updating branch', async () => updateBranchNote(await prStore.updateBranch(sessionId, false))) });
    }
    if (prInfo.state === 'MERGED' && prOptions?.canDeleteBranch && prOptions.stackedPrs === 0 && !prStore.branchDeleted(sessionId)) {
      items.push({ label: 'Delete branch on GitHub', detail: 'The thread keeps its own copy', onclick: () => void prAction('Deleting branch', async () => (await prStore.deletePrBranch(sessionId)).note) });
    }
    if (prInfo.state === 'CLOSED') items.push({ label: 'Reopen PR', onclick: () => void prAction('Reopening', () => prStore.setOpen(sessionId, true)) });
    if (canLink) items.push({ ...linkItem, separator: items.length > 0 });
    if (open) items.push({ label: 'Close PR', detail: 'Without merging. You can reopen it', tone: 'destructive', separator: items.length > 0, onclick: () => void prAction('Closing', () => prStore.setOpen(sessionId, false)) });
    return items;
  });

  /** Set while the PR turn is being prepared (the base branch lookup runs
   *  git), so a double click can't send it twice. */
  let preparingPrTurn = $state(false);

  /** Hand PR creation to the agent as a turn in this conversation. */
  async function sendAgentPrTurn() {
    if (preparingPrTurn) return;
    preparingPrTurn = true;
    try {
      const base = await resolveBaseBranch(sessionRepoPath);
      const prompt = buildCreatePrPrompt(sessionBranch, base);
      messageStore.addUserMessage(sessionId, prompt);
      window.groveBench.sendMessage(sessionId, prompt);
      store.updateLastActive(sessionId);
      messageStore.showThread(sessionId);
    } finally {
      preparingPrTurn = false;
    }
  }

  function createPr(how: 'agent' | 'manual') {
    if (how === 'agent') void sendAgentPrTurn();
    else createPrOpen = true;
  }
</script>

{#snippet more()}
  {#if prMenuItems.length > 0}
    <DropdownMenu label="More actions" items={prMenuItems} align="right" disabled={!!menuBusy}><EllipsisIcon /></DropdownMenu>
  {/if}
{/snippet}

<div class="flex h-full flex-col text-xs" role="region" aria-label="Pull request" data-testid="pr-panel">
  <!-- With no PR there is little above the foot, so it follows on rather
       than sit at the far end of an empty tab. -->
  <div class="min-h-0 overflow-y-auto {prInfo ? 'flex-1' : ''}">
  <!-- At full width the text would run too long to read. -->
  <div class="mx-auto max-w-3xl {prInfo ? 'pb-4' : ''}">
  <div class="flex flex-col gap-2 px-4 pt-4 pb-3">
    {#if prInfo}
      <div class="flex items-start gap-2 min-w-0">
        <h2 class="min-w-0 text-sm font-medium text-foreground break-words"><span class="text-muted-foreground">#{prInfo.number}</span> {#if prInfo.title}<span>{prInfo.title}</span>{/if}</h2>
        <Badge tone={PR_TONE[prWord]} class="mt-0.5 shrink-0">{prWord}</Badge>
        <span class="ml-auto flex shrink-0 items-center gap-1">
          {@render more()}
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
    {/if}
    <div class="flex items-center gap-1 min-w-0 text-muted-foreground">
      <!-- The PR's own head: it may be another branch than the thread's
           (a PR the agent opened from a second branch, or one watched). -->
      <span class="truncate {prInfo ? '' : 'text-sm font-medium text-foreground'}" title={prInfo?.headRefName ?? sessionBranch}>{prInfo?.headRefName ?? (sessionBranch || 'no branch')}</span>
      {#if prInfo?.baseRefName}<span class="shrink-0">→ {prInfo.baseRefName}</span>{/if}
      <span class="ml-auto flex shrink-0 items-center gap-1 pl-2">
        <StatusBarPopover bind:open={branchPickerOpen} side="below" align="right" surface="none" panelClass="">
          {#snippet trigger()}
            <Button
              variant="quiet"
              size="2xs"
              onclick={() => (branchPickerOpen = !branchPickerOpen)}
              disabled={working}
              aria-label="Switch branch…"
              title={working ? 'Switch branches once the agent finishes' : 'Switch to another branch, or create one'}
            >
              Switch…
            </Button>
          {/snippet}
          <BranchPicker
            {sessionId}
            repoPath={sessionRepoPath}
            currentBranch={sessionBranch}
            direct={session?.direct === true}
            onclose={() => (branchPickerOpen = false)}
          />
        </StatusBarPopover>
        {#if !prInfo}{@render more()}{/if}
      </span>
    </div>
    {#if syncText}
      <div class="flex items-center gap-2 text-muted-foreground">
        <span>{syncText}</span>
        {#if gitSync.ahead > 0 && track.next?.step !== 'push'}
          <Button size="2xs" variant="subtle" class="ml-auto" onclick={doPush} disabled={pushing} title="Push this branch's commits to its upstream">
            {pushing ? 'Pushing…' : 'Push'}
          </Button>
        {/if}
      </div>
    {/if}
    {#if showReview && prInfo}
      <div class="flex items-start gap-2 text-muted-foreground" data-testid="step-review">
        <span class="flex h-4 items-center"><ShipDot state={stepState('review')} /></span>
        <p>Review: <span class="text-foreground">{reviewText}</span>{#each prInfo.reviewers ?? [] as r (r.login)}{@const said = reviewWords(r)}{' · '}{r.login} <span class={said.tone}>{said.text}</span>{/each}{#if prInfo.requestedReviewers?.length && track.next?.step !== 'review'}{' · '}asked of {prInfo.requestedReviewers.join(', ')}{/if}</p>
      </div>
    {/if}
    {#if mergeText}
      <div class="flex items-center gap-2 text-muted-foreground" data-testid="step-merge">
        <ShipDot state={stepState('merge')} />
        <p>Merge: <span class="text-foreground">{mergeText}</span></p>
      </div>
    {/if}
    {#if menuBusy}
      <p class="text-muted-foreground" role="status">{menuBusy}…</p>
    {:else if menuError}
      <p class="text-red-400" role="alert">{menuError}</p>
    {:else if menuNote}
      <p class="text-muted-foreground" role="status">{menuNote}</p>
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

  {#if prInfo}
    <PrChecks {sessionId} {prInfo} state={stepState('checks')} {canAgent} offerFix={track.next?.action !== 'fix-ci'} onfix={fixCi} />
    <PrComments {sessionId} {prInfo} {canAgent} offerAll={track.next?.action !== 'address-reviews'} sending={addressing} onsend={sendThread} onsendall={sendAllComments} />
    {#if otherPrs.length > 0}<PrOthers {sessionId} prs={otherPrs} />{/if}
  {:else}
    <p class="border-t border-border px-4 py-3 text-muted-foreground">
      {#if noGh}
        Pull requests need the GitHub CLI (gh), installed and signed in. Then this tab can open one and follow its checks and comments.
      {:else}
        Once there is a pull request, its checks and comments show here.
      {/if}
    </p>
  {/if}
  <PrLinked {sessionId} />
  </div>
  </div>

  <PrFoot
    {sessionId}
    {track}
    {prInfo}
    sync={gitSync}
    {canAgent}
    {pushing}
    {retrying}
    pushError={pushError || retrying ? shownPushError : null}
    {showCreatePr}
    {preparingPrTurn}
    {isRunning}
    {addressing}
    {notice}
    onpush={doPush}
    onretrypush={retryPush}
    oncreatepr={createPr}
    onfix={fixCi}
    onaddress={sendAllComments}
  />
</div>

{#if createPrOpen}
  {#await loadCreatePrDialog() then CreatePrDialog}
    <CreatePrDialog {sessionId} onclose={() => createPrOpen = false} />
  {/await}
{/if}
