<script lang="ts">
  import { store } from '../stores/sessions.svelte.js';
  import { prerequisitesStore } from '../stores/prerequisites.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { errorMessage } from '../../shared/error-message.js';
  import { focusWhenDone } from '../lib/return-focus.js';
  import { noteUnsavedKey } from '../lib/unsaved-key.svelte.js';

  /** API key entry for one agent. Used by the New Conversation dialog and
   *  Settings > Agents. The saved key never comes back to the renderer; only
   *  whether one is saved. */
  let { adapterId, autofocus = false, label, inSettings = false }: {
    adapterId: string;
    autofocus?: boolean;
    /** In place of the key's own label ("Anthropic API key"), such as
     *  "Or use your Anthropic API key" when it is one of two ways in. */
    label?: string;
    /** Shown in Settings, whose foot then says when a key isn't saved. */
    inSettings?: boolean;
  } = $props();

  const apiKey = $derived(store.prerequisites?.agents[adapterId]?.apiKey);
  const inputId = $derived(`api-key-${adapterId}`);

  let value = $state('');
  let busy = $state(false);
  /** Saving, which first asks the provider whether it takes the key. */
  let checking = $state(false);
  let error = $state('');
  let inputEl = $state<HTMLInputElement | null>(null);

  const unsaved = noteUnsavedKey({
    id: () => adapterId,
    typed: () => (inSettings && value.trim() ? apiKey?.label ?? 'API key' : null),
    saving: () => checking,
  });

  // Svelte's autofocus only fires when nothing has focus, and a dialog has
  // already focused its close button by the time this field shows.
  $effect(() => {
    if (!autofocus || !inputEl) return;
    const frame = requestAnimationFrame(() => inputEl?.focus());
    return () => cancelAnimationFrame(frame);
  });

  async function save() {
    if (!value.trim() || busy) return;
    busy = true;
    checking = true;
    error = '';
    const focus = focusWhenDone();
    try {
      await prerequisitesStore.saveApiKey(adapterId, value);
      unsaved.ended(true);
      value = '';
      // Save is off again now the field is empty
      void focus(() => inputEl);
    } catch (e) {
      unsaved.ended(false);
      error = errorMessage(e);
    } finally {
      busy = false;
      checking = false;
    }
  }

  async function remove() {
    if (busy) return;
    busy = true;
    error = '';
    const focus = focusWhenDone();
    try {
      await prerequisitesStore.clearApiKey(adapterId);
      // This button goes with the key
      void focus(() => inputEl);
    } catch (e) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  }
</script>

{#if apiKey}
  <div class="flex flex-col gap-1">
    <div class="flex items-baseline justify-between">
      <Label for={inputId}>{label ?? apiKey.label}</Label>
      <Button
        variant="external"
        size="inline"
        class="text-xs"
        onclick={() => window.groveBench.openExternal(apiKey.helpUrl)}
      >
        Get a key
      </Button>
    </div>

    {#if apiKey.canStore}
      <div class="flex items-center gap-2 max-w-xl">
        <Input
          id={inputId}
          type="password"
          autocomplete="off"
          spellcheck={false}
          bind:ref={inputEl}
          bind:value
          placeholder={apiKey.saved ? 'Saved. Paste a new key to replace it.' : 'Paste your key'}
          onkeydown={(e: KeyboardEvent) => { if (e.key === 'Enter') void save(); }}
        />
        <Button onclick={save} {busy} disabled={!value.trim()}>
          {checking ? 'Checking…' : 'Save key'}
        </Button>
      </div>
      {#if value.trim() && !busy}
        <p class="text-xs text-amber-400" role="status">This key isn't saved yet. Click Save key to use it.</p>
      {/if}
      {#if apiKey.saved && apiKey.rejected}
        <p class="text-xs text-destructive" role="alert">
          The saved key was refused. Paste a new key, or remove it to go back to the CLI's own sign-in.
        </p>
      {:else if apiKey.saved && apiKey.unverified}
        <p class="text-xs text-muted-foreground" role="status">
          Saved, but it couldn't be checked: Grove Bench couldn't reach the provider. The next thread will show if it works.
        </p>
      {/if}
      <p class="text-xs text-muted-foreground">
        {#if apiKey.billingNote}{apiKey.billingNote}{' '}{/if}Stored encrypted on this computer.{#if !apiKey.unverified}{' '}While saved, it is used instead of a CLI sign-in.{/if}
      </p>
      {#if apiKey.saved}
        <Button
          variant="quiet-destructive"
          size="inline"
          class="self-start text-xs"
          {busy}
          onclick={remove}
        >
          Remove saved key
        </Button>
      {/if}
    {:else}
      <p class="text-xs text-muted-foreground">
        This computer has no secure storage, so the app can't save a key. Sign in from a terminal instead, then re-check.
      </p>
    {/if}

    {#if error}
      <Notice tone="danger"><p>{error}</p></Notice>
    {/if}
  </div>
{/if}
