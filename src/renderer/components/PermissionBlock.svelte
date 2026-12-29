<script lang="ts">
  import { messageStore } from '../stores/messages.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import { PromptKeyGuard, promptKey, promptKeysLive } from '../lib/prompt-keys.js';
  import { openNextAfterAnswer, orderBeforeAnswer } from '../lib/needs-me.js';
  import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
  import ClippedPreview from './ClippedPreview.svelte';
  import DiffView from './DiffView.svelte';
  import { fullEditDiff, quickEditDiff } from '../lib/edit-diff.js';
  import LargeDiffNotice from './LargeDiffNotice.svelte';
  import OldThenNewNotice from './OldThenNewNotice.svelte';
  import { editSize } from '../lib/diff-highlight.js';
  import { approvalRequest, toolLabel } from '$lib/tool-names.js';
  import { focusAfterAnswer, keyboardIn } from '$lib/waiting-request.js';
  import { keepFocus } from '$lib/return-focus.js';
  import MarkdownBlock from './MarkdownBlock.svelte';
  import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import AgentSprite from './AgentSprite.svelte';
  import { sessionRepoColor } from '../lib/session-repo-color.js';
  import { alwaysAllowLabel } from '../lib/always-allow.js';
  import { PERMISSION_TIMEOUT_MINUTES, PLAN_RESTART_MESSAGE } from '../../shared/types.js';
  import { toolViewOf, toolViewSummary, type ToolView } from '../../shared/tool-view.js';

  let {
    sessionId,
    requestId,
    toolName,
    toolInput,
    resolved,
    decision,
    timedOut = false,
    decisionReason,
    isPlanExecution = false,
    toolCategory,
    toolView,
    planText: planTextProp,
  }: {
    sessionId: string;
    requestId: string;
    toolName: string;
    toolInput: unknown;
    resolved: boolean;
    decision?: 'allow' | 'deny';
    /** Denied because nobody answered in time. */
    timedOut?: boolean;
    decisionReason?: string;
    isPlanExecution?: boolean;
    toolCategory?: import('../../shared/types.js').ToolCategory;
    /** The adapter's view of the call; without one it is read as a Claude Code tool. */
    toolView?: ToolView;
    planText?: string;
  } = $props();

  /** Instant visual feedback while waiting for the authoritative
   *  permission_resolved event from main. Purely cosmetic. */
  let pendingDecision = $state<'allow' | 'deny' | null>(null);
  // Resolved once the authoritative event arrives, or optimistically while waiting
  let isResolved = $derived(resolved || pendingDecision !== null);
  /** The plan or details, opened or closed by hand. */
  let toggled = $state<boolean | null>(null);
  /** A plan shows until it's answered: Approve sits right under it. */
  let expanded = $derived(toggled ?? (isPlanExecution && !isResolved));
  let sideBySide = $state(false);
  let replyText = $state('');
  let submitting = $state(false);

  let input = $derived(toolInput as Record<string, unknown>);
  let view = $derived(toolViewOf({ toolName, toolInput, toolView }));
  /** File edits Grove can show as a diff (other edits, such as a notebook
   *  cell, show their raw input). */
  let isEditTool = $derived(toolCategory === 'edit' || (view.kind === 'edit' && (!!view.edits?.length || view.write !== undefined)));
  let isBashTool = $derived(toolCategory === 'bash' || view.kind === 'shell');
  let isExitPlanMode = $derived(isPlanExecution);
  let isWebFetch = $derived(toolCategory === 'web_fetch' || view.kind === 'fetch' || (typeof input?.url === 'string'));
  let filePath = $derived(isEditTool ? (view.path ?? '') : '');
  let bashCommand = $derived(isBashTool ? (view.command ?? String(input?.command ?? '')) : '');
  /** A command the agent only titled (it sent no command text, as Gemini CLI
   *  does): shown as its own description, not as the command. */
  let describedCommand = $derived(isBashTool && !bashCommand ? (view.summary ?? '') : '');
  /** The command another kind of tool is given, such as an MCP server's:
   *  shown even when the call describes itself some other way. */
  let otherCommand = $derived(!isBashTool && !isEditTool && typeof input?.command === 'string' ? input.command : '');
  let fetchUrl = $derived(isWebFetch ? (view.url ?? String(input?.url ?? '')) : '');
  /** A large edit waits for "Show edit", as in the thread (quickEditDiff);
   *  the decision buttons work either way. */
  let quickDiff = $derived(isEditTool ? quickEditDiff(view, filePath) : null);
  let editShown = $state(false);
  let editHeldBack = $derived(!!quickDiff?.large && !editShown);
  /** "Compare line by line" was clicked: work it out in full. */
  let editCompared = $state(false);
  let diffEl = $state<HTMLElement>();
  /** "Show edit" and "Compare line by line" go once pressed: on to the edit. */
  const toDiff = () => void keepFocus(() => diffEl);
  let shownDiff = $derived(!quickDiff || editHeldBack ? null : fullEditDiff(view, filePath, editCompared ? null : quickDiff.diff));
  let diffLines = $derived(shownDiff?.lines ?? []);
  let alwaysAllow = $derived(alwaysAllowLabel(toolName, toolCategory));
  /** "Allow all edits" switches to Edit mode. A thread whose mode accepts
   *  edits already only asks about ones that mode doesn't cover (outside the
   *  worktree), so there the button would change nothing, or the mode. */
  let offersAlways = $derived(toolCategory !== 'edit' || !['acceptEdits', 'readSafe', 'auto'].includes(messageStore.getMode(sessionId)));
  /** What a call other than an edit or command is about, from the view, so
   *  any agent's reads, searches and fetches name their target. */
  let viewTarget = $derived(toolViewSummary(view));
  /** "Approve and start fresh…" clears the conversation, so it asks first. */
  let confirmFresh = $state(false);
  let freshButton = $state<HTMLElement | null>(null);

  let root = $state<HTMLElement>();
  /** What a screen reader says on reaching a button: Deny alone doesn't say what. */
  let about = $derived(`Agent ${approvalRequest(toolName, isPlanExecution ? { ...view, kind: 'plan' } : view)}${viewTarget ? `: ${viewTarget}` : ''}`);

  /** Before the buttons go: answered with the keyboard, it goes on to the
   *  next request, or the message box. */
  function answered() {
    if (keyboardIn(root)) void focusAfterAnswer(sessionId);
  }

  function cancelFresh() {
    confirmFresh = false;
    void keepFocus(() => freshButton);
  }

  /** Answer the prompt. Then, on the Needs me view, the next thread opens
   *  (docs/inbox-plan.md), unless `next` is false. */
  async function decide(kind: 'allow' | 'allowAlways' | 'deny', message?: string, next = true) {
    if (submitting) return;
    answered();
    submitting = true;
    pendingDecision = kind === 'deny' ? 'deny' : 'allow';
    const before = next ? orderBeforeAnswer() : [];
    try {
      const answered = kind === 'deny'
        ? await messageStore.resolvePermission(sessionId, requestId, kind, { message })
        : await messageStore.resolvePermission(sessionId, requestId, kind);
      if (answered && next) openNextAfterAnswer(sessionId, requestId, before);
    } catch (e) {
      console.error(`[PermissionBlock] ${kind} failed:`, e);
      submitting = false;
      pendingDecision = null;
    }
  }

  const approve = () => decide('allow');
  const approveAlways = () => decide('allowAlways');

  /** Clear the conversation and re-send the plan as a fresh prompt */
  async function clearAndExecute() {
    if (!planText || submitting) return;
    answered();
    submitting = true;
    pendingDecision = 'deny';
    try {
      const prompt = `Execute the following plan:\n\n${planText}`;
      await messageStore.resolvePermission(sessionId, requestId, 'deny', { message: PLAN_RESTART_MESSAGE });
      messageStore.clearAndSend(sessionId, prompt);
    } catch (e) {
      console.error('[PermissionBlock] clearAndExecute failed:', e);
      submitting = false;
      pendingDecision = null;
    }
  }

  /** Keep planning with nothing said stays on the thread: the agent waits
   *  to be told what to change. */
  const deny = (message?: string) => decide('deny', message, !isExitPlanMode || !!message);

  async function sendReply() {
    const text = replyText.trim();
    if (!text) return;
    await deny(text);
    replyText = '';
  }

  function handleReplyKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendReply();
    }
  }

  function openInEditor() {
    if (filePath) {
      window.groveBench.openInEditor(sessionId, filePath).catch(() => {});
    }
  }

  function formatInput(inp: unknown): string {
    if (typeof inp === 'string') return inp;
    try { return JSON.stringify(inp, null, 2); }
    catch { return String(inp); }
  }

  function summarizeInput(inp: unknown): string {
    if (typeof inp !== 'object' || inp === null) return '';
    const obj = inp as Record<string, unknown>;
    if (obj.file_path) return String(obj.file_path);
    if (obj.command) return String(obj.command).slice(0, 80);
    return '';
  }

  // For plan execution permissions, use the plan text provided by the adapter.
  // Fallback: walk backwards from this permission to collect preceding assistant text.
  let planText = $derived.by(() => {
    if (!isExitPlanMode) return '';

    // Primary: adapter extracted the plan text
    if (planTextProp) return planTextProp;

    // Fallback: walk backwards to collect assistant text before this permission
    const msgs = messageStore.getMessages(sessionId);
    const parts: string[] = [];
    let foundSelf = false;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (!foundSelf) {
        if (m.kind === 'permission' && m.requestId === requestId) foundSelf = true;
        continue;
      }
      if (m.kind === 'permission') break;
      if (m.kind === 'text') parts.unshift(m.text);
    }
    return parts.join('\n\n');
  });

  // Prefer the authoritative decision from the store, fall back to what we clicked
  let effectiveDecision = $derived(decision ?? pendingDecision);

  let borderColor = $derived(
    isResolved
      ? (effectiveDecision === 'allow' ? 'border-green-400' : 'border-destructive')
      : 'border-status-attention'
  );

  // Grove character: waits with a "?" until answered, then sits still with the outcome.
  let spriteState = $derived<'permission' | 'allowed' | 'denied'>(
    isResolved ? (effectiveDecision === 'allow' ? 'allowed' : 'denied') : 'permission'
  );

  /** A, Shift+A and D answer while this is the open thread's first prompt (A
   *  and D on a plan), once it has been there a moment (PromptKeyGuard). Its buttons show the keys meanwhile. */
  let keysLive = $derived(!isResolved && !submitting && !confirmFresh && promptKeysLive(sessionId, requestId));

  const keyGuard = new PromptKeyGuard();
  $effect(() => keyGuard.setLive(keysLive));

  function handleWindowKeydown(e: KeyboardEvent) {
    if (!keysLive) return;
    const key = promptKey(e);
    const answer = key === 'd' ? () => deny()
      : key !== 'a' ? null
      // Shift, not a key next to A: "always" is hard to take back.
      : !e.shiftKey ? approve
      : isExitPlanMode || !offersAlways ? null : approveAlways;
    if (!answer) return;
    e.preventDefault();
    if (keyGuard.accept()) void answer();
  }

  let labelColor = $derived(
    isResolved
      ? (effectiveDecision === 'allow' ? 'text-green-400' : 'text-destructive')
      : 'text-status-attention'
  );
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<!-- A path whose folders give way before the file's name does. -->
{#snippet fileName(path: string)}
  {@const nameAt = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1}
  <span class="truncate min-w-0 shrink-[9999]">{path.slice(0, nameAt)}</span><span class="truncate min-w-0">{path.slice(nameAt)}</span>
{/snippet}

{#snippet commandText(text: string)}
  {#snippet box(maxHeight: string)}
    <pre class="text-xs text-foreground bg-card/80 border border-border px-3 py-2 mt-1 overflow-x-auto overflow-y-auto font-mono whitespace-pre-wrap break-all" style:max-height={maxHeight}>{text}</pre>
  {/snippet}
  {#if isResolved}
    {@render box('8rem')}
  {:else}
    <ClippedPreview what="command" children={box} />
  {/if}
{/snippet}

<div
  bind:this={root}
  class="py-1 my-1 border-l-4 {borderColor} pl-3"
  role="group"
  aria-label={about}
  data-request={requestId}
  data-waiting={isResolved ? undefined : sessionId}
>
  <div class="flex items-center gap-2 text-xs">
    {#if settingsStore.current.groveCharacters}
      <AgentSprite state={spriteState} seed={sessionId} projectColor={sessionRepoColor(sessionId)} scale={isResolved ? 2 : 3} />
    {/if}
    <span class="{labelColor} font-bold">{isExitPlanMode ? 'plan ready' : 'permission'}</span>
    <span class="text-foreground">{isExitPlanMode ? 'Agent wants to execute the plan' : toolLabel(toolName)}</span>
    {#if isExitPlanMode && planText}
      <Button
        variant="subtle"
        size="2xs"
        onclick={() => markdownPreviewStore.show(planText, 'Proposed plan', sessionId)}
        title="Read the plan in the Focus panel, beside the thread"
      >
        <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>
        Focus
      </Button>
    {/if}
    {#if filePath}
      <button
        onclick={openInEditor}
        class="text-muted-foreground hover:text-primary hover:underline cursor-pointer min-w-0 flex-1 flex text-left"
        title={`${filePath}\nOpen in editor`}
      >{@render fileName(filePath)}</button>
    {:else if !isBashTool}
      {@const named = viewTarget || summarizeInput(toolInput)}
      {@const target = otherCommand && otherCommand.startsWith(named) ? '' : named}
      {#if target && target === view.path}
        <span class="text-muted-foreground min-w-0 flex-1 flex" title={target}>{@render fileName(target)}</span>
      {:else}
        <span class="text-muted-foreground truncate flex-1" title={target}>{target}</span>
      {/if}
    {/if}
    {#if !isResolved && isEditTool && diffLines.length > 0 && !!view.edits?.length}
      <Button
        variant="quiet"
        size="inline"
        onclick={() => sideBySide = !sideBySide}
        class="select-none"
      >
        {sideBySide ? 'unified' : 'side-by-side'}
      </Button>
    {/if}
  </div>

  {#if decisionReason}
    <div class="text-xs text-muted-foreground mt-1">{decisionReason}</div>
  {/if}

  <!-- Command preview for Bash -->
  {#if isBashTool && bashCommand}
    {@render commandText(bashCommand)}
  {:else if describedCommand}
    {@render commandText(describedCommand)}
    <div class="text-caption text-muted-foreground mt-0.5">As the agent describes it. It didn't send the exact command.</div>
  {:else if otherCommand}
    {@render commandText(otherCommand)}
  {/if}

  <!-- URL preview for WebFetch -->
  {#if isWebFetch && fetchUrl}
    <div class="text-xs text-blue-400 font-mono mt-1 {isResolved ? 'truncate' : 'break-all'}" title={fetchUrl}>{fetchUrl}</div>
  {/if}

  <!-- Inline diff preview for Edit/Write (only while awaiting approval) -->
  {#if !isResolved && editHeldBack}
    <div class="mt-1">
      <LargeDiffNotice kind="edit" size={editSize(view)} label={filePath ? `Show edit to ${filePath}` : 'Show edit'} onShow={() => { editShown = true; toDiff(); }} />
    </div>
  {:else if !isResolved && isEditTool && diffLines.length > 0}
    <div class="mt-1" bind:this={diffEl} tabindex="-1">
      {#if shownDiff && !shownDiff.linedUp}<OldThenNewNotice diff={shownDiff} label={filePath ? `Compare edit to ${filePath} line by line` : undefined} onCompare={() => { editCompared = true; toDiff(); }} />{/if}
      <ClippedPreview what="edit">
        {#snippet children(maxHeight)}
          <DiffView lines={diffLines} {sideBySide} {maxHeight} {filePath} deferHighlight />
        {/snippet}
      </ClippedPreview>
    </div>
  {/if}

  {#if isExitPlanMode && planText}
    <Button
      variant="quiet"
      size="inline"
      onclick={() => toggled = !expanded}
      aria-expanded={expanded}
      class="text-xs mt-1"
    >
      {expanded ? 'hide' : 'show'} plan
    </Button>

    {#if expanded}
      <ClippedPreview what="plan">
        {#snippet children(maxHeight)}
          <div class="mt-1 text-sm text-foreground bg-card/50 border border-border p-3 overflow-y-auto" style:max-height={maxHeight}>
            <MarkdownBlock content={planText} {sessionId} />
          </div>
        {/snippet}
      </ClippedPreview>
    {/if}
  {:else if !isEditTool && !isBashTool && !isExitPlanMode}
    <Button
      variant="quiet"
      size="inline"
      onclick={() => toggled = !expanded}
      aria-expanded={expanded}
      class="text-xs mt-1"
    >
      {expanded ? 'hide' : 'show'} details
    </Button>

    {#if expanded}
      <pre class="text-xs text-muted-foreground bg-card p-2 overflow-x-auto max-h-40 overflow-y-auto mt-1">{formatInput(toolInput)}</pre>
    {/if}
  {/if}

  {#if isResolved}
    <div class="text-xs mt-1 {effectiveDecision === 'allow' ? 'text-green-400' : 'text-destructive'}">
      {#if timedOut}
        <span class="text-muted-foreground">no answer after {PERMISSION_TIMEOUT_MINUTES} minutes, so it was denied</span>
      {:else if isExitPlanMode}
        {effectiveDecision === 'allow' ? 'plan approved' : 'kept planning'}
      {:else}
        {effectiveDecision === 'allow' ? 'allowed' : 'denied'}
      {/if}
    </div>
  {:else}
    {#if isExitPlanMode}
      <div class="flex gap-2 mt-2 flex-wrap">
        {#if confirmFresh}
          <!-- Approving the plan answers the agent: done-green, not red. -->
          <Confirm
            class="basis-full"
            message="Clear this thread's messages and start again with only the plan? Your files stay as they are."
            confirm="Clear and start"
            variant="outline-success"
            size="sm"
            busy={submitting}
            oncancel={cancelFresh}
            onconfirm={clearAndExecute}
          />
        {:else}
          <!-- Approving always switches to Edit mode (messageStore.resolvePermission). -->
          <Button variant="outline-success" size="sm" onclick={approve} disabled={submitting} aria-keyshortcuts={keysLive ? 'A' : undefined} title="Approve the plan. The thread switches to Edit mode so the plan's file edits don't each ask; commands still ask.">
            Approve{#if keysLive}<Kbd keys="A" aria-hidden="true" />{/if}
          </Button>
          {#if planText}
            <Button bind:ref={freshButton} variant="subtle" size="sm" onclick={() => confirmFresh = true} disabled={submitting} title="Clear this thread's messages and send the plan as a new first message, so the agent starts with a clean context. Asks first.">
              Approve and start fresh…
            </Button>
          {/if}
          <Button variant="outline-destructive" size="sm" onclick={() => deny()} disabled={submitting} data-waiting-focus aria-keyshortcuts={keysLive ? 'D' : undefined} title="Don't start yet. Type below to say what to change in the plan.">
            Keep planning{#if keysLive}<Kbd keys="D" aria-hidden="true" />{/if}
          </Button>
        {/if}
      </div>
      <div class="flex gap-2 mt-2 items-center">
        <input
          type="text"
          bind:value={replyText}
          onkeydown={handleReplyKeydown}
          placeholder="Reply to continue planning..."
          aria-label="Reply to continue planning"
          class="flex-1 text-xs bg-card border border-border h-8 px-2 py-1 text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary"
        />
        <Button
          variant="subtle"
          size="icon-sm"
          onclick={sendReply}
          disabled={!replyText.trim()}
          title="Send (Enter)"
          aria-label="Send"
        >
          <ArrowUpIcon />
        </Button>
      </div>
    {:else}
      <div class="flex gap-2 mt-2 flex-wrap">
        <Button variant="outline-success" size="sm" onclick={approve} disabled={submitting} aria-keyshortcuts={keysLive ? 'A' : undefined}>
          Allow{#if keysLive}<Kbd keys="A" aria-hidden="true" />{/if}
        </Button>
        {#if offersAlways}
          <Button variant="outline-success" size="sm" onclick={approveAlways} disabled={submitting} title={alwaysAllow.title} aria-keyshortcuts={keysLive ? 'Shift+A' : undefined}>
            {alwaysAllow.label}{#if keysLive}<Kbd keys="Shift+A" aria-hidden="true" />{/if}
          </Button>
        {/if}
        <Button variant="outline-destructive" size="sm" onclick={() => deny()} disabled={submitting} data-waiting-focus aria-keyshortcuts={keysLive ? 'D' : undefined}>
          Deny{#if keysLive}<Kbd keys="D" aria-hidden="true" />{/if}
        </Button>
      </div>
    {/if}
  {/if}
</div>
