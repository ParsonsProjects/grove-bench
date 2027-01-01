<script lang="ts">
  /**
   * The PR tab's next step when it is a PR action the app takes itself (lib/ship-track.ts): merge, mark ready for review,
   * turn auto-merge on or off, update the branch from its base, or tidy up
   * after a merge. Each runs gh in the project (pr-actions.ts in main), and
   * is offered only where GitHub says this account may (PrActionOptions).
   * Where it may not, or GitHub didn't answer, Next opens the PR on GitHub.
   *
   * A merge asks first, in its place: what happens to the commits, what it
   * leaves out, and whether the branch goes too. Beside a step that comes
   * before it (`step`: a push, changes requested) it is offered in grey. Where the PR waits on the base branch's rules and the account
   * may bypass them, Merge anyway asks in red, listing what it skips. Both
   * merge only the commit the confirm showed (GitHub refuses if the branch
   * moved since), and the confirm closes if new commits arrive while it's
   * open. What is here and not in the PR is read again as it opens, and it
   * can't be pressed until then. On a base branch with a merge queue, the
   * merge adds the PR to the queue, which merges it later its own way.
   */
  import { onDestroy, untrack, type Snippet } from 'svelte';
  import CheckIcon from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ShieldIcon from '@lucide/svelte/icons/shield';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { prStore, updateBranchNote } from '../stores/pr.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { threadActionsStore } from '../stores/threadActions.svelte.js';
  import { parseCheckoutId } from '../../shared/checkout-id.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { threadWorking } from '../lib/thread-working.js';
  import { MERGE_METHODS, type MergeMethod, type PrInfo } from '../../shared/types.js';
  import { isBranchPr, plural, type ShipNext } from '../lib/ship-track.js';
  import NextStep from './NextStep.svelte';
  import DropdownMenu, { type DropdownItem } from './DropdownMenu.svelte';

  let { id, next, prInfo, tone, step, onlost }: {
    /** The checkout (shared/checkout-id.ts). */
    id: string;
    next: ShipNext;
    prInfo: PrInfo;
    tone: 'plain' | 'warning' | 'danger';
    /** The buttons of a step that isn't a PR action, with the merge beside
     *  them (next.canMerge). */
    step?: Snippet;
    /** A button here went as it was pressed: find the keyboard a place. */
    onlost: () => void;
  } = $props();

  let parts = $derived(parseCheckoutId(id));
  let sessionId = $derived(parts.threadId);

  let options = $derived(prStore.getActionOptions(id));
  $effect(() => {
    // Asked again when the PR's state changes (actionKey).
    void prInfo;
    void prStore.loadActionOptions(id);
  });

  let base = $derived(prInfo.baseRefName ?? 'the base branch');
  let chosenMethod = $state<MergeMethod | null>(null);
  let method = $derived(chosenMethod ?? prStore.mergeMethod(id, options?.methods));
  let rebaseUpdate = $state(false);
  let deleteBranch = $state(true);
  /** Asking before a merge: a plain one, or one that bypasses the rules,
   *  of the head commit shown when it opened. */
  let confirm = $state<null | { admin: boolean; headSha: string }>(null);
  /** What of what is here could be read for the confirm (prStore.readHere). */
  const ALL_READ = { commits: true, files: true };
  let here = $state<'reading' | typeof ALL_READ>(ALL_READ);
  let reads = 0;
  /** The action under way and what the last one came to, kept in prStore:
   *  the tab can close and open again while GitHub works. */
  let action = $derived(prStore.prActionBySession[id]);
  let busy = $derived(!!action?.busy);
  /** What the last one here came to. The ⋯ menu says its own. */
  let came = $derived(action?.from === 'next' ? action : null);
  /** Why the confirm didn't open, or closed by itself. */
  let error = $state<string | null>(null);
  let note = $state<string | null>(null);
  /** What `label`'s button says while it runs. */
  const doing = (label: string) => (action?.from === 'next' && action.busy?.label === label ? action.busy.doing : null);
  let working = $derived(threadWorking(sessionId));

  /** The base branch has a merge queue, and this merge goes through it (a
   *  bypass merges directly). */
  let queue = $derived(options?.mergeQueue === true);
  let queued = $derived(queue && !confirm?.admin);

  const LABEL: Record<MergeMethod, string> = { squash: 'Squash and merge', merge: 'Merge', rebase: 'Rebase and merge' };
  let methodDetail = $derived<Record<MergeMethod, string>>({
    squash: `One commit on ${base}`,
    merge: 'Keeps every commit, plus a merge commit',
    rebase: `Adds each commit to ${base} on its own`,
  });
  /** What the confirm says happens to the commits. */
  let mergeWords = $derived<Record<MergeMethod, string>>({
    squash: `Its commits become one on ${base}.`,
    merge: `Its commits join ${base} with a merge commit.`,
    rebase: `Its commits are added to ${base} one by one.`,
  });
  let mergeLabel = $derived(queued ? 'Add to merge queue' : LABEL[method]);

  /** The merge methods, those the repository turned off greyed. */
  function methodItems(onpick: (m: MergeMethod) => void, current: MergeMethod): DropdownItem[] {
    return MERGE_METHODS.map((m) => {
      const allowed = !options || options.methods.includes(m);
      return {
        label: LABEL[m],
        detail: allowed ? methodDetail[m] : 'Turned off for this repository',
        selected: m === current,
        disabled: !allowed,
        onclick: () => onpick(m),
      };
    });
  }

  /** The repository deletes merged branches itself: the box is ticked and
   *  can't be changed. Deleting is offered only where the account may, not
   *  while an open PR is based on the branch, and not through a merge queue
   *  (the PR merges later; a branch deleted now would close it). */
  let repoDeletes = $derived(options?.deleteBranchOnMerge === true);
  let canDelete = $derived(!queued && !repoDeletes && options?.canDeleteBranch !== false && (options?.stackedPrs ?? 0) === 0);
  let showDeleteBox = $derived(!queued && (repoDeletes || options?.canDeleteBranch !== false));

  /** Whether the next step's button can be offered here; otherwise Next
   *  opens the PR on GitHub. */
  let offered = $derived.by(() => {
    switch (next.action) {
      case 'merge': case 'mark-ready': case 'tidy': return true;
      case 'auto-merge': return options?.canEnableAutoMerge === true;
      case 'disable-auto-merge': return options?.canDisableAutoMerge !== false;
      case 'update-branch': return options?.canUpdateBranch !== false;
      default: return false;
    }
  });

  let closed = false;
  onDestroy(() => {
    closed = true;
    // Read, unless it's still running. An error stays, in the foot (PrFoot).
    if (!prStore.prActionBySession[id]?.error) prStore.clearPrAction(id, 'next');
  });

  async function act(label: string, doing: string, run: () => Promise<string | null | undefined | void>) {
    clearWords();
    if (await prStore.runPrAction(id, { from: 'next', label, doing, left: () => closed }, run)) confirm = null;
    if (!closed) onlost();
  }

  function clearWords() {
    error = null;
    note = null;
    prStore.clearPrAction(id, 'next');
  }

  let mergeButton = $state<HTMLElement | null>(null);
  let anywayButton = $state<HTMLElement | null>(null);
  let cancelButton = $state<HTMLElement | null>(null);

  // The button that asked goes when the confirm opens, and the focus with
  // it. Cancel takes it, so Enter pressed twice doesn't merge.
  $effect(() => {
    if (confirm) untrack(() => cancelButton)?.focus();
  });

  function cancel() {
    const admin = confirm?.admin;
    confirm = null;
    clearWords();
    void keepFocus(() => (admin ? anywayButton : mergeButton)).then(onlost);
  }

  function ask(admin: boolean) {
    clearWords();
    if (!prInfo.headSha) {
      error = 'The PR\'s head commit isn\'t known yet. Try again in a moment.';
      return;
    }
    confirm = { admin, headSha: prInfo.headSha };
    void readHere();
  }

  /** Something may have been committed since the last read, in a terminal say. */
  async function readHere() {
    const mine = ++reads;
    here = ALL_READ;
    if (!isBranchPr(prInfo, prStore.branchOf(id))) return;
    here = 'reading';
    const read = await prStore.readHere(id).catch(() => ({ commits: false, files: false }));
    if (mine === reads) here = read;
  }

  // The confirm is for what it showed. New commits close it (the merge
  // would be refused anyway); so does the merge no longer being the step.
  $effect(() => {
    const c = confirm;
    if (!c || busy) return;
    if (prInfo.headSha !== c.headSha) {
      confirm = null;
      note = 'New commits were pushed while this was open. Look at them, then merge again.';
    } else if (c.admin ? !bypassable : next.action !== 'merge' && !next.canMerge) {
      confirm = null;
    }
  });

  function merge() {
    const c = confirm;
    if (!c || here === 'reading') return;
    void act('Merge', queued ? 'Adding to the queue…' : 'Merging…', async () => {
      const result = await prStore.mergePr(id, { method, headSha: c.headSha, admin: c.admin, deleteBranch: canDelete && deleteBranch });
      return result.note;
    });
  }

  function updateBranch() {
    void act('Update branch', 'Updating…', async () => updateBranchNote(await prStore.updateBranch(id, rebaseUpdate)));
  }

  /** The sidebar asks first. */
  function deleteThread() {
    store.destroyRequest = sessionId;
  }

  let title = $derived(
    confirm?.admin ? `Bypass ${base}'s rules and merge #${prInfo.number}?`
      : confirm && queued ? `Add #${prInfo.number} to ${base}'s merge queue?`
      : confirm ? `${LABEL[method]} #${prInfo.number} into ${base}?`
      : next.headline,
  );
  let bypassable = $derived(!!next.skips?.length && options?.canMergeAsAdmin === true);
  let shortSha = $derived((confirm?.headSha ?? prInfo.headSha)?.slice(0, 7) ?? '');

  /** What the confirm says besides: the step it passes over, what is here
   *  that the merge leaves out, and what it has that isn't here. The last two
   *  only of a PR from the branch checked out. */
  let differs = $derived.by((): string[] => {
    const open = step && next.step !== 'push' ? [`Still open: ${next.headline.toLowerCase()}.`] : [];
    if (!isBranchPr(prInfo, prStore.branchOf(id))) return open;
    if (here === 'reading') return [...open, "Reading what is here that isn't in it…"];
    const sync = prStore.getSync(id);
    const files = here.files ? prStore.uncommittedIn(id) : null;
    const out = [
      files ? `${plural(files, 'file')} not committed` : '',
      here.commits && sync.ahead > 0 ? `${plural(sync.ahead, 'commit')} not pushed` : '',
    ].filter(Boolean).join(' and ');
    return [
      ...open,
      out ? `Not in it: ${out}.` : '',
      !here.commits ? "Couldn't read whether commits here are not pushed." : '',
      files === null ? "Couldn't read whether files here are not committed." : '',
      sync.unfetched ? "It has commits this thread doesn't." : sync.behind > 0 ? `It has ${plural(sync.behind, 'commit')} this thread doesn't.` : '',
    ].filter(Boolean);
  });
</script>

{#snippet deleteBox()}
  {#if showDeleteBox}
    <label class="flex items-center gap-2 text-foreground" title={repoDeletes ? 'This repository deletes merged branches itself' : (options?.stackedPrs ?? 0) > 0 ? 'Kept: an open PR is based on this branch' : 'Delete it on GitHub, if nothing else needs it. The thread keeps its own copy.'}>
      <Checkbox checked={repoDeletes || (canDelete && deleteBranch)} disabled={!canDelete} onCheckedChange={(v) => (deleteBranch = v === true)} />
      Delete the branch after merging
    </label>
  {/if}
{/snippet}

{#snippet mergeButtons(label: string, variant: 'default' | 'subtle')}
  <div class="flex items-center">
    <Button bind:ref={mergeButton} size="xs" {variant} {busy} data-region-focus={variant === 'default' ? '' : undefined} onclick={() => ask(false)}>{doing('Merge') ?? label}</Button>
    {#if !queued}
      <DropdownMenu
        label="Choose how to merge"
        items={methodItems((m) => (chosenMethod = m), method)}
        disabled={busy}
        variant={variant === 'default' ? 'default' : 'quiet'}
        size="icon-xs"
        class={variant === 'default' ? 'border-l border-primary-foreground/30' : 'border-l-0'}
      ><ChevronDown /></DropdownMenu>
    {/if}
  </div>
{/snippet}

{#snippet actions()}
  {#if confirm}
    <Button
      size="xs"
      variant={confirm.admin ? 'outline-destructive' : 'default'}
      {busy}
      disabled={here === 'reading'}
      onclick={merge}
    >{doing('Merge') ?? (confirm.admin ? 'Bypass and merge' : mergeLabel)}</Button>
    <Button bind:ref={cancelButton} size="xs" variant="subtle" disabled={busy} onclick={cancel}>Cancel</Button>
  {:else if step}
    {@render step()}
    {@render mergeButtons(queue ? 'Add to merge queue as it is…' : 'Merge as it is…', 'subtle')}
  {:else if !offered}
    <Button size="xs" variant="external" data-region-focus onclick={() => window.groveBench.openExternal(prInfo.url)}>Open on GitHub<ExternalLink class="size-3" /></Button>
  {:else if next.action === 'merge'}
    {@render mergeButtons(mergeLabel, 'default')}
  {:else if next.action === 'mark-ready'}
    <Button size="xs" {busy} data-region-focus onclick={() => act('Mark ready', 'Marking ready…', () => prStore.setDraft(id, false))}>{doing('Mark ready') ?? 'Mark ready for review'}</Button>
  {:else if next.action === 'auto-merge'}
    <div class="flex items-center">
      <Button size="xs" variant="subtle-primary" {busy} data-region-focus onclick={() => act('Turn on auto-merge', 'Turning on…', () => prStore.setAutoMerge(id, true, method))}>
        {doing('Turn on auto-merge')
          ?? (queue ? 'Add to the queue when ready' : `Turn on auto-merge (${method === 'merge' ? 'merge commit' : method})`)}
      </Button>
      {#if !queue}
        <DropdownMenu
          label="Choose how it merges"
          items={methodItems((m) => (chosenMethod = m), method)}
          disabled={busy}
          variant="subtle-primary"
          size="icon-xs"
          class="border-l-0"
        ><ChevronDown /></DropdownMenu>
      {/if}
    </div>
  {:else if next.action === 'disable-auto-merge'}
    <Button size="xs" variant="subtle" {busy} data-region-focus onclick={() => act('Turn off auto-merge', 'Turning off…', () => prStore.setAutoMerge(id, false))}>{doing('Turn off auto-merge') ?? 'Turn off'}</Button>
  {:else if next.action === 'update-branch'}
    <div class="flex items-center">
      <Button size="xs" {busy} data-region-focus onclick={updateBranch} title={`${rebaseUpdate ? `Rebase the branch onto ${base}` : `Merge ${base} into the branch`} on GitHub${working ? '' : ", then update the thread's copy"}`}>
        {doing('Update branch') ?? 'Update branch'}
      </Button>
      <DropdownMenu
        label="Choose how to update"
        items={[
          { label: `Merge ${base} in`, detail: 'Adds a merge commit', selected: !rebaseUpdate, onclick: () => (rebaseUpdate = false) },
          { label: `Rebase onto ${base}`, detail: 'Rewrites the branch\'s commits', selected: rebaseUpdate, onclick: () => (rebaseUpdate = true) },
        ]}
        disabled={busy}
        variant="default"
        size="icon-xs"
        class="border-l border-primary-foreground/30"
      ><ChevronDown /></DropdownMenu>
    </div>
  {:else if next.action === 'tidy'}
    {#if !parts.linkedRepo}
      <Button size="xs" data-region-focus onclick={() => threadActionsStore.finish(sessionId)} title="Close this thread and go to the next one that needs you. Open it again any time."><CheckIcon />Done</Button>
    {/if}
    {#if options?.canDeleteBranch && options.stackedPrs === 0 && !prStore.branchDeleted(id)}
      <Button size="xs" variant="subtle" {busy} data-region-focus onclick={() => act('Delete branch', 'Deleting…', async () => (await prStore.deletePrBranch(id)).note)}
        title="Delete {prInfo.headRefName ?? 'the branch'} on GitHub, if nothing else needs it">{doing('Delete branch') ?? 'Delete branch'}</Button>
    {/if}
    {#if !parts.linkedRepo}
      <Button size="xs" variant="quiet" onclick={deleteThread} title="Delete this thread and its worktree. It asks first, and says if anything isn't saved.">Delete thread…</Button>
    {/if}
  {/if}
  {#if bypassable && !confirm}
    <Button bind:ref={anywayButton} size="xs" variant="quiet" class="text-amber-500" {busy} onclick={() => ask(true)} title="You can bypass {base}'s rules{queue ? ' and its merge queue' : ''}: merge now, without what it requires">
      <ShieldIcon />Merge anyway…
    </Button>
  {/if}
{/snippet}

<NextStep {title} {actions} tone={confirm ? (confirm.admin ? 'danger' : 'plain') : tone}>
  {#if confirm?.admin}
    <p>This skips what {base} requires:</p>
    <ul class="list-disc pl-4">
      {#each next.skips ?? [] as skip (skip)}<li>{skip}</li>{/each}
    </ul>
    <p>GitHub records that you bypassed them. It {method === 'squash' ? 'squashes and merges' : method === 'rebase' ? 'rebases and merges' : 'merges'} only the commit you've seen{shortSha ? ` (${shortSha})` : ''}: if anyone pushes meanwhile, GitHub refuses.</p>
    {#if differs.length > 0}<p>{differs.join(' ')}</p>{/if}
    {@render deleteBox()}
  {:else if confirm && queued}
    <p>GitHub merges it when its turn comes, the way the queue is set up, as long as the branch is still at {shortSha}.</p>
    {#if differs.length > 0}<p>{differs.join(' ')}</p>{/if}
  {:else if confirm}
    <p>{mergeWords[method]} This can't be undone from here.</p>
    <p>It merges the branch as it is on GitHub, at {shortSha}. {differs.join(' ')}</p>
    {@render deleteBox()}
  {:else}
    {#if next.detail}<p>{next.detail}</p>{/if}
    {#if next.action === 'update-branch' && offered && working}
      <p>An agent is working in the thread, so its copy is left until you pull it.</p>
    {/if}
  {/if}
  {#if error ?? came?.error}<p class="text-red-400" role="alert">{error ?? came?.error}</p>{/if}
  {#if note ?? came?.note}<p role="status">{note ?? came?.note}</p>{/if}
</NextStep>
