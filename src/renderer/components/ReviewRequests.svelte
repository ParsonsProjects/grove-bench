<script lang="ts">
  /**
   * Waiting for my review, under the sidebar's views: open PRs that ask you
   * (or a team you're on) for a review and have no thread yet
   * (stores/reviewRequests.svelte.ts). Review opens the New thread draft on
   * the PR's branch with a review prompt to look over and send. A PR whose
   * branch a closed thread holds offers that thread instead, and one checked
   * out elsewhere says where (lib/review-requests.ts). Hidden while there
   * are none.
   */
  import { store } from '../stores/sessions.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { reviewRequestsStore } from '../stores/reviewRequests.svelte.js';
  import { focusMessageBox } from '../lib/return-focus.js';
  import { getRepoColor } from '../lib/repo-colors.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import RefreshIcon from '@lucide/svelte/icons/refresh-cw';
  import type { OpenPrSummary } from '../../shared/types.js';
  import { reviewRequestGroups, type ReviewHold } from '../lib/review-requests.js';

  let groups = $derived(reviewRequestGroups(
    reviewRequestsStore.byRepo,
    store.repos,
    store.sessions.map((s) => ({ id: s.id, repoPath: s.repoPath, branch: s.branch, direct: s.direct, open: store.isOpenTab(s) })),
  ));
  let count = $derived(groups.reduce((n, g) => n + g.rows.length, 0));
  let forks = $derived(groups.reduce((n, g) => n + g.forks, 0));
  let folded = $derived(reviewRequestsStore.folded);
  /** Why the last Review didn't open a draft. */
  let notice = $state('');

  function review(repoPath: string, pr: OpenPrSummary) {
    notice = draftStore.openReview(repoPath, pr)
      ? ''
      : "You're already writing a new thread. Send or discard it, then start this review.";
  }

  /** A closed thread on the PR's branch: opening it resumes it, as
   *  clicking it in the list does. */
  function openThread(sessionId: string) {
    notice = '';
    store.activeSessionId = sessionId;
    store.clearNeedsAttention(sessionId);
    // Its line goes from here once the thread is open.
    focusMessageBox(sessionId);
  }

  function holdText(hold: Exclude<ReviewHold, { kind: 'thread' }>): string {
    return hold.projectFolder ? 'checked out in the project folder' : `checked out at ${hold.at}`;
  }

  function openOnGitHub(pr: OpenPrSummary) {
    if (pr.url) void window.groveBench.openExternal(pr.url);
  }
</script>

{#if count > 0 || forks > 0}
  <section class="mt-3" aria-label="Waiting for my review" data-review-requests>
    <div class="flex items-center justify-between group px-1 py-1">
      <button
        type="button"
        onclick={() => reviewRequestsStore.toggleFold()}
        aria-expanded={!folded}
        class="flex items-center gap-1.5 min-w-0 flex-1 text-left hover:text-foreground transition-colors"
        title={folded ? 'Expand Waiting for my review' : 'Collapse Waiting for my review'}
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0 text-muted-foreground transition-transform" style={folded ? 'transform: rotate(-90deg)' : ''} aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        <span class="text-xs font-medium text-muted-foreground truncate">Waiting for my review</span>
        {#if count}<span class="text-xs text-muted-foreground shrink-0">{count}</span>{/if}
      </button>
      <Button
        variant="quiet"
        size="icon-2xs"
        onclick={() => void reviewRequestsStore.refresh()}
        busy={reviewRequestsStore.busy}
        class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 {reviewRequestsStore.busy ? 'opacity-100' : ''}"
        title="Look again for pull requests that ask you for a review"
        aria-label="Refresh Waiting for my review"
      >
        {#if reviewRequestsStore.busy}<Pulse size="sm" motion="spin" />{:else}<RefreshIcon class="size-3" />{/if}
      </Button>
    </div>
    {#if !folded}
      {#each groups as g (g.repoPath)}
        {#if store.repos.length > 1 && g.rows.length > 0}
          {@const color = getRepoColor(store.repos, g.repoPath, settingsStore.current.repoColors)}
          <div class="flex items-center gap-1.5 pl-4 pr-1 pt-1 text-caption text-muted-foreground min-w-0" data-review-project={g.repoPath}>
            <span class="w-2 h-2 shrink-0" style="background-color: {color}"></span>
            <span dir="auto" class="truncate" title={g.repoPath}>{store.repoDisplayName(g.repoPath)}</span>
          </div>
        {/if}
        {#each g.rows as { pr, hold } (pr.number)}
          <div class="flex items-center gap-2 pl-4 pr-1 py-1 hover:bg-sidebar-accent/50" data-review-request={pr.number}>
            <div class="min-w-0 flex-1">
              <span dir="auto" class="block text-sm truncate" title="#{pr.number} {pr.title}">
                {#if pr.url}
                  <button type="button" class="text-muted-foreground hover:text-link hover:underline" onclick={() => openOnGitHub(pr)} title="Open #{pr.number} on GitHub">#{pr.number}</button>
                {:else}
                  <span class="text-muted-foreground">#{pr.number}</span>
                {/if}
                {pr.title}
              </span>
              <span class="block text-caption text-muted-foreground truncate" title={hold?.kind === 'checkedOut' ? hold.at : undefined}>
                {pr.author || 'unknown author'}{pr.isDraft ? ' · draft' : ''}{#if hold?.kind === 'checkedOut'} · {holdText(hold)}{/if}
              </span>
            </div>
            {#if hold?.kind === 'thread'}
              <Button
                variant="subtle"
                size="2xs"
                class="shrink-0"
                onclick={() => openThread(hold.sessionId)}
                title="A closed thread is on {pr.headRefName}. Open it to carry on there."
                aria-label="Open the thread for #{pr.number}"
              >Open thread</Button>
            {:else if !hold}
              <Button
                variant="subtle"
                size="2xs"
                class="shrink-0"
                onclick={() => review(g.repoPath, pr)}
                title="Start a thread on {pr.headRefName} to review it. You can edit the first message before sending."
                aria-label="Review #{pr.number}"
              >Review</Button>
            {/if}
          </div>
        {/each}
      {/each}
      {#if forks > 0}
        <p class="pl-4 pr-1 pt-1 text-caption text-muted-foreground">
          {forks === 1 ? '1 pull request from a fork is' : `${forks} pull requests from forks are`} not listed yet: Grove Bench can't open a fork's branch.
        </p>
      {/if}
      {#if notice}
        <Notice tone="warning" class="mt-1 break-words">{notice}</Notice>
      {/if}
    {/if}
  </section>
{/if}
