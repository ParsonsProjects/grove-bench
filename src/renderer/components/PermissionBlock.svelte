<script lang="ts">
  import { untrack } from 'svelte';
  import { messageStore } from '../stores/messages.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Confirm } from '$lib/components/ui/confirm/index.js';
  import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
  import ClippedPreview from './ClippedPreview.svelte';
  import EditPreview from './EditPreview.svelte';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { visibleText } from '../lib/visible-text.js';
  import { openFileInEditor } from '$lib/worktree-files.js';
  import { approvalRequest, toolLabel } from '$lib/tool-names.js';
  import { focusAfterAnswer, keyboardIn } from '$lib/waiting-request.js';
  import { keepFocus } from '$lib/return-focus.js';
  import MarkdownBlock from './MarkdownBlock.svelte';
  import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { store as sessionStore } from '../stores/sessions.svelte.js';
  import AgentSprite from './AgentSprite.svelte';
  import { sessionRepoColor } from '../lib/session-repo-color.js';
  import { alwaysAllowLabel } from '../lib/always-allow.js';
  import { loadTyped, saveTyped } from '../lib/typed-text.js';
  import { PERMISSION_TIMEOUT_MINUTES, PLAN_RESTART_MESSAGE } from '../../shared/types.js';
  import { toolViewOf, toolViewSummary, type ToolFileEdit, type ToolView } from '../../shared/tool-view.js';

  let {
    sessionId,
    requestId,
    toolName,
    toolInput,
    resolved,
    decision,
    timedOut = false,
    unanswered = false,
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
    /** Its call failed with no answer logged. */
    unanswered?: boolean;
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
  /** The plan or details, opened or closed by hand (expanded). */
  let toggled = $state<boolean | null>(null);
  let sideBySide = $state(false);
  /** Kept over a reload or a crash, until the plan is answered. */
  let replyText = $state(untrack(() => {
    const saved = resolved ? null : loadTyped(sessionId, requestId);
    return typeof saved === 'string' ? saved : '';
  }));
  $effect(() => {
    if (!isResolved) saveTyped(sessionId, requestId, replyText, 'reply');
  });
  let submitting = $state(false);

  let input = $derived(toolInput as Record<string, unknown>);
  let view = $derived(toolViewOf({ toolName, toolInput, toolView }));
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
  /** The files the call names after the first, each with its change when the
   *  agent sent it. */
  let moreFiles = $derived((view.morePaths ?? []).map((path): ToolFileEdit => view.moreEdits?.find((e) => e.path === path) ?? { path }));
  const hasDiff = (file: Omit<ToolFileEdit, 'path'>) => !!file.write || !!file.edits?.some((e) => e.oldText !== e.newText);
  /** The diffs show all an edit does. Not a notebook cell, a move or a
   *  patch, or a file left empty: those show their raw input. */
  let diffsShowAll = $derived(isEditTool && hasDiff(view) && moreFiles.every(hasDiff));
  let diffShown = $state(false);
  /** A plan, or an edit no diff shows whole, shows until it's answered:
   *  Approve sits right under it. */
  let expanded = $derived(toggled ?? ((isPlanExecution || (isEditTool && !diffsShowAll)) && !isResolved));
  let alwaysAllow = $derived(alwaysAllowLabel(toolName, toolCategory));
  /** "Allow all edits" switches to Edit mode. A thread whose mode accepts
   *  edits already only asks about ones that mode doesn't cover (outside the
   *  worktree), so there the button would change nothing, or the mode. */
  let offersAlways = $derived(toolCategory !== 'edit' || !['acceptEdits', 'readSafe', 'auto'].includes(messageStore.getMode(sessionId)));
  /** What a call other than an edit or command is about, from the view, so
   *  any agent's reads, searches and fetches name their target. */
  let viewTarget = $derived(toolViewSummary(view));
  /** It holds characters visibleText shows as codes. In the JSON control
   *  characters are escaped already, so the command is looked at too. */
  let hasHidden = $derived(!isExitPlanMode && [formatInput(toolInput), formatInput(view), bashCommand, otherCommand].some((t) => visibleText(t) !== t));
  /** "Approve and start fresh…" clears the conversation, so it asks first. */
  let confirmFresh = $state(false);
  let freshButton = $state<HTMLElement | null>(null);

  let root = $state<HTMLElement>();
  /** What a screen reader says on reaching a button: Deny alone doesn't say what. */
  let about = $derived(`Agent ${approvalRequest(toolName, isPlanExecution ? { ...view, kind: 'plan' } : view)}${viewTarget ? `: ${visibleText(viewTarget)}` : ''}${moreFiles.length > 0 ? `, and ${moreFiles.length} more` : ''}`);

  /** Before the buttons go: answered with the keyboard, it goes on to the
   *  next request, or the message box. */
  function answered() {
    if (keyboardIn(root)) void focusAfterAnswer(sessionId);
  }

  function cancelFresh() {
    confirmFresh = false;
    void keepFocus(() => freshButton);
  }

  async function approve() {
    if (submitting) return;
    answered();
    submitting = true;
    pendingDecision = 'allow';
    try {
      await messageStore.resolvePermission(sessionId, requestId, 'allow');
    } catch (e) {
      console.error('[PermissionBlock] approve failed:', e);
      submitting = false;
      pendingDecision = null;
    }
  }

  async function approveAlways() {
    if (submitting) return;
    answered();
    submitting = true;
    pendingDecision = 'allow';
    try {
      await messageStore.resolvePermission(sessionId, requestId, 'allowAlways');
    } catch (e) {
      console.error('[PermissionBlock] approveAlways failed:', e);
      submitting = false;
      pendingDecision = null;
    }
  }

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

  async function deny(message?: string) {
    if (submitting) return;
    answered();
    submitting = true;
    pendingDecision = 'deny';
    try {
      await messageStore.resolvePermission(sessionId, requestId, 'deny', { message });
    } catch (e) {
      console.error('[PermissionBlock] deny failed:', e);
      submitting = false;
      pendingDecision = null;
    }
  }

  async function sendReply() {
    const text = replyText.trim();
    if (!text || submitting) return;
    if (agentsStore.supports(sessionStore.sessions.find((s) => s.id === sessionId)?.agentType, 'denyMessages')) {
      await deny(text);
    } else {
      await deny();
      messageStore.submitReply(sessionId, text);
    }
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
      openFileInEditor(sessionId, filePath);
    }
  }

  function formatInput(inp: unknown): string {
    if (typeof inp === 'string') return inp;
    try { return JSON.stringify(inp, null, 2); }
    catch { return String(inp); }
  }

  /** The raw input, its strings' line breaks as breaks (a backslash and an
   *  n in the text itself still show as an escape). */
  let details = $derived(visibleText(formatInput(toolInput).replace(/\\(\\|n)/g, (m, c) => (c === 'n' ? '\n' : m))));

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

  let labelColor = $derived(
    isResolved
      ? (effectiveDecision === 'allow' ? 'text-green-400' : 'text-destructive')
      : 'text-status-attention'
  );
</script>

<!-- A path: whole while it waits for an answer, then on one line, where its
     folders give way before the file's name does. -->
{#snippet fileName(path: string)}
  {@const nameAt = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1}
  {#if isResolved}
    <span class="truncate min-w-0 shrink-[9999]">{path.slice(0, nameAt)}</span><span class="truncate min-w-0">{path.slice(nameAt)}</span>
  {:else}
    <span class="min-w-0 break-all">{path.slice(0, nameAt)}<span>{path.slice(nameAt)}</span></span>
  {/if}
{/snippet}

{#snippet commandText(text: string)}
  {#snippet box(maxHeight: string)}
    <pre class="text-xs text-foreground bg-card/80 border border-border px-3 py-2 mt-1 overflow-x-auto overflow-y-auto font-mono whitespace-pre-wrap break-all" style:max-height={maxHeight}>{visibleText(text)}</pre>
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
    <span class="text-foreground">{isExitPlanMode ? 'Agent wants to execute the plan' : visibleText(toolLabel(toolName))}</span>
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
        title={`${visibleText(filePath)}\nOpen in editor`}
      >{@render fileName(visibleText(filePath))}</button>
    {:else if !isBashTool}
      {@const named = viewTarget || summarizeInput(toolInput)}
      {@const target = otherCommand && otherCommand.startsWith(named) ? '' : named}
      {#if target && target === view.path}
        <span class="text-muted-foreground min-w-0 flex-1 flex" title={visibleText(target)}>{@render fileName(visibleText(target))}</span>
      {:else}
        <span class="text-muted-foreground truncate flex-1" title={visibleText(target)}>{visibleText(target)}</span>
      {/if}
    {/if}
    {#if !isResolved && isEditTool && diffShown && !!view.edits?.length}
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
    <div class="text-xs text-muted-foreground mt-1">{visibleText(decisionReason)}</div>
  {/if}

  {#if !isResolved && hasHidden}
    <Notice tone="warning" class="mt-1">
      <p>This has characters that don't show, or that change the order text shows in. They are written here as codes, such as <span class="font-mono">{'<U+202E>'}</span>. Check it does what it says before you allow it.</p>
    </Notice>
  {/if}

  <!-- Command preview for Bash -->
  {#if isBashTool && bashCommand}
    {@render commandText(bashCommand)}
    {#if view.otherFolder !== undefined}
      <div class="text-xs text-muted-foreground mt-1">
        {#if view.otherFolder}
          Runs in another folder: <span class="font-mono text-foreground break-all">{visibleText(view.otherFolder)}</span>
        {:else}
          The agent doesn't say which folder this runs in.
        {/if}
      </div>
    {/if}
  {:else if describedCommand}
    {@render commandText(describedCommand)}
    <div class="text-caption text-muted-foreground mt-0.5">As the agent describes it. It didn't send the exact command.</div>
  {:else if otherCommand}
    {@render commandText(otherCommand)}
  {/if}

  <!-- URL preview for WebFetch -->
  {#if isWebFetch && fetchUrl}
    <div class="text-xs text-blue-400 font-mono mt-1 {isResolved ? 'truncate' : 'break-all'}" title={visibleText(fetchUrl)}>{visibleText(fetchUrl)}</div>
  {/if}

  <!-- Inline diff preview for Edit/Write (only while awaiting approval) -->
  {#if !isResolved && isEditTool}
    <EditPreview file={{ path: filePath, edits: view.edits, write: view.write }} {sideBySide} bind:shown={diffShown} />
  {/if}
  <!-- Every other file it names, with its change. -->
  {#each moreFiles as file, i (i)}
    <div class="text-xs text-muted-foreground mt-1 break-all">also {visibleText(file.path)}</div>
    {#if !isResolved && isEditTool}<EditPreview {file} {sideBySide} />{/if}
  {/each}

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
  {:else if (isEditTool ? !diffsShowAll : !isBashTool) && !isExitPlanMode}
    {#if isEditTool && view.summary}
      <div class="text-xs text-foreground mt-1 break-all">{visibleText(view.summary)} <span class="text-muted-foreground">(as the agent describes it)</span></div>
    {/if}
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
      {#if isEditTool && !isResolved}
        <ClippedPreview what="edit">
          {#snippet children(maxHeight)}
            <pre class="text-xs text-foreground bg-card p-2 overflow-y-auto whitespace-pre-wrap break-all mt-1" style:max-height={maxHeight}>{details}</pre>
          {/snippet}
        </ClippedPreview>
      {:else}
        <pre class="text-xs text-muted-foreground bg-card p-2 overflow-x-auto max-h-40 overflow-y-auto mt-1">{details}</pre>
      {/if}
    {/if}
  {/if}

  {#if isResolved}
    <div class="text-xs mt-1 {effectiveDecision === 'allow' ? 'text-green-400' : 'text-destructive'}">
      {#if timedOut}
        <span class="text-muted-foreground">no answer after {PERMISSION_TIMEOUT_MINUTES} minutes, so it was denied</span>
      {:else if unanswered}
        <span class="text-muted-foreground">not answered</span>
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
          <Button variant="outline-success" size="sm" onclick={approve} disabled={submitting} title="Approve the plan. The thread switches to Edit mode so the plan's file edits don't each ask; commands still ask.">
            Approve
          </Button>
          {#if planText}
            <Button bind:ref={freshButton} variant="subtle" size="sm" onclick={() => confirmFresh = true} disabled={submitting} title="Clear this thread's messages and send the plan as a new first message, so the agent starts with a clean context. Asks first.">
              Approve and start fresh…
            </Button>
          {/if}
          <Button variant="outline-destructive" size="sm" onclick={() => deny()} disabled={submitting} data-waiting-focus title="Don't start yet. Type below to say what to change in the plan.">
            Keep planning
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
        <Button variant="outline-success" size="sm" onclick={approve} disabled={submitting}>
          Allow
        </Button>
        {#if offersAlways}
          <Button variant="outline-success" size="sm" onclick={approveAlways} disabled={submitting} title={alwaysAllow.title}>
            {alwaysAllow.label}
          </Button>
        {/if}
        <Button variant="outline-destructive" size="sm" onclick={() => deny()} disabled={submitting} data-waiting-focus>
          Deny
        </Button>
      </div>
    {/if}
  {/if}
</div>
