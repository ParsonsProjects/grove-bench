<script lang="ts">
  /**
   * One linked project in the PR tab (PrLinked): its name, the branch its
   * worktree has checked out, what isn't committed, pushed or on the
   * project's default branch yet, and its PR.
   */
  import type { LinkedProjectStatus } from '../../shared/types.js';
  import { store } from '../stores/sessions.svelte.js';
  import { linkedSync, prStateWord } from '../lib/linked-summary.js';
  import { plural } from '../lib/ship-track.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import ExternalLink from '@lucide/svelte/icons/external-link';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { linkedStore } from '../stores/linked.svelte.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { stripIpcErrorPrefix } from '$lib/mcp-errors.js';
  import { errorMessage } from '../../shared/error-message.js';

  let { sessionId, status: s }: { sessionId: string; status: LinkedProjectStatus } = $props();

  // ── Unlink (docs/linked-projects-plan.md) ──
  let confirmUnlink = $state(false);
  /** Read again as the dialog opens, so its warnings are current. */
  let checking = $state(false);
  let deleteBranch = $state(false);
  let unlinking = $state(false);
  let unlinkError = $state('');
  let isRunning = $derived(messageStore.getIsRunning(sessionId));

  async function askUnlink() {
    deleteBranch = false;
    unlinkError = '';
    confirmUnlink = true;
    checking = true;
    try {
      await linkedStore.refresh(sessionId);
    } finally {
      checking = false;
    }
  }

  async function unlink() {
    if (unlinking || isRunning) return;
    unlinking = true;
    unlinkError = '';
    try {
      await linkedStore.unlink(sessionId, s.repoPath, deleteBranch);
      confirmUnlink = false;
    } catch (e) {
      unlinkError = stripIpcErrorPrefix(errorMessage(e));
    } finally {
      unlinking = false;
    }
  }
  let name = $derived(store.repoDisplayName(s.repoPath));
  /** Named only when it isn't the thread's own branch name, the usual case. */
  let threadBranch = $derived(store.sessions.find((t) => t.id === sessionId)?.branch ?? '');
  let otherBranch = $derived(!s.branch || s.branch !== threadBranch);

  let facts = $derived([
    s.uncommitted === null ? "couldn't read its changes" : s.uncommitted === 0 ? 'nothing uncommitted' : `${plural(s.uncommitted, 'file')} not committed`,
    linkedSync(s),
    s.base && s.unmerged ? `${plural(s.unmerged, 'commit')} not on ${s.base}` : null,
  ].filter((f): f is string => f !== null));
  const PR_TONE = { merged: 'accent', closed: 'muted', draft: 'muted', open: 'neutral' } as const;
</script>

<div class="flex flex-col gap-1" data-testid="linked-project">
  <div class="flex min-w-0 items-center gap-2">
    <span class="truncate font-medium text-foreground" title={s.repoPath}>{name}</span>
    {#if otherBranch && !s.missing}<span class="truncate text-muted-foreground" data-testid="linked-branch">{s.branch ?? 'no branch'}</span>{/if}
    <span class="ml-auto flex shrink-0 items-center gap-1">
      <Button variant="quiet" size="2xs" disabled={s.missing} onclick={() => void window.groveBench.openSessionFolder(sessionId, s.repoPath)} title={s.path}>
        Open folder
      </Button>
      <Button variant="quiet-destructive" size="2xs" onclick={askUnlink} title="Stop this thread working in {name}: its worktree of {name} is removed">
        Unlink…
      </Button>
    </span>
  </div>
  {#if s.missing}
    <p class="text-status-attention">This thread's worktree of {name} is gone. The next start-up tidy drops it.</p>
  {:else}
    <p class="text-muted-foreground" data-testid="linked-changes">{facts.join(' · ')}</p>
    {#if s.pr}
      {@const word = prStateWord(s.pr)}
      <div class="flex min-w-0 items-center gap-2">
        <span class="shrink-0 text-foreground">#{s.pr.number}</span>
        {#if s.pr.title}<span class="truncate text-foreground" title={s.pr.title}>{s.pr.title}</span>{/if}
        <Badge tone={PR_TONE[word]} class="shrink-0">{word}</Badge>
        <Button
          variant="external"
          size="icon-2xs"
          class="ml-auto shrink-0"
          onclick={() => window.groveBench.openExternal(s.pr!.url)}
          title="Open #{s.pr.number} on GitHub"
          aria-label="Open #{s.pr.number} on GitHub"
        >
          <ExternalLink />
        </Button>
      </div>
    {/if}
  {/if}
</div>

{#if confirmUnlink}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o && !unlinking) confirmUnlink = false; }}>
    <Dialog.Content class="max-w-sm">
      <Dialog.Header>
        <Dialog.Title>Stop working in {name}?</Dialog.Title>
        <Dialog.Description>
          This removes the thread's worktree of {name}. The project's own folder isn't touched. The agent restarts on
          this thread to drop the folder, and keeps the conversation.
        </Dialog.Description>
      </Dialog.Header>
      {#if !checking}
        {#if !s.missing && s.uncommitted === null}
          <p class="text-xs text-amber-500 mt-1" role="alert">
            Couldn't check the worktree for uncommitted changes. Any it has will be lost.
          </p>
        {:else if s.uncommitted}
          <p class="text-xs text-amber-500 mt-1" role="alert" data-testid="unlink-uncommitted">
            {s.uncommitted} {s.uncommitted === 1 ? 'file has' : 'files have'} uncommitted changes there that will be lost.
          </p>
        {/if}
      {/if}
      <label class="flex items-center gap-2 text-sm text-muted-foreground mt-2 cursor-pointer">
        <Checkbox bind:checked={deleteBranch} disabled={unlinking} />
        Also delete the branch in {name}, if this thread made it
      </label>
      {#if deleteBranch && !checking && s.unmerged && s.base}
        <p class="text-xs text-amber-500 mt-1" role="alert">
          {s.unmerged} {s.unmerged === 1 ? 'commit' : 'commits'} on {s.branch ?? 'its branch'}
          {s.unmerged === 1 ? "isn't" : "aren't"} on {s.base} yet. Unless you've pushed {s.unmerged === 1 ? 'it' : 'them'},
          deleting the branch can lose {s.unmerged === 1 ? 'it' : 'them'}.
        </p>
      {/if}
      {#if isRunning}
        <p class="text-xs text-amber-500 mt-1" role="alert">Unlink it once the agent finishes this turn.</p>
      {/if}
      {#if unlinkError}
        <p class="text-xs text-destructive mt-1" role="alert">{unlinkError}</p>
      {/if}
      <Dialog.Footer>
        <Button variant="secondary" onclick={() => (confirmUnlink = false)} disabled={unlinking}>Cancel</Button>
        <Button variant="destructive" onclick={unlink} disabled={checking || unlinking || isRunning}>
          {unlinking ? 'Unlinking…' : checking ? 'Checking…' : 'Unlink'}
        </Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}
