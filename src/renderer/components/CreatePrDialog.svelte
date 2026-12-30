<script lang="ts">
  import { onMount } from 'svelte';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { Checkbox } from '$lib/components/ui/checkbox/index.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { resolveBaseBranch } from '../lib/base-branch.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { errorMessage } from '../../shared/error-message.js';

  let { id, onclose }: {
    /** The checkout (shared/checkout-id.ts). */
    id: string; onclose: () => void } = $props();

  /** The Branch tab it was opened from. Once there is a PR, the button that
   *  opened it is gone: the keyboard goes to the tab's next step instead. */
  const openedFrom = document.activeElement?.closest('[role="region"], section');
  const backToTab = () => void keepFocus(
    () => openedFrom?.querySelector('[data-region-focus]:not(:disabled)'),
    () => openedFrom?.querySelector('button:not(:disabled)'),
  );

  let open = $state(true);
  let title = $state('');
  let body = $state('');
  let base = $state('');
  /** Detected default branch, kept as the fallback if the user clears the field. */
  let resolvedBase = $state('');
  let draft = $state(false);
  let creating = $state(false);
  let dialogError = $state('');
  let prefilled = $state(false);

  let branch = $derived(prStore.branchOf(id));

  /** "feature/add-user-auth" → "Add user auth" */
  function humanizeBranch(branch: string): string {
    const leaf = branch.split('/').pop() ?? branch;
    const words = leaf.replace(/[-_]+/g, ' ').trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : branch;
  }

  async function prefillFromCommits() {
    try {
      // Commits it can't list (an error, such as no base) leave the list
      // empty: the title comes from the branch name.
      const { commits } = await window.groveBench.getBranchCommits(id, base, { asPr: true });
      if (title.trim() || body.trim()) return; // user already typed something
      if (commits.length === 1) {
        title = commits[0].subject;
        body = commits[0].body;
      } else if (commits.length > 1) {
        title = humanizeBranch(branch);
        // git log is newest-first; bullets read better in commit order
        body = [...commits].reverse().map((c) => `- ${c.subject}`).join('\n');
      } else {
        title = humanizeBranch(branch);
      }
      prefilled = true;
    } catch {
      // prefill is best-effort
    }
  }

  onMount(async () => {
    resolvedBase = await resolveBaseBranch(prStore.repoOf(id));
    base = resolvedBase;
    await prefillFromCommits();
  });

  async function handleCreate() {
    if (!title.trim() || creating) return;
    creating = true;
    dialogError = '';
    try {
      const pr = await prStore.createPr(id, {
        title: title.trim(),
        body,
        base: base.trim() || resolvedBase || 'main',
        draft,
      });
      open = false;
      onclose();
      void window.groveBench.openExternal(pr.url);
    } catch (e) {
      dialogError = errorMessage(e);
    } finally {
      creating = false;
    }
  }

  function handleOpenChange(isOpen: boolean) {
    if (!isOpen && !creating) {
      open = false;
      onclose();
    }
  }
</script>

<Dialog.Root bind:open onOpenChange={handleOpenChange}>
  <!-- Open until GitHub answers: closed before, a failure would go unseen. -->
  <Dialog.Content
    class="max-w-lg"
    showCloseButton={!creating}
    escapeKeydownBehavior={creating ? 'ignore' : 'close'}
    interactOutsideBehavior={creating ? 'ignore' : 'close'}
    onCloseAutoFocus={backToTab}
  >
    <Dialog.Header>
      <Dialog.Title>Create Pull Request</Dialog.Title>
      <Dialog.Description>
        Push <span class="font-mono text-foreground">{branch}</span> and open a PR on GitHub.
      </Dialog.Description>
    </Dialog.Header>

    <div class="flex flex-col gap-3 mt-4">
      <div>
        <Label for="pr-title" class="mb-1 block">Title</Label>
        <Input
          id="pr-title"
          type="text"
          bind:value={title}
          placeholder="Summary of the changes"
          autofocus
        />
      </div>

      <div>
        <Label for="pr-body" class="mb-1 block">Description</Label>
        <textarea
          id="pr-body"
          bind:value={body}
          rows="6"
          placeholder="What changed and why…"
          class="w-full text-sm bg-background border border-input px-3 py-2 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring resize-y"
        ></textarea>
        {#if prefilled}
          <p class="text-micro text-muted-foreground mt-1">Pre-filled from the branch's commits.</p>
        {/if}
      </div>

      <div class="flex items-end gap-3">
        <div class="flex-1">
          <Label for="pr-base" class="mb-1 block">Base Branch</Label>
          <Input id="pr-base" type="text" bind:value={base} placeholder={resolvedBase || 'main'} />
        </div>
        <label class="flex items-center gap-2 pb-2 text-sm text-muted-foreground cursor-pointer">
          <Checkbox bind:checked={draft} />
          Draft
        </label>
      </div>

      {#if dialogError}
        <Notice tone="danger">
          <p class="whitespace-pre-wrap">{dialogError}</p>
        </Notice>
      {/if}

      <Dialog.Footer>
        <Button variant="secondary" onclick={() => { open = false; onclose(); }} disabled={creating}>
          Cancel
        </Button>
        <Button onclick={handleCreate} disabled={!title.trim()} busy={creating}>
          {#if creating}
            <span class="inline-flex items-center gap-1.5">
              <Pulse motion="spin" size="sm" tone="current" />
              Creating…
            </span>
          {:else}
            {draft ? 'Create Draft PR' : 'Create PR'}
          {/if}
        </Button>
      </Dialog.Footer>
    </div>
  </Dialog.Content>
</Dialog.Root>
