<script lang="ts">
  /**
   * The group name dialog: a new group, or a new name for one. Mounted once,
   * in the sidebar; the thread menu, the view menu and a group heading's
   * menu open it through groupStore.nameRequest.
   */
  import { untrack } from 'svelte';
  import { store } from '../stores/sessions.svelte.js';
  import { groupStore, groupName, type GroupNameRequest } from '../stores/groups.svelte.js';
  import { draftStore } from '../stores/draft.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';

  let nameValue = $state('');

  function initialName(req: GroupNameRequest): string {
    if (req.kind === 'rename') return groupStore.get(req.groupId)?.name ?? '';
    const session = req.sessionId ? store.sessions.find((s) => s.id === req.sessionId) : null;
    return session?.displayName ?? '';
  }

  // Fill the field each time the dialog opens.
  $effect(() => {
    const req = groupStore.nameRequest;
    if (req) nameValue = untrack(() => initialName(req));
  });

  function confirmName() {
    const req = groupStore.nameRequest;
    if (!req) return;
    groupStore.nameRequest = null;
    if (req.kind === 'rename') {
      groupStore.rename(req.groupId, nameValue);
      return;
    }
    if (req.sessionId) {
      groupStore.create(nameValue, [req.sessionId]);
    } else {
      // From the header: the group is made when its first conversation
      // starts, so a draft that is discarded leaves no empty group.
      draftStore.open('', { group: { newGroupName: groupName(nameValue) } });
    }
  }

  function handleNameKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') { e.preventDefault(); confirmName(); }
  }
</script>

{#if groupStore.nameRequest}
  {@const renaming = groupStore.nameRequest.kind === 'rename'}
  <Dialog.Root open={true} onOpenChange={(o) => { if (!o) groupStore.nameRequest = null; }}>
    <Dialog.Content class="max-w-xs">
      <Dialog.Header>
        <Dialog.Title>{renaming ? 'Rename Group' : 'New Group'}</Dialog.Title>
        {#if !renaming}
          <Dialog.Description>
            Threads in different projects that belong to one piece of work. Each one keeps its own project and agent.
          </Dialog.Description>
        {/if}
      </Dialog.Header>
      <!-- svelte-ignore a11y_autofocus -->
      <input
        type="text"
        bind:value={nameValue}
        onkeydown={handleNameKeydown}
        placeholder="e.g. Billing"
        aria-label="Group name"
        class="w-full text-sm bg-card border border-border px-2 py-1.5 text-foreground focus:outline-none focus:border-primary"
        autofocus
      />
      <Dialog.Footer>
        <Button variant="secondary" onclick={() => groupStore.nameRequest = null}>Cancel</Button>
        <Button onclick={confirmName}>{renaming ? 'Rename' : 'Create'}</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}
