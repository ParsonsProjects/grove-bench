<script lang="ts">
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { stripIpcErrorPrefix } from '$lib/mcp-errors.js';
  import { movedProjectStore } from '../stores/movedProject.svelte.js';
  import { errorMessage } from '../../shared/error-message.js';

  /** Offers a project just added the memory, follow-ups and settings of one with the
   *  same folder name whose folder is gone (movedProjectStore). */
  const ask = $derived(movedProjectStore.ask);
  let moving = $state(false);
  let error = $state('');

  const count = (n: number, one: string) => (n === 0 ? '' : `${n} ${one}${n === 1 ? '' : 's'}`);
  const list = (parts: string[]) => parts.filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1');
  const has = $derived(ask ? list([count(ask.notes, 'memory file'), count(ask.followUps, 'follow-up'), ask.settings ? 'own settings' : '']) : '');
  const what = $derived(ask ? list([ask.notes ? 'memory' : '', ask.followUps ? 'follow-ups' : '', ask.settings ? 'settings' : '']) : '');

  function close() {
    movedProjectStore.ask = null;
  }

  async function bringOver() {
    if (!ask) return;
    moving = true;
    error = '';
    try {
      await window.groveBench.bringOver(ask.from, ask.repoPath);
      close();
    } catch (e) {
      error = stripIpcErrorPrefix(errorMessage(e));
    } finally {
      moving = false;
    }
  }
</script>

{#if ask}
  <Dialog.Root open onOpenChange={(o) => { if (!o && !moving) close(); }}>
    <Dialog.Content class="sm:max-w-md">
      <Dialog.Header>
        <Dialog.Title>Did this project move?</Dialog.Title>
        <Dialog.Description>
          A project with the same folder name was at <code class="text-foreground break-words">{ask.from}</code>. That folder is gone, but its {has} {ask.notes + ask.followUps === 1 && !ask.settings ? 'is' : 'are'} still here. If it's the same project, bring its {what} over.
        </Dialog.Description>
      </Dialog.Header>
      {#if error}
        <p class="text-xs text-destructive" role="alert">{error}</p>
      {/if}
      <Dialog.Footer>
        <Button variant="secondary" onclick={close} disabled={moving}>Not now</Button>
        <Button onclick={bringOver} busy={moving}>Bring over</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{/if}
