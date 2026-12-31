<script lang="ts">
  import { tick } from 'svelte';
  import { store } from '../../stores/sessions.svelte.js';
  import { prerequisitesStore } from '../../stores/prerequisites.svelte.js';
  import ApiKeyField from '../ApiKeyField.svelte';
  import CommandLine from '../CommandLine.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
  import { hasSignIn, signInKind, type SignInKind } from '$lib/sign-in-state.js';
  import { errorMessage } from '../../../shared/error-message.js';
  import { moveFocus } from '../../lib/return-focus.js';

  /** One agent's Sign-in row in Settings > Agents: where its sign-in stands,
   *  then the ways in, each in its own block: the agent's CLI sign-in, which
   *  the user runs in their own terminal (Grove never runs it or sees the
   *  sign-in, DESIGN.md), and an API key. Once signed in, the ways fold away
   *  under one line, for switching account. */
  let { adapterId, displayName }: { adapterId: string; displayName: string } = $props();

  const status = $derived(store.prerequisites?.agents[adapterId]);
  const kind = $derived(hasSignIn(status) ? signInKind(status) : null);
  const cli = $derived(status?.cliSignIn);
  /** The CLI's way in shows unless a saved key is used instead. */
  const showCli = $derived(!!cli && !status?.apiKey?.saved);
  /** The agent's own install step, for one with no CLI way in to put it in. */
  const showInstall = $derived(
    !!status && !status.available && !!status.installCommand && !showCli && (!!status.installRequired || !cli),
  );

  const statusLine = $derived.by(() => {
    if (!status || !kind) return '';
    switch (kind) {
      case 'not-installed':
        return `${cli?.cliName ?? displayName} isn't installed.`;
      case 'key-refused':
        return 'The saved API key was refused.';
      case 'key':
        return 'Using the saved API key.';
      case 'key-unchecked':
        return "An API key is saved, but Grove Bench couldn't check it yet.";
      case 'unchecked':
        return `${status.apiKey ? 'No key saved. ' : ''}${displayName} uses its own sign-in if you set one up in a terminal. Grove Bench finds out when a thread starts${cli ? ', or when you check here' : ''}.`;
      case 'signed-in':
        return `Signed in${status.email ? ` as ${status.email}` : ''}${status.authMethod ? ` via ${status.authMethod}` : ''}.`;
      case 'signed-out': {
        if (!cli) return 'No credentials found. Add a key to start threads.';
        const said = status.available && status.authMessage && !/^authentication required\.?$/i.test(status.authMessage.trim())
          ? ` (${displayName} said: ${status.authMessage.replace(/[.\s]*$/, '')})`
          : '';
        return `Not signed in${said}.`;
      }
    }
  });

  /** Why the last check didn't get the agent in, and the state it was about:
   *  it shows only while that state holds, so a key saved or a sign-in seen
   *  since (a check on window focus) doesn't leave it contradicting the rest. */
  let failure = $state<{ message: string; kind: SignInKind | null } | null>(null);
  const error = $derived(failure && failure.kind === kind ? failure.message : '');
  // Once the state moves on, the message is gone for good: coming back to the
  // same state later (a key saved, then removed) isn't the same failure.
  $effect(() => {
    if (failure && failure.kind !== kind) failure = null;
  });

  /** Ask the agent itself where it can (it starts briefly); otherwise run the
   *  core check again, which for Claude reads `claude auth status`. */
  async function check() {
    failure = null;
    const from = document.activeElement;
    let message = '';
    try {
      if (status?.available && status.signInCheckable) {
        await prerequisitesStore.checkSignIn(adapterId);
      } else {
        const failed = await prerequisitesStore.refresh();
        if (failed) message = `Couldn't check: ${failed.replace(/[.\s]*$/, '')}. Try again.`;
      }
      const now = store.prerequisites?.agents[adapterId];
      if (message || !now) {
        // The check didn't run: say so rather than repeat the old answer.
      } else if (!now.available && now.installCommand) {
        message = `${cli?.cliName ?? displayName} still isn't installed.`;
      } else if (hasSignIn(now) && signInKind(now) === 'signed-out') {
        message = 'Still not signed in.';
      }
    } catch (e) {
      message = errorMessage(e);
    }
    if (message) failure = { message, kind };
    // Signed in, the ways in fold away with the button that checked
    await tick();
    if (from && !from.isConnected) void moveFocus(() => root?.querySelector('summary'), () => root?.querySelector('button'));
  }
  let root = $state<HTMLElement | null>(null);
</script>

{#snippet checkButton(label: string)}
  <Button variant="subtle-primary" size="sm" busy={prerequisitesStore.checking} onclick={check}>{label}</Button>
{/snippet}

{#snippet ways()}
  {#if status && showInstall && status.installCommand}
    <section class="flex flex-col gap-1.5 border-l-2 border-border pl-3" aria-label="Install {displayName}">
      <p class="text-xs text-muted-foreground">Run this in a terminal to install it, then click <span class="text-foreground">Re-check</span>.</p>
      <div class="flex items-center gap-2">
        <div class="flex-1 min-w-0"><CommandLine command={status.installCommand} label="Install command" /></div>
        {@render checkButton('Re-check')}
      </div>
    </section>
  {/if}
  {#if status && cli && showCli}
    <section class="flex flex-col gap-1.5 border-l-2 border-border pl-3" aria-label="Sign in with {cli.cliName}">
      <p class="text-sm leading-none font-medium text-foreground">
        Use your {cli.accountLabel}{#if cli.accountDetail}{' '}<span class="text-xs font-normal text-muted-foreground">({cli.accountDetail})</span>{/if}
      </p>
      {#if cli.cliName !== displayName}
        <p class="text-xs text-muted-foreground">{displayName} runs on {cli.cliName}, so it signs in the same way.</p>
      {/if}
      {#if !status.available}
        {#if status.installCommand}
          <p class="text-xs text-muted-foreground">First install {cli.cliName}: run this in a terminal.</p>
          <CommandLine command={status.installCommand} label="Install command" />
        {:else}
          <p class="text-xs text-muted-foreground">
            First install {cli.cliName}.
            <Button variant="external" size="inline" class="text-xs" onclick={() => window.groveBench.openExternal(cli.setupUrl)}>How to install {cli.cliName}</Button>
          </p>
        {/if}
        <p class="text-xs text-muted-foreground">Then run this and sign in when it asks. Click <span class="text-foreground">Re-check</span> when you're done.</p>
        <div class="flex items-center gap-2">
          <div class="flex-1 min-w-0"><CommandLine command={cli.command} label="Sign-in command" /></div>
          {@render checkButton('Re-check')}
        </div>
      {:else}
        <p class="text-xs text-muted-foreground">
          {kind === 'signed-in' ? 'To use another account, run' : 'Run'} this in a terminal and sign in when it asks.
          <!-- Settings looks again on focus only while signed out (AgentSettings) -->
          {#if kind === 'signed-out' && !status.signInCheckable}
            Grove Bench checks again when you come back.
          {:else}
            Then click <span class="text-foreground">Check sign-in</span>.
          {/if}
        </p>
        <div class="flex items-center gap-2">
          <div class="flex-1 min-w-0"><CommandLine command={cli.command} label="Sign-in command" /></div>
          {@render checkButton('Check sign-in')}
        </div>
      {/if}
      {#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
    </section>
  {/if}
  {#if status?.apiKey}
    <section class="border-l-2 border-border pl-3" aria-label="Use an API key">
      <ApiKeyField {adapterId} inSettings label={showCli ? `Or use your ${status.apiKey.label}` : undefined} />
    </section>
  {/if}
  {#if error && !showCli}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
{/snippet}

{#if status && kind}
  <div bind:this={root} data-setting="credentials" class="flex flex-col gap-3">
    <div class="flex flex-col gap-1.5">
      <h5 class="text-sm leading-none font-medium text-foreground">Sign-in</h5>
      <p class="text-xs text-foreground" data-testid="sign-in-state">{statusLine}</p>
    </div>
    {#if kind === 'signed-in' && (showCli || status.apiKey)}
      <details class="group/ways">
        <summary class="flex w-fit items-center gap-1 list-none [&::-webkit-details-marker]:hidden text-xs text-muted-foreground cursor-pointer select-none hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ChevronRightIcon class="size-3.5 shrink-0 transition-transform group-open/ways:rotate-90" aria-hidden="true" />
          {showCli && status.apiKey ? 'Switch account or use an API key' : showCli ? 'Switch account' : 'Use an API key instead'}
        </summary>
        <div class="flex flex-col gap-4 pt-3">{@render ways()}</div>
      </details>
    {:else}
      <div class="flex flex-col gap-4">{@render ways()}</div>
    {/if}
  </div>
{/if}
