<script lang="ts">
  /**
   * Asks whether an agent may use the project's own settings, when those run
   * something without asking (main/project-trust.ts). Shown while a thread or
   * a schedule is being set up, so the thread doesn't stop to ask it. Leaving
   * it unanswered is fine: the thread asks then.
   */
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { errorMessage } from '../../shared/error-message.js';
  import type { ProjectRunsQuestion } from '../../shared/types.js';

  let { agentId, agentName, repoPath, scheduled = false }: {
    agentId: string | null | undefined;
    agentName: string;
    repoPath: string | null | undefined;
    /** For a schedule, whose threads start with nobody there to answer. */
    scheduled?: boolean;
  } = $props();

  let question = $state.raw<ProjectRunsQuestion | null>(null);
  let saving = $state(false);
  let failed = $state('');
  /** The files changed while it was being answered: what's listed now is
   *  what that answer didn't cover. */
  let again = $state(false);

  $effect(() => {
    question = null;
    failed = '';
    again = false;
    if (!agentId || !repoPath) return;
    let stale = false;
    window.groveBench.getProjectRunsQuestion(agentId, repoPath)
      .then((q) => { if (!stale) question = q; })
      // The thread asks instead.
      .catch(() => {});
    return () => { stale = true; };
  });

  async function answer(use: boolean) {
    if (!question || !agentId || !repoPath || saving) return;
    const asked = question;
    saving = true;
    failed = '';
    try {
      await window.groveBench.answerProjectRuns(agentId, repoPath, asked.items.map((i) => i.id), use);
      // Main saves only what's still in the project's files as it was shown.
      const left = await window.groveBench.getProjectRunsQuestion(agentId, repoPath).catch(() => null);
      if (question === asked) {
        question = left;
        again = !!left;
      }
    } catch (e) {
      failed = errorMessage(e, 'no reason given');
    } finally {
      saving = false;
    }
  }
</script>

{#if question}
  <Notice tone="warning" role="note" class="my-1" data-project-question>
    <p>
      {#if again}The project's settings changed while you were answering, so please look again.{/if}
      {question.added
        ? `This project's settings for ${agentName} have something new or changed that runs on your computer without asking:`
        : `This project's settings for ${agentName} run these on your computer without asking:`}
    </p>
    <ul class="mt-1.5 max-h-32 overflow-y-auto space-y-0.5 text-foreground">
      {#each question.items as item (item.id)}
        <li class="break-words">{item.text}</li>
      {/each}
    </ul>
    <p class="mt-1.5 text-muted-foreground">
      Only use them if you trust this project.
      {#if scheduled}Until you answer, its threads stop and ask when they start.{/if}
    </p>
    {#if failed}<p class="mt-1 text-destructive" role="alert">Couldn't save that: {failed}</p>{/if}
    <div class="mt-2 flex flex-wrap gap-1.5">
      <Button size="2xs" variant="subtle-primary" disabled={saving} class="border-muted-foreground/40" title="For every thread in this project" onclick={() => void answer(true)}>Use them</Button>
      <Button size="2xs" variant="subtle" disabled={saving} class="border-muted-foreground/40" title="All the project's hooks, MCP servers, skills and agents stay off. Its CLAUDE.md is still read" onclick={() => void answer(false)}>Start without them</Button>
    </div>
  </Notice>
{/if}
