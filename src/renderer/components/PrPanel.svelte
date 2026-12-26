<script lang="ts">
  /**
   * The PR tab, beside the thread like Changes: the pull request and its
   * branch, with Switch (the branch picker) and a ⋯ menu for what is rarely
   * needed; a failed push's error; then PrSteps (the next step with the one
   * main action, and a line each for the checks and the review). Push is on
   * the branch's line when it isn't the next step. Before there is a PR it
   * is where the branch is pushed, switched and turned into one.
   * StatusBarBranch, the button that opens it, keeps it polled.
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
  import { menuSeparator } from '$lib/components/ui/menu/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import BranchPicker from './BranchPicker.svelte';
  import CopyButton from './CopyButton.svelte';
  import StatusBarPopover from './StatusBarPopover.svelte';
  import PrSteps from './PrSteps.svelte';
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
  /** The agent path to creating a PR needs a live, idle session. */
  let canAgentCreatePr = $derived(session?.status === 'running' && !isRunning);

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
  let prBadge = $derived<{ tone: 'neutral' | 'muted' | 'accent'; label: string }>(
    prInfo?.state === 'MERGED' ? { tone: 'accent', label: 'merged' }
      : prInfo?.state === 'CLOSED' ? { tone: 'muted', label: 'closed' }
      : prInfo?.isDraft ? { tone: 'muted', label: 'draft' }
      : { tone: 'neutral', label: 'open' },
  );
  /** The branch against origin, said on its line only when the next step
   *  doesn't say it. */
  let syncText = $derived.by((): string | null => {
    if (pushError || retrying) return null;
    const { ahead, behind, upstream } = gitSync;
    if (ahead > 0 && behind === 0 && track.next?.action === 'push') return null;
    if (ahead > 0 || behind > 0) return [ahead > 0 && `${ahead} to push`, behind > 0 && `${behind} to pull`].filter(Boolean).join(' · ');
    return track.next ? null : upstream ? 'Up to date with origin' : 'Not pushed yet';
  });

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

<div class="h-full overflow-y-auto pb-3 text-xs" role="region" aria-label="Pull request" data-testid="pr-panel">
  <div class="flex flex-col gap-1.5 px-3 pt-3 pb-1.5">
    {#if prInfo}
      <div class="flex items-center gap-2 min-w-0">
        <span class="font-medium text-foreground shrink-0">#{prInfo.number}</span>
        {#if prInfo.title}<span class="truncate text-foreground" title={prInfo.title}>{prInfo.title}</span>{/if}
        <Badge tone={prBadge.tone} class="shrink-0">{prBadge.label}</Badge>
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
      <span class="truncate {prInfo ? '' : 'font-medium text-foreground'}" title={prInfo?.headRefName ?? sessionBranch}>{prInfo?.headRefName ?? (sessionBranch || 'no branch')}</span>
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
  <div class={menuSeparator}></div>
  {#if noGh}
    <p class="px-3 py-2 text-muted-foreground">Pull requests need the GitHub CLI (gh), installed and signed in. Then this tab can open one and follow its checks and reviews.</p>
  {/if}

  <PrSteps
    {sessionId}
    {track}
    {prInfo}
    sync={gitSync}
    {canAgentCreatePr}
    {pushing}
    {retrying}
    {showCreatePr}
    {preparingPrTurn}
    {isRunning}
    onpush={doPush}
    onretrypush={retryPush}
    oncreatepr={createPr}
  />

  {#if pushError || retrying}
    <div class="border-t border-border px-3 pt-2 pb-1" data-testid="push-error">
      <pre class="font-mono text-caption text-red-400 whitespace-pre-wrap break-words max-h-40 overflow-y-auto mb-1">{shownPushError}</pre>
      <div class="flex items-center justify-end gap-1">
        <CopyButton text={shownPushError} class="size-5 shrink-0" />
        <Button
          variant="quiet"
          size="2xs"
          onclick={() => prStore.dismissPushError(sessionId)}
          disabled={retrying}
        >
          Dismiss
        </Button>
      </div>
    </div>
  {/if}
</div>

{#if createPrOpen}
  {#await loadCreatePrDialog() then CreatePrDialog}
    <CreatePrDialog {sessionId} onclose={() => createPrOpen = false} />
  {/await}
{/if}
