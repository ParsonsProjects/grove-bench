<script lang="ts">
  /**
   * Publish a project that is only on this computer to GitHub: whose it is,
   * its name, and who can see it. Main makes the repository and pushes the
   * base branch (publish-project.ts). A push that fails is said in the Branch
   * tab, which offers it again.
   */
  import { onMount } from 'svelte';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import * as Select from '$lib/components/ui/select/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { prStore } from '../stores/pr.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { errorMessage } from '../../shared/error-message.js';
  import { MAX_DESCRIPTION, repoNameFor, repoNameProblem, type PublishChoices } from '../../shared/publish.js';

  let { id, onclose }: {
    /** The checkout (shared/checkout-id.ts) whose project it is. */
    id: string; onclose: () => void } = $props();

  /** The Branch tab it was opened from. The button that did is gone once it
   *  is published: the keyboard goes to the next step there instead. */
  const openedFrom = document.activeElement?.closest('[role="region"], section');
  const back = () => void keepFocus(
    () => openedFrom?.querySelector('[data-region-focus]:not(:disabled)'),
    () => openedFrom?.querySelector('button:not(:disabled)'),
  );

  // svelte-ignore state_referenced_locally
  const project = store.repoDisplayName(prStore.repoOf(id));

  let choices = $state<PublishChoices | null>(null);
  /** Why there is nothing to choose from: gh isn't signed in, no commits. */
  let unready = $state('');
  let owner = $state('');
  let name = $state(repoNameFor(project));
  let description = $state('');
  let visibility = $state('private');
  let publishing = $state(false);
  let nameInput = $state<HTMLElement | null>(null);
  let failed = $state('');

  let nameProblem = $derived(name ? repoNameProblem(name.trim()) : null);
  let ready = $derived(!!choices && !!owner && !repoNameProblem(name.trim()));

  async function load() {
    unready = '';
    try {
      const read = await window.groveBench.getPublishChoices(id);
      choices = read;
      owner = read.accounts[0] ?? '';
    } catch (e) {
      unready = errorMessage(e);
    }
  }
  onMount(load);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!ready || publishing) return;
    publishing = true;
    failed = '';
    try {
      await prStore.publish(id, { owner, name: name.trim(), private: visibility !== 'public', description });
      onclose();
    } catch (err) {
      failed = errorMessage(err);
    } finally {
      publishing = false;
    }
  }
</script>

<Dialog.Root open onOpenChange={(o) => { if (!o && !publishing) onclose(); }}>
  <!-- Open until GitHub answers: closed before, a failure would go unseen. -->
  <Dialog.Content
    showCloseButton={!publishing}
    escapeKeydownBehavior={publishing ? 'ignore' : 'close'}
    interactOutsideBehavior={publishing ? 'ignore' : 'close'}
    onOpenAutoFocus={(e: Event) => { e.preventDefault(); nameInput?.focus(); }}
    onCloseAutoFocus={back}
  >
    <Dialog.Header>
      <Dialog.Title>Publish to GitHub</Dialog.Title>
      <Dialog.Description>
        Makes a GitHub repository for {project} and pushes <span class="font-mono text-foreground">{choices?.base ?? 'its base branch'}</span> to it. Your threads' branches stay here until you push them.
      </Dialog.Description>
    </Dialog.Header>

    <form class="grid gap-4" onsubmit={submit}>
      <div class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3">
        <div class="space-y-1.5">
          <Label for="publish-owner">Owner</Label>
          <Select.Root type="single" bind:value={owner} disabled={!choices || publishing}>
            <Select.Trigger id="publish-owner" class="w-full">
              <span class="truncate">{owner || (unready ? 'None' : 'Reading…')}</span>
            </Select.Trigger>
            <Select.Content>
              {#each choices?.accounts ?? [] as account (account)}
                <Select.Item value={account} label={account} />
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
        <div class="space-y-1.5">
          <Label for="publish-name">Repository name</Label>
          <Input
            id="publish-name"
            bind:ref={nameInput}
            bind:value={name}
            disabled={publishing}
            spellcheck={false}
            autocomplete="off"
            aria-invalid={!!nameProblem}
            aria-describedby={nameProblem ? 'publish-name-problem' : undefined}
          />
        </div>
        {#if nameProblem}<p id="publish-name-problem" class="col-span-2 text-xs text-destructive">{nameProblem}</p>{/if}
      </div>
      <div class="space-y-1.5">
        <Label for="publish-description">Description (optional)</Label>
        <Input id="publish-description" bind:value={description} disabled={publishing} maxlength={MAX_DESCRIPTION} autocomplete="off" />
      </div>
      <div class="space-y-1.5">
        <Segmented.Root bind:value={visibility} disabled={publishing} aria-label="Who can see it">
          <Segmented.Item value="private">Private</Segmented.Item>
          <Segmented.Item value="public">Public</Segmented.Item>
        </Segmented.Root>
        <p class="text-xs {visibility === 'public' ? 'text-status-attention' : 'text-muted-foreground'}" data-testid="publish-who">
          {visibility === 'public'
            ? 'Anyone can see the code and every past commit, so check that none holds a password or key.'
            : 'Only people with access to it can see it.'}
        </p>
      </div>

      {#if unready}
        <Notice tone="warning">
          <p class="whitespace-pre-line">{unready}</p>
          {#snippet actions()}<Button size="xs" variant="subtle" onclick={load}>Try again</Button>{/snippet}
        </Notice>
      {/if}
      {#if publishing}<p class="text-xs text-muted-foreground" role="status">A large project can take a while. Git may open a window to sign in.</p>{/if}
      {#if failed}<Notice tone="danger"><p class="whitespace-pre-line">{failed}</p></Notice>{/if}

      <Dialog.Footer>
        <Button variant="secondary" onclick={onclose} disabled={publishing}>Cancel</Button>
        <Button type="submit" disabled={!ready} busy={publishing}>{publishing ? 'Publishing…' : 'Publish'}</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
