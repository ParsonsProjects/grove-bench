<script lang="ts">
  /**
   * A command for the user to run in their own terminal, with a copy button.
   * Grove never runs these (installs, sign-ins): the user sees and runs them.
   * One that differs by shell has the shells on this PC over it to pick from.
   */
  import { onMount } from 'svelte';
  import CopyButton from './CopyButton.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import { commandShell } from '../stores/command-shell.svelte.js';
  import { commandFor, needsNode, type ShellCommand } from '../../shared/shell-command.js';
  import { TERMINAL_SHELL_LABELS, type TerminalShell } from '../../shared/types.js';

  let { command: forShells, label }: { command: ShellCommand; label?: string } = $props();

  onMount(() => { void commandShell.load(); });

  /** Both PowerShells take the same line, so they are one choice. */
  const family = (shell: TerminalShell) => (shell === 'pwsh' ? 'powershell' : shell);
  const name = (shell: TerminalShell) => (shell === 'powershell' ? 'PowerShell' : TERMINAL_SHELL_LABELS[shell]);

  const command = $derived(commandFor(forShells, commandShell.current));
  const shells = $derived(typeof forShells === 'string' ? [] : [...new Set(commandShell.available.map(family))]);
</script>

<div class="flex flex-col items-start gap-1">
  {#if shells.length > 1}
    <Segmented.Root
      value={family(commandShell.current)}
      onValueChange={(v) => commandShell.pick(v as TerminalShell)}
      aria-label="Your terminal's shell"
    >
      {#each shells as shell (shell)}
        <Segmented.Item value={shell}>{name(shell)}</Segmented.Item>
      {/each}
    </Segmented.Root>
  {/if}
  <div class="flex w-full items-center gap-2 border border-border bg-muted/30 pl-2 pr-0.5 py-0.5" role="group" aria-label={label ?? command}>
    <code class="flex-1 min-w-0 truncate font-mono text-xs text-foreground" title={command}>{command}</code>
    <CopyButton text={command} />
  </div>
  {#if needsNode(forShells)}
    <p class="text-xs text-muted-foreground">
      Needs Node.js, which has npm.
      <Button variant="external" size="inline" class="text-xs" onclick={() => window.groveBench.openExternal('https://nodejs.org/en/download')}>Get Node.js</Button>
    </p>
  {/if}
</div>
