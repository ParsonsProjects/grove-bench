<script lang="ts">
  /**
   * Environment variables for an agent the user is adding, such as its API
   * key. Main encrypts each value as it is added (sealSecret), so what this
   * holds, and what the settings save, is never the value itself. Only the
   * names are shown. Variables the ACP Registry gives (`suggested`) are no
   * secret, so they show whole until the agent is added.
   */
  import { Input } from '$lib/components/ui/input/index.js';
  import { Badge } from '$lib/components/ui/badge/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import { envNameProblem } from '../../../shared/env-name.js';
  import { errorMessage } from '../../../shared/error-message.js';

  let { env = $bindable({}), suggested = $bindable({}) }: { env?: Record<string, string>; suggested?: Record<string, string> } = $props();

  let name = $state('');
  let value = $state('');
  let error = $state('');
  let busy = $state(false);
  let nameInput = $state<HTMLElement | null>(null);
  const shown = $derived([...new Set([...Object.keys(env), ...Object.keys(suggested)])]);

  /** Take the suggested variables, and the one being typed if there is one.
   *  False when one can't be added, which the row then says. */
  export async function commit(): Promise<boolean> {
    if (!(await addTyped())) return false;
    try {
      for (const [n, plain] of Object.entries(suggested)) {
        const sealed = await window.groveBench.sealSecret(plain);
        env = { ...without(env, n), [n]: sealed };
      }
      suggested = {};
      return true;
    } catch (e) {
      error = errorMessage(e);
      return false;
    }
  }

  async function addTyped(): Promise<boolean> {
    const typed = name.trim();
    if (!typed && !value) return true;
    error = envNameProblem(typed) ?? (value.trim() ? '' : `Type a value for ${typed}.`);
    if (error || busy) return false;
    busy = true;
    try {
      const sealed = await window.groveBench.sealSecret(value);
      // Windows takes names in any case, so the new one replaces the old
      env = { ...without(env, typed), [typed]: sealed };
      suggested = without(suggested, typed);
      name = '';
      value = '';
      return true;
    } catch (e) {
      error = errorMessage(e);
      return false;
    } finally {
      busy = false;
    }
  }

  export function clear(): void {
    env = {};
    suggested = {};
    name = '';
    value = '';
    error = '';
  }

  function without(variables: Record<string, string>, removed: string): Record<string, string> {
    return Object.fromEntries(Object.entries(variables).filter(([n]) => n.toLowerCase() !== removed.toLowerCase()));
  }

  async function add() {
    if (await addTyped()) nameInput?.focus();
  }

  function remove(n: string) {
    env = without(env, n);
    suggested = without(suggested, n);
    nameInput?.focus();
  }

  const onEnter = (e: KeyboardEvent) => { if (e.key === 'Enter') void add(); };
</script>

<div class="flex flex-col gap-1.5 max-w-2xl" role="group" aria-label="Environment variables">
  <p class="text-xs text-muted-foreground">
    Environment variables it starts with, such as an API key (optional). Values are stored encrypted on this computer.
  </p>
  {#if shown.length > 0}
    <ul class="flex flex-wrap gap-1" aria-label="Variables to add">
      {#each shown as n (n)}
        <li>
          <Badge tone="muted">
            <code>{n in suggested ? `${n}=${suggested[n]}` : n}</code>
            <Button size="icon-xs" variant="quiet-destructive" onclick={() => remove(n)} aria-label="Remove variable {n}">
              <XIcon aria-hidden="true" />
            </Button>
          </Badge>
        </li>
      {/each}
    </ul>
  {/if}
  <div class="flex items-center gap-2">
    <Input type="text" bind:ref={nameInput} bind:value={name} placeholder="Variable name" aria-label="Variable name" spellcheck={false} autocomplete="off" onkeydown={onEnter} class="w-56 font-mono" />
    <Input type="password" bind:value placeholder="Value" aria-label="Variable value" spellcheck={false} autocomplete="off" onkeydown={onEnter} class="flex-1" />
    <Button variant="subtle" onclick={add} {busy} disabled={!name.trim() || !value.trim()}>Add variable</Button>
  </div>
  {#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
</div>
