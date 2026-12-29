<script lang="ts">
  import { messageStore, type QuestionItem } from '../stores/messages.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import { PromptKeyGuard, promptKey, promptKeysLive } from '../lib/prompt-keys.js';
  import { openNextAfterAnswer, orderBeforeAnswer } from '../lib/needs-me.js';
  import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
  import { settingsStore } from '../stores/settings.svelte.js';
  import AgentSprite from './AgentSprite.svelte';
  import { sessionRepoColor } from '../lib/session-repo-color.js';
  import { PERMISSION_TIMEOUT_MINUTES } from '../../shared/types.js';

  let {
    sessionId,
    requestId,
    questions,
    choicesOnly = false,
    resolved,
    response,
    selectedLabels,
    timedOut = false,
  }: {
    sessionId: string;
    requestId: string;
    questions: QuestionItem[];
    /** Only the answers offered will do: no typed one. */
    choicesOnly?: boolean;
    resolved: boolean;
    response?: string;
    selectedLabels?: string[];
    /** Closed because nobody answered in time. */
    timedOut?: boolean;
  } = $props();

  // Track selections per question (index in questions array → selected option indices)
  let selections = $state<Record<number, Set<number>>>({});
  let freeformText = $state('');
  const uid = $props.id();

  function toggleOption(qIdx: number, optIdx: number, multiSelect: boolean) {
    const current = selections[qIdx] ?? new Set();
    if (multiSelect) {
      const next = new Set(current);
      if (next.has(optIdx)) next.delete(optIdx);
      else next.add(optIdx);
      selections = { ...selections, [qIdx]: next };
    } else {
      selections = { ...selections, [qIdx]: new Set([optIdx]) };
    }
  }

  function isSelected(qIdx: number, optIdx: number): boolean {
    return selections[qIdx]?.has(optIdx) ?? false;
  }

  let canSubmit = $derived(
    Object.values(selections).some((s) => s.size > 0) || freeformText.trim().length > 0
  );

  function buildResponse(): string {
    const parts: string[] = [];
    for (let qIdx = 0; qIdx < questions.length; qIdx++) {
      const q = questions[qIdx];
      const selected = selections[qIdx];
      if (selected && selected.size > 0) {
        const labels = [...selected].map((i) => q.options[i]?.label).filter(Boolean);
        if (questions.length > 1) {
          parts.push(`${q.header}: ${labels.join(', ')}`);
        } else {
          parts.push(labels.join(', '));
        }
      }
    }
    if (freeformText.trim()) {
      parts.push(freeformText.trim());
    }
    return parts.join('\n');
  }

  function submit() {
    const text = buildResponse();
    if (!text) return;
    // Collect exact labels for accurate resolved-state rendering
    const labels: string[] = [];
    for (let qIdx = 0; qIdx < questions.length; qIdx++) {
      const selected = selections[qIdx];
      if (selected) {
        for (const i of selected) {
          const label = questions[qIdx]?.options[i]?.label;
          if (label) labels.push(label);
        }
      }
    }
    const before = orderBeforeAnswer();
    messageStore.resolveQuestion(sessionId, requestId, text, labels.length > 0 ? labels : undefined);
    // On the Needs me view, on to the next thread (docs/inbox-plan.md).
    openNextAfterAnswer(sessionId, requestId, before);
  }

  /** 1 to 9 pick an option and send it, on a prompt with one choice to make
   *  (one question, one option to pick), while it is the open thread's first
   *  prompt. The options show their number meanwhile. */
  let numberKeys = $derived(
    !resolved && questions.length === 1 && !questions[0].multiSelect && questions[0].options.length > 0
      && promptKeysLive(sessionId, requestId),
  );

  const keyGuard = new PromptKeyGuard();
  $effect(() => keyGuard.setLive(numberKeys));

  function handleWindowKeydown(e: KeyboardEvent) {
    if (!numberKeys) return;
    const key = promptKey(e);
    const n = key && /^[1-9]$/.test(key) ? Number(key) - 1 : -1;
    if (n < 0 || n >= questions[0].options.length) return;
    e.preventDefault();
    if (!keyGuard.accept()) return;
    selections = { 0: new Set([n]) };
    submit();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<div
  class="py-1 my-1 border-l-4 {resolved ? 'border-border' : 'border-status-attention'} pl-3"
  data-request={requestId}
  data-waiting={resolved ? undefined : sessionId}
>
  {#each questions as q, qIdx (qIdx)}
    <div class={qIdx > 0 ? 'mt-3' : ''}>
      <div class="flex items-center gap-2 text-xs">
        {#if qIdx === 0 && settingsStore.current.groveCharacters}
          <AgentSprite state={resolved ? 'answered' : 'asking'} seed={sessionId} projectColor={sessionRepoColor(sessionId)} scale={resolved ? 2 : 3} />
        {/if}
        <span class="{resolved ? 'text-muted-foreground' : 'text-status-attention'} font-bold">question</span>
        <span class="text-foreground font-medium">{q.header}</span>
      </div>
      <p id="{uid}-{qIdx}" class="text-sm text-foreground mt-1 whitespace-pre-line break-words">{q.question}</p>

      {#if q.options.length > 0}
        <div class="flex flex-col gap-1 mt-2" role="group" aria-labelledby="{uid}-{qIdx}" aria-describedby={!resolved && q.multiSelect ? `${uid}-${qIdx}-many` : undefined}>
          {#each q.options as opt, optIdx (optIdx)}
            {#if resolved}
              <!-- Resolved: show which option was picked -->
              {@const wasChosen = selectedLabels ? selectedLabels.includes(opt.label) : response?.includes(opt.label)}
              <div
                class="text-xs px-3 py-1.5 border {wasChosen ? 'border-muted-foreground/60 text-foreground' : 'border-border text-muted-foreground opacity-50'}"
              >
                <span class="font-medium">{opt.label}</span>
                {#if opt.description}
                  <span class="ml-1 text-muted-foreground">— {opt.description}</span>
                {/if}
              </div>
            {:else}
              <!-- Unresolved: clickable options -->
              <button
                onclick={() => toggleOption(qIdx, optIdx, q.multiSelect)}
                aria-keyshortcuts={numberKeys && optIdx < 9 ? String(optIdx + 1) : undefined}
                aria-pressed={isSelected(qIdx, optIdx)}
                class="text-left text-xs px-3 py-1.5 border transition-colors cursor-pointer
                  {isSelected(qIdx, optIdx)
                    ? 'border-primary bg-primary/10 text-foreground'
                    : 'border-border text-muted-foreground hover:border-muted-foreground hover:text-foreground'}"
              >
                {#if numberKeys && optIdx < 9}<Kbd variant="key" class="mr-1.5" aria-hidden="true">{optIdx + 1}</Kbd>{/if}
                <span class="font-medium">{opt.label}</span>
                {#if opt.description}
                  <span class="ml-1 text-muted-foreground">— {opt.description}</span>
                {/if}
              </button>
            {/if}
          {/each}
        </div>
        {#if !resolved && q.multiSelect}
          <p id="{uid}-{qIdx}-many" class="text-xs text-muted-foreground mt-1">Select one or more options</p>
        {/if}
      {/if}
    </div>
  {/each}

  {#if resolved && timedOut}
    <div class="text-xs mt-2 text-muted-foreground">
      no answer after {PERMISSION_TIMEOUT_MINUTES} minutes, so the question was closed
    </div>
  {:else if resolved}
    <div class="text-xs mt-2 text-muted-foreground">
      answered{#if response}: <span class="text-foreground">{response}</span>{/if}
    </div>
  {:else if choicesOnly}
    <Button variant="outline-success" size="sm" class="mt-3" onclick={submit} disabled={!canSubmit}>
      Answer
    </Button>
  {:else}
    <!-- Free-form reply area -->
    <div class="flex gap-2 mt-3 items-center">
      <input
        type="text"
        bind:value={freeformText}
        onkeydown={handleKeydown}
        placeholder="Or type a custom response..."
        aria-label="Your own answer"
        class="flex-1 text-xs bg-card border border-border h-8 px-2 py-1 text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary"
      />
      <Button
        variant="outline-success"
        size="icon-sm"
        onclick={submit}
        disabled={!canSubmit}
        title="Answer (Enter)"
        aria-label="Answer"
      >
        <ArrowUpIcon />
      </Button>
    </div>
  {/if}
</div>
