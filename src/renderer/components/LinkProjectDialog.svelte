<script lang="ts">
  /**
   * Add a project to a thread (docs/linked-projects-plan.md): pick a git
   * project the open thread also works in from now on. Main makes a
   * worktree of it on the thread's branch name and restarts the agent on
   * the same conversation to take the folder, so it is refused mid-turn.
   * It can be closed while the project is added, which carries on.
   * Opened from the projects in the thread's header and the thread row's
   * menu (linkedStore.openLinkDialog); mounted in App.
   */
  import { onDestroy } from 'svelte';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { menuItem } from '$lib/components/ui/menu/index.js';
  import { store } from '../stores/sessions.svelte.js';
  import { linkedStore } from '../stores/linked.svelte.js';
  import { messageStore } from '../stores/messages.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { backgroundShells, describeShells } from '../lib/background-shells.js';
  import { stripIpcErrorPrefix } from '$lib/mcp-errors.js';
  import { focusWhenDone, keepFocus } from '../lib/return-focus.js';
  import { errorMessage } from '../../shared/error-message.js';

  let { sessionId }: { sessionId: string } = $props();

  let thread = $derived(store.sessions.find((s) => s.id === sessionId));
  let options = $derived(linkedStore.linkableFor(sessionId));
  const nameOf = (repo: string) => store.repoDisplayName(repo, thread && [thread.repoPath, ...(thread.linkedRepos ?? []), ...options]);
  let chosen = $state<string | null>(null);
  let linkingRepo = $derived(linkedStore.linkingIn(sessionId));
  let linking = $derived(linkingRepo !== null);
  /** The only one there is needs no picking. */
  let picked = $derived(linkingRepo ?? (chosen !== null && options.includes(chosen) ? chosen : options.length === 1 ? options[0] : null));
  let error = $state('');
  /** Main's word on something that didn't stop the link (the install). */
  let warning = $state('');
  let linkedName = $state('');

  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  let agent = $derived(agentsStore.get(thread?.agentType));
  /** Claude Code's adapter is the one known to take folders outside the
   *  project; another agent may not say it can until it starts. */
  let mayNotTakeFolders = $derived(!!agent && agent.capabilities.additionalDirectoryInstructions !== true);
  let shells = $derived(thread ? describeShells(backgroundShells(thread)) : null);

  function close() {
    linkedStore.linkDialogFor = null;
  }

  let closed = false;
  onDestroy(() => { closed = true; });

  let closeButton = $state<HTMLElement | null>(null);

  /** The arrow keys, Home and End pick, as in any list of one choice. */
  function moveInList(e: KeyboardEvent & { currentTarget: HTMLElement }) {
    if (linking || e.ctrlKey || e.altKey || e.metaKey) return;
    const at = options.findIndex((repo) => repo === picked);
    const to = e.key === 'ArrowDown' ? Math.min(at + 1, options.length - 1)
      : e.key === 'ArrowUp' ? Math.max(at - 1, 0)
      : e.key === 'Home' ? 0
      : e.key === 'End' ? options.length - 1
      : -1;
    if (to < 0) return;
    e.preventDefault();
    chosen = options[to];
    e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')[to]?.focus();
  }

  async function link() {
    if (!picked || linking || isRunning) return;
    error = '';
    const focus = focusWhenDone();
    const name = nameOf(picked);
    try {
      const said = await linkedStore.link(sessionId, picked);
      if (closed) {
        if (said) store.setError(`The thread now works in ${name}, but: ${said}`);
      } else if (said) {
        // Stays open to say it, with Close.
        linkedName = name;
        warning = said;
        void focus(() => closeButton); // Add has gone
      } else {
        close();
      }
    } catch (e) {
      const why = stripIpcErrorPrefix(errorMessage(e));
      // A thread deleted meanwhile took the project with it.
      if (closed && !store.sessions.some((s) => s.id === sessionId)) return;
      if (closed) store.setError(`Couldn't add ${name} to the thread: ${why}`);
      else error = why;
    }
  }
</script>

<Dialog.Root open={true} onOpenChange={(o) => { if (!o) close(); }}>
  <!-- Opened from a menu or popup that has closed since: with nothing to go
       back to, the keyboard goes to the message box. -->
  <Dialog.Content class="max-w-md" onCloseAutoFocus={() => void keepFocus()}>
    <Dialog.Header>
      <Dialog.Title>Add a project to this thread</Dialog.Title>
      <Dialog.Description>
        The agent gets a worktree of the project you pick, on the branch name <span class="text-foreground font-medium">{thread?.branch ?? ''}</span>.
        Edits to the project's own folder are refused.
      </Dialog.Description>
    </Dialog.Header>

    {#if warning}
      <Notice tone="warning" class="px-2 py-1.5" data-testid="link-warning">
        <p>The thread now works in {linkedName}, but: {warning}</p>
      </Notice>
      <Dialog.Footer>
        <Button bind:ref={closeButton} variant="secondary" onclick={close}>Close</Button>
      </Dialog.Footer>
    {:else}
      {#if options.length === 0}
        <p class="text-sm text-muted-foreground">There's no other git project to add. Open one in Grove Bench first.</p>
      {:else}
        <div class="flex flex-col max-h-56 overflow-y-auto border border-border" role="listbox" aria-label="Projects" tabindex="-1" onkeydown={moveInList}>
          {#each options as repo, i (repo)}
            <button
              type="button"
              role="option"
              aria-selected={picked === repo}
              tabindex={picked === repo || (!picked && i === 0) ? 0 : -1}
              onclick={() => (chosen = repo)}
              class={menuItem({ selected: picked === repo })}
              title={repo}
              disabled={linking}
            >
              <span class="truncate">{nameOf(repo)}</span>
            </button>
          {/each}
        </div>
      {/if}

      <ul class="text-xs text-muted-foreground space-y-1 mt-1">
        <li data-testid="link-restart-note">
          The agent restarts to take the new folder, and keeps the conversation{#if shells}. The {shells.summary} it left running may stop{/if}.
        </li>
        {#if mayNotTakeFolders}
          <li>{agent?.displayName ?? 'This agent'} is told where the worktree is, but may not be able to edit there.</li>
        {/if}
      </ul>

      {#if linking}
        <p class="text-xs text-muted-foreground" role="status" data-testid="link-carries-on">Making the worktree and setting it up. This can take a few minutes, and carries on if you close this.</p>
      {:else if isRunning}
        <p class="text-xs text-amber-500" role="alert" data-testid="link-mid-turn">Add it once the agent finishes this turn.</p>
      {/if}
      {#if error}
        <p class="text-xs text-destructive" role="alert">{error}</p>
      {/if}

      <Dialog.Footer>
        <Button variant="secondary" onclick={close}>{linking ? 'Close' : 'Cancel'}</Button>
        <Button onclick={link} busy={linking} disabled={!picked || isRunning} class="disabled:cursor-not-allowed">
          {linking ? 'Adding…' : 'Add'}
        </Button>
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>
