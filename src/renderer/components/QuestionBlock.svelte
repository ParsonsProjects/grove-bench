<script lang="ts">
  import { untrack } from 'svelte';
  import { messageStore, type QuestionItem, type ThreadFile, type ThreadImage } from '../stores/messages.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
  import { settingsStore } from '../stores/settings.svelte.js';
  import PaperclipIcon from '@lucide/svelte/icons/paperclip';
  import AgentSprite from './AgentSprite.svelte';
  import AttachmentChips from './AttachmentChips.svelte';
  import ImageAttachments from './ImageAttachments.svelte';
  import SentFiles from './SentFiles.svelte';
  import { type AttachedFile, filesFromPaste, isPlainPaste, longPasteNote, processFiles } from '../lib/file-attachments.js';
  import { dragKind } from '../lib/prompt-references.js';
  import { sessionRepoColor } from '../lib/session-repo-color.js';
  import { loadTyped, saveTyped } from '../lib/typed-text.js';
  import { PERMISSION_TIMEOUT_MINUTES } from '../../shared/types.js';

  let {
    sessionId,
    requestId,
    questions,
    choicesOnly = false,
    resolved,
    response,
    selectedLabels,
    images,
    attachments,
    unsent = false,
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
    /** Attached to the answer. */
    images?: ThreadImage[];
    attachments?: ThreadFile[];
    /** The agent had stopped waiting, so the answer never reached it. */
    unsent?: boolean;
    /** Closed because nobody answered in time. */
    timedOut?: boolean;
  } = $props();

  // Track selections per question (index in questions array → selected option indices)
  let selections = $state<Record<number, Set<number>>>({});
  let freeformText = $state('');
  // Kept over a reload or a crash, until it is answered or the agent stops
  // waiting. Never an answer that may be a password or a key: better one too
  // many left out. Only a whole word "key" counts (not a hotkey), and not a
  // database's.
  const ASKS_FOR_SECRET = new RegExp([
    /pass(word|phrase|code|wd)|\bpwd\b|secret|token|credential|bearer|\bpin\b|\bpat\b|(seed|recovery|backup).?phrase/,
    /(api|access|private|encryption|licen[cs]e).?key|(?<![a-z]|primary |foreign )keys?(?![a-z])/,
    /\b(2fa|mfa|t?otp)\b|authenticator|(verification|security|recovery|backup|confirmation|one.?time).?code/,
    /connection.?string|(database|db|webhook).?ur[il]|\bdsn\b/,
  ].map((r) => r.source).join('|'), 'i');
  /** What such an answer looks like, whatever was asked: a private key, an
   *  address with a password, or a long run of letters and digits. */
  const LOOKS_SECRET = /-----BEGIN |:\/\/[^\s/@]*:[^\s@]+@|(?=[a-z]*\d)(?=\d*[a-z])[a-z\d+=]{16,}/i;
  let maySave = $derived(!questions.some((q) => ASKS_FOR_SECRET.test(`${q.header} ${q.full ?? q.question}`)));
  untrack(() => {
    const saved = resolved || !maySave ? null : loadTyped(sessionId, requestId) as { text?: unknown; picked?: unknown } | undefined;
    if (typeof saved?.text === 'string') freeformText = saved.text;
    const picked = Array.isArray(saved?.picked) ? saved.picked as unknown[] : [];
    questions.forEach((q, i) => {
      const own = picked[i];
      if (Array.isArray(own) && own.length > 0) selections[i] = new Set(q.options.flatMap((_, o) => (own.includes(o) ? [o] : [])));
    });
  });
  $effect(() => {
    if (resolved || !maySave) return;
    const picked = questions.map((_, i) => [...(selections[i] ?? [])]);
    const text = LOOKS_SECRET.test(freeformText) ? '' : freeformText;
    saveTyped(sessionId, requestId, text.trim() || picked.some((p) => p.length > 0) ? { text, picked } : null, 'answer');
  });
  let attached = $state<AttachedFile[]>([]);
  /** Questions shown with nothing left out (QuestionItem.full). */
  let unfolded = $state<Record<number, boolean>>({});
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
    Object.values(selections).some((s) => s.size > 0) || freeformText.trim().length > 0 || attached.length > 0
  );

  // ── Files attached to the answer (paste, drop, the paperclip) ──
  let note = $state<{ text: string; isError: boolean } | null>(null);
  let dropping = $state(false);
  let fileInput = $state<HTMLInputElement>();
  let answerInput = $state<HTMLInputElement>();
  /** Files still being read: the answer waits for them. Each lot is read
   *  after the one before, so it is checked against those files too. */
  let reading = 0;
  let lastRead: Promise<void> = Promise.resolve();
  /** The last key pressed was Ctrl+Shift+V: its paste stays text. */
  let plainPaste = false;

  function attach(added: File[], pasted = false) {
    if (added.length === 0) return;
    reading++;
    note = null;
    lastRead = lastRead.then(async () => {
      const { files, skipped } = await processFiles(added, attached, { renameDuplicates: pasted, allowText: false });
      attached = [...attached, ...files];
      if (skipped.length > 0) note = { text: `Skipped: ${skipped.join(', ')}`, isError: true };
      else if (pasted && added[0].type === 'text/plain') note = { text: longPasteNote(files[0].name, 'answer'), isError: false };
    }).catch((err) => console.warn('[question] could not attach the files:', err)).finally(() => { reading--; });
    answerInput?.focus();
  }

  function handlePaste(e: ClipboardEvent) {
    const files = filesFromPaste(e.clipboardData, { keepText: plainPaste });
    plainPaste = false;
    if (files.length === 0) return;
    e.preventDefault();
    attach(files, true);
  }

  let takesFiles = $derived(!resolved && !choicesOnly);

  function handleDragOver(e: DragEvent) {
    if (!takesFiles || dragKind(e.dataTransfer) !== 'files') return;
    e.preventDefault();
    dropping = true;
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }

  function handleDragLeave(e: DragEvent & { currentTarget: HTMLElement }) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) dropping = false;
  }

  function handleDrop(e: DragEvent) {
    dropping = false;
    if (!takesFiles || dragKind(e.dataTransfer) !== 'files') return;
    e.preventDefault();
    attach([...(e.dataTransfer?.files ?? [])]);
  }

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
    if (reading > 0) {
      note = { text: 'Still reading the attached files. Answer again in a moment.', isError: false };
      return;
    }
    const text = buildResponse();
    if (!text && attached.length === 0) return;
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
    messageStore.resolveQuestion(sessionId, requestId, text, labels.length > 0 ? labels : undefined, $state.snapshot(attached));
    attached = [];
  }

  function handleKeydown(e: KeyboardEvent) {
    plainPaste = isPlainPaste(e);
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }
</script>

<!-- Files can be dropped anywhere on it; the paperclip does the same. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="py-1 my-1 border-l-4 {resolved ? 'border-border' : 'border-status-attention'} pl-3 {dropping ? 'bg-primary/10' : ''}"
  ondragover={handleDragOver}
  ondragleave={handleDragLeave}
  ondrop={handleDrop}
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
      <p id="{uid}-{qIdx}" class="text-sm text-foreground mt-1 whitespace-pre-line break-words">{unfolded[qIdx] ? q.full : q.question}</p>
      {#if q.full}
        <Button variant="link" size="inline" aria-expanded={!!unfolded[qIdx]} onclick={() => { unfolded[qIdx] = !unfolded[qIdx]; }}>{unfolded[qIdx] ? 'Show less' : 'Show all of it'}</Button>
      {/if}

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
                aria-pressed={isSelected(qIdx, optIdx)}
                class="text-left text-xs px-3 py-1.5 border transition-colors cursor-pointer
                  {isSelected(qIdx, optIdx)
                    ? 'border-primary bg-primary/10 text-foreground'
                    : 'border-border text-muted-foreground hover:border-muted-foreground hover:text-foreground'}"
              >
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
      {unsent ? 'not sent, as the agent had stopped waiting' : 'answered'}{#if response}: <span class="text-foreground">{response}</span>{/if}
    </div>
    {#if images?.length}<ImageAttachments {sessionId} {images} class="mt-1.5" />{/if}
    {#if attachments?.length}<div class="mt-1.5"><SentFiles {sessionId} files={attachments} /></div>{/if}
  {:else if choicesOnly}
    <Button variant="outline-success" size="sm" class="mt-3" onclick={submit} disabled={!canSubmit}>
      Answer
    </Button>
  {:else}
    <!-- Free-form reply area -->
    {#if attached.length > 0}
      <AttachmentChips files={attached} onremove={(i) => { attached = attached.filter((_, at) => at !== i); answerInput?.focus(); }} class="mt-3" />
    {/if}
    <div class="flex gap-2 {attached.length > 0 ? 'mt-1.5' : 'mt-3'} items-center">
      <Button variant="quiet" size="icon-sm" onclick={() => fileInput?.click()} title="Attach files to your answer" aria-label="Attach files to your answer">
        <PaperclipIcon />
      </Button>
      <input
        bind:this={fileInput}
        type="file"
        multiple
        class="hidden"
        onchange={(e) => { attach([...(e.currentTarget.files ?? [])]); e.currentTarget.value = ''; }}
      />
      <input
        bind:this={answerInput}
        type="text"
        bind:value={freeformText}
        onkeydown={handleKeydown}
        onpaste={handlePaste}
        placeholder="Or type a custom response..."
        aria-label="Your own answer"
        data-waiting-focus={questions.some((q) => q.options.length > 0) ? undefined : ''}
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
    <p role="status" class="text-xs {note ? 'mt-1' : ''} {note?.isError ? 'text-destructive' : 'text-muted-foreground'}">{note?.text ?? ''}</p>
  {/if}
</div>
