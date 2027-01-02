<script lang="ts">
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { canRewindThread } from '../lib/agent-commands.js';
  import { AGENTS_STOP, FILES_REPLACED, linkedStay, othersGoToo, startsAfresh } from '../lib/rewind-text.js';
  import { otherThreadsHere } from '../lib/folder-sharers.js';
  import { agentsInBackground } from '../lib/thread-working.js';
  import ReopenFollowUps from './ReopenFollowUps.svelte';
  import { endedSince, reopenFollowUps } from '../lib/rewind-follow-ups.js';
  import { errorMessage } from '../../shared/error-message.js';

  let { sessionId }: { sessionId: string } = $props();

  let open = $derived(messageStore.rewindDialogOpen[sessionId] ?? false);
  let rewinding = $state(false);
  let error = $state('');
  let selectedId = $state<string | null>(null);
  let diffPreview = $state<string | null>(null);
  /** Why the preview couldn't be read. */
  let previewError = $state<string | null>(null);
  let loadingDiff = $state(false);
  let conversationOnly = $state(false);

  /** Files don't go back unseen: with no preview, only the thread can. */
  let filesUnseen = $derived(previewError !== null && !conversationOnly);
  let previewPending = $derived(loadingDiff && !conversationOnly);

  let rewindPoints = $derived(messageStore.getRewindPoints(sessionId));
  let target = $derived(messageStore.getRewindDialogTarget(sessionId));
  /** A conversation in a folder without git has no checkpoints, so only the
   *  conversation can be rewound; its files stay as they are. */
  let noGit = $derived(!!store.sessions.find((s) => s.id === sessionId)?.noGit);
  /** Linked projects' worktrees aren't checkpointed: their files stay. */
  let linkedNames = $derived((store.sessions.find((s) => s.id === sessionId)?.linkedRepos ?? []).map((r) => store.nameInThread(sessionId, r)));
  /** An agent that can't forget part of a thread starts afresh after a rewind. */
  let canForget = $derived(canRewindThread(sessionId));
  let agentName = $derived(agentsStore.get(store.sessions.find((s) => s.id === sessionId)?.agentType)?.displayName ?? 'The agent');

  /** Follow-ups whose work goes when the files go back. */
  let undone = $derived(noGit || conversationOnly || !selectedId ? [] : endedSince(sessionId, rewindPoints.find((p) => p.uuid === selectedId)?.sentAt));
  let reopen = $state(true);

  /** The other threads in this folder, whose changes go back too. */
  let others = $state<string[]>([]);
  $effect(() => {
    others = [];
    if (!open || noGit) return;
    let current = true;
    void otherThreadsHere(sessionId).then((names) => { if (current) others = names; });
    return () => { current = false; };
  });

  // Opened from a message in the Activity thread: preselect it and load its
  // preview so the user only has to confirm. Runs once per open; a manual
  // selection afterwards is left alone.
  $effect(() => {
    if (!open || !target) return;
    if (selectedId !== null) return;
    if (!rewindPoints.some((p) => p.uuid === target)) return;
    void handleSelect(target);
  });

  function handleOpenChange(value: boolean) {
    if (!value && !rewinding) {
      messageStore.closeRewindDialog(sessionId);
      selectedId = null;
      diffPreview = null;
      previewError = null;
      conversationOnly = false;
      reopen = true;
      error = '';
    }
  }

  async function handleSelect(uuid: string) {
    selectedId = uuid;
    diffPreview = null;
    previewError = null;
    if (noGit) return;
    loadingDiff = true;
    let preview: string | null = null;
    let failure: string | null = null;
    try {
      preview = await window.groveBench.getCheckpointDiff(sessionId, uuid);
    } catch (e) {
      failure = errorMessage(e, 'no reason given');
    }
    // A message picked since: its own preview is on the way.
    if (selectedId !== uuid) return;
    diffPreview = preview;
    previewError = failure;
    loadingDiff = false;
  }

  async function handleRewind() {
    if (!selectedId) return;
    rewinding = true;
    error = '';
    const toReopen = reopen ? undone : [];
    try {
      await messageStore.executeRewind(sessionId, selectedId, { conversationOnly: noGit || conversationOnly });
      messageStore.closeRewindDialog(sessionId);
      selectedId = null;
      diffPreview = null;
      previewError = null;
      conversationOnly = false;
      reopen = true;
      void reopenFollowUps(toReopen);
    } catch (e) {
      error = errorMessage(e, 'Rewind failed');
    } finally {
      rewinding = false;
    }
  }

  function truncate(text: string, max = 80): string {
    if (text.length <= max) return text;
    return text.slice(0, max) + '…';
  }
</script>

<Dialog.Root {open} onOpenChange={handleOpenChange}>
  <!-- Open until the rewind answers: closed before, a failure would go unseen. -->
  <Dialog.Content
    class="max-w-lg"
    showCloseButton={!rewinding}
    escapeKeydownBehavior={rewinding ? 'ignore' : 'close'}
    interactOutsideBehavior={rewinding ? 'ignore' : 'close'}
  >
    <Dialog.Header>
      <Dialog.Title>Rewind to Checkpoint</Dialog.Title>
      <Dialog.Description>
        {#if noGit}
          Select a message to rewind the thread to. This thread runs without git, so files on disk stay as
          they are: the agent's edits after that point are not undone.
        {:else}
          {#if conversationOnly}
            Select a message to rewind to. It and the turns after it leave the thread; files stay as they are.
          {:else}
            Select a message to rewind to. Files go back to how they were before it: {FILES_REPLACED}.
            <span class="text-muted-foreground text-xs block mt-1">
              Tick Thread only to keep the files as they are.
            </span>
          {/if}
        {/if}
        {#if linkedNames.length > 0 && !noGit && !conversationOnly}
          <span class="text-muted-foreground text-xs block mt-1" data-testid="rewind-linked-stay">
            {linkedStay(linkedNames)}
          </span>
        {/if}
        {#if others.length > 0 && !noGit && !conversationOnly}
          <span class="text-foreground text-xs block mt-1" data-testid="rewind-others">
            {othersGoToo(others)}
          </span>
        {/if}
        {#if agentsInBackground(sessionId)}
          <span class="text-foreground text-xs block mt-1" data-testid="rewind-stops-agents">
            {AGENTS_STOP}
          </span>
        {/if}
        {#if !canForget}
          <span class="text-muted-foreground text-xs block mt-1" data-testid="rewind-starts-afresh">
            {startsAfresh(agentName)}
          </span>
        {/if}
      </Dialog.Description>
    </Dialog.Header>

    {#if rewindPoints.length === 0}
      <div class="py-6 text-center text-muted-foreground text-sm">
        No checkpoints available yet. Send a message to create one.
      </div>
    {:else}
      <div class="max-h-64 overflow-y-auto -mx-1 px-1 space-y-1">
        {#each rewindPoints as point, i (point.index)}
          <button
            class="w-full text-left px-3 py-2 text-sm transition-colors
              {selectedId === point.uuid
                ? 'bg-accent text-accent-foreground'
                : 'hover:bg-muted'}"
            aria-pressed={selectedId === point.uuid}
            onclick={() => handleSelect(point.uuid)}
          >
            <span class="text-muted-foreground mr-2 font-mono text-xs">
              #{rewindPoints.length - i}
            </span>
            {truncate(point.text)}
          </button>
        {/each}
      </div>

      {#if selectedId && filesUnseen}
        <Notice tone="danger" class="mt-3">
          <p>Couldn't show what this would change in your files: {previewError}</p>
          <p class="mt-1">
            <Button variant="link" size="inline" onclick={() => selectedId && handleSelect(selectedId)}>Try again</Button>,
            or tick Thread only to keep your files as they are.
          </p>
        </Notice>
      {:else if selectedId && (loadingDiff || diffPreview)}
        <div class="mt-3 border p-2 text-xs font-mono bg-muted/50 max-h-32 overflow-y-auto">
          {#if loadingDiff}
            <span class="text-muted-foreground">Loading diff preview…</span>
          {:else if diffPreview}
            <pre class="whitespace-pre-wrap">{diffPreview}</pre>
          {/if}
        </div>
      {/if}
    {/if}

    {#if error}
      <div class="text-destructive text-sm mt-2">{error}</div>
    {/if}

    {#if !noGit}
      <div class="flex items-center gap-2 mt-2">
        <Checkbox bind:checked={conversationOnly} id="conversation-only" />
        <label for="conversation-only" class="text-sm text-muted-foreground cursor-pointer select-none">
          Thread only (keep file changes on disk)
        </label>
      </div>
    {/if}

    <ReopenFollowUps followUps={undone} bind:checked={reopen} />

    <Dialog.Footer>
      <Button variant="subtle" busy={rewinding} onclick={() => handleOpenChange(false)}>
        Cancel
      </Button>
      <Button
        variant="destructive"
        busy={rewinding}
        disabled={!selectedId || filesUnseen || previewPending}
        onclick={handleRewind}
      >
        {rewinding ? 'Rewinding…' : 'Rewind'}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
