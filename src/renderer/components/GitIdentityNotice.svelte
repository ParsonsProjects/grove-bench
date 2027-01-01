<script lang="ts">
  import { onMount } from 'svelte';
  import CopyButton from './CopyButton.svelte';
  import { commandShell } from '../stores/command-shell.svelte.js';
  import { commandFor } from '../../shared/shell-command.js';
  import { Notice } from '$lib/components/ui/notice/index.js';

  onMount(() => { void commandShell.load(); });

  // Placeholders: the user swaps in their own name and email before running.
  const commands = $derived([
    'git config --global user.name "Your Name"',
    'git config --global user.email "you@example.com"',
  ].map((command) => commandFor(command, commandShell.current)));
</script>

<Notice tone="warning" role="note" class="my-1">
  <p>
    Git doesn't have your name and email for this project, so it will likely refuse the agent's commits.
    Run these in a terminal with your own details.
  </p>
  <ul class="mt-1.5 space-y-0.5">
    {#each commands as command (command)}
      <li class="flex items-center gap-2">
        <code class="flex-1 min-w-0 truncate font-mono text-foreground">{command}</code>
        <CopyButton text={command} />
      </li>
    {/each}
  </ul>
  <p class="mt-1 text-muted-foreground">Leave out <code class="font-mono">--global</code> to set them for this project only.</p>
</Notice>
