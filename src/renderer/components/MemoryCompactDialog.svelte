<script lang="ts">
  // Shown when Compact is pressed, before anything runs: the agent, a model
  // for this run, and the planning prompt as it would be sent now.
  import { untrack } from 'svelte';
  import type { MemoryCompactionPreview } from '../../shared/types.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { effectiveCompactTimeoutSeconds } from '../../shared/compact-timeout.js';
  import { defaultModelChoices, DEFAULT_MODEL_VALUE } from '$lib/model-choices.js';
  import { formatFileSize } from '$lib/file-attachments.js';
  import { formatStepDuration } from '$lib/compaction-steps.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import * as Select from '$lib/components/ui/select/index.js';
  import { Label } from '$lib/components/ui/label/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import MemoryPromptView from './MemoryPromptView.svelte';

  interface Props {
    preview: MemoryCompactionPreview;
    /** Shown again because memory changed after it first opened. */
    changed?: boolean;
    /** The project's name. */
    project: string;
    /** The model picked before it was shown again. */
    model?: string;
    /** Start the run; `model` is for this run only, undefined for the preview's. */
    onstart: (model: string | undefined) => void;
    oncancel: () => void;
  }

  let { preview, changed = false, project, model, onstart, oncancel }: Props = $props();

  let models = $state<Array<{ id: string; label: string }>>([]);
  let picked = $state(untrack(() => model ?? DEFAULT_MODEL_VALUE));

  $effect(() => {
    const agentId = preview.agentId;
    let stale = false;
    window.groveBench.getModels(agentId)
      .then((list) => { if (!stale) models = list; })
      .catch(() => { /* the picker keeps Default only */ });
    return () => { stale = true; };
  });

  const choices = $derived(defaultModelChoices(models, '', preview.model));
  const pickedLabel = $derived(choices.find((c) => c.value === picked)?.label ?? picked);
  const timeoutSeconds = $derived(effectiveCompactTimeoutSeconds(settingsStore.current.memoryCompactTimeoutSeconds));
  const canStart = $derived(!preview.unavailable && preview.plan !== null && preview.planDigest !== null);
  const planBytes = $derived(preview.plan
    ? new TextEncoder().encode(preview.plan.systemPrompt).length + new TextEncoder().encode(preview.plan.userMessage).length
    : 0);

  function start() {
    if (!canStart) return;
    onstart(picked === DEFAULT_MODEL_VALUE ? undefined : picked);
  }
</script>

<Dialog.Root open={true} onOpenChange={(o) => { if (!o) oncancel(); }}>
  <Dialog.Content class="sm:max-w-2xl max-h-[90vh] flex flex-col">
    <Dialog.Header>
      <Dialog.Title>Compact memory</Dialog.Title>
      <Dialog.Description>
        Merges overlapping notes in {project}, rewriting or removing files, and describes files that have no description.
        Uses up to {preview.maxGroups + 1} model calls on your plan or API key. You can undo it.
      </Dialog.Description>
    </Dialog.Header>

    <!-- Scrolls on its own, so Start stays in view in a small window. -->
    <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
      {#if preview.unavailable}
        <Notice tone="danger"><p>{preview.unavailable}</p></Notice>
      {:else if changed}
        <Notice tone="warning" title="Memory changed since this opened">
          <p>Nothing was sent. Another thread saved memory, so the planning prompt below is the new one. Check it, then start again.</p>
        </Notice>
      {/if}

      <div class="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-sm">
        <span class="text-muted-foreground">Agent</span>
        <div class="min-w-0">
          <p class="text-foreground">{preview.agentName}</p>
          <p class="text-caption text-muted-foreground">The agent of this project's most recently used thread.</p>
        </div>

        <Label for="memory-compact-model" class="text-muted-foreground font-normal">Model</Label>
        <div class="min-w-0">
          <Select.Root type="single" value={picked} onValueChange={(v: string) => { if (v) picked = v; }}>
            <Select.Trigger id="memory-compact-model" class="w-72" aria-label="Model for this compaction run">
              {pickedLabel}
            </Select.Trigger>
            <Select.Content>
              {#each choices as choice (choice.value)}
                <Select.Item value={choice.value} label={choice.label} />
              {/each}
            </Select.Content>
          </Select.Root>
          <p class="text-caption text-muted-foreground mt-1">
            Default is this agent's Background model (Settings, Agents). A model picked here is for this run only.
          </p>
        </div>
      </div>

      {#if preview.plan}
        <p class="text-xs text-muted-foreground">
          Reads {preview.fileCount} {preview.fileCount === 1 ? 'file' : 'files'} ({formatFileSize(preview.totalBytes)}): one call to plan, then up to {preview.maxGroups} merges, {preview.parallelMerges} at a time.
          Each call stops after {formatStepDuration(timeoutSeconds * 1000)}.
        </p>
        <details open={changed} class="text-xs">
          <summary class="cursor-pointer text-muted-foreground hover:text-foreground select-none">
            Planning prompt ({formatFileSize(planBytes)})
          </summary>
          <div class="mt-2">
            <MemoryPromptView systemPrompt={preview.plan.systemPrompt} userMessage={preview.plan.userMessage} />
            <p class="mt-2 text-caption text-muted-foreground">
              Each merge's prompt is built from the plan's reply. The Memory panel lists the calls as they run, with their prompts and timings.
            </p>
          </div>
        </details>
      {:else}
        <p class="text-xs text-muted-foreground">There are no repo, conventions or architecture notes to compact.</p>
      {/if}
    </div>

    <Dialog.Footer>
      <Button size="sm" variant="subtle" onclick={oncancel}>Cancel</Button>
      <Button size="sm" onclick={start} disabled={!canStart}>Start compacting</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
