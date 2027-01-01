<script lang="ts">
  /** One message as a thread draws it: the conversation's Thread tab, and a
   *  subagent's panel. */
  import { messageStore, type ChatMessage } from '../stores/messages.svelte.js';
  import UserPromptBlock from './UserPromptBlock.svelte';
  import AssistantTextBlock from './AssistantTextBlock.svelte';
  import ToolCallBlock from './ToolCallBlock.svelte';
  import PermissionBlock from './PermissionBlock.svelte';
  import QuestionBlock from './QuestionBlock.svelte';
  import ElicitationBlock from './ElicitationBlock.svelte';
  import FilesKeptBlock from './FilesKeptBlock.svelte';
  import CutOffBlock from './CutOffBlock.svelte';
  import LimitBlock from './LimitBlock.svelte';
  import ThinkingBlock from './ThinkingBlock.svelte';
  import SystemBlock from './SystemBlock.svelte';
  import GitIdentityNotice from './GitIdentityNotice.svelte';
  import MessageActionsButton from './MessageActionsButton.svelte';
  import ImageAttachments from './ImageAttachments.svelte';
  import FilesMadeBlock from './FilesMadeBlock.svelte';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { coveredByPlan } from '$lib/plan-cost.svelte.js';
  import { focusImagesOnly, type MessageViewMode } from '$lib/message-view.js';

  let { sessionId, msg, viewMode, headless = false }: {
    sessionId: string;
    msg: ChatMessage;
    viewMode: MessageViewMode;
    /** A tool call's body only, under its step's line in a Summary turn (TurnStep). */
    headless?: boolean;
  } = $props();
  let summaryMode = $derived(viewMode !== 'detailed');
</script>

{#if msg.kind === 'user'}
  <UserPromptBlock
    {sessionId}
    msgId={msg.id}
    text={msg.text}
    files={msg.files}
    images={msg.images}
    attachments={msg.attachments}
    sentAt={msg.sentAt}
    steer={msg.steer}
    continued={msg.continued}
    onRewind={msg.uuid && !msg.steer ? () => messageStore.openRewindDialog(sessionId, msg.uuid) : undefined}
  />

{:else if msg.kind === 'text'}
  <AssistantTextBlock {sessionId} msgId={msg.id} content={msg.text} />

{:else if msg.kind === 'tool_call' && msg.images?.length && focusImagesOnly(msg, viewMode)}
  <ImageAttachments {sessionId} images={msg.images} class="mb-1" />

{:else if msg.kind === 'tool_call'}
  <ToolCallBlock
    {sessionId}
    toolUseId={msg.toolUseId}
    toolName={msg.toolName}
    toolInput={msg.toolInput}
    toolView={msg.toolView}
    result={msg.result}
    isError={msg.isError}
    pending={msg.pending}
    images={msg.images}
    {summaryMode}
    {headless}
  />

{:else if msg.kind === 'permission'}
  <PermissionBlock
    {sessionId}
    requestId={msg.requestId}
    toolName={msg.toolName}
    toolInput={msg.toolInput}
    resolved={msg.resolved}
    decision={msg.decision}
    timedOut={msg.timedOut}
    unanswered={msg.unanswered}
    decisionReason={msg.decisionReason}
    isPlanExecution={msg.isPlanExecution}
    toolCategory={msg.toolCategory}
    toolView={msg.toolView}
    planText={msg.planText}
  />

{:else if msg.kind === 'question'}
  <QuestionBlock
    {sessionId}
    requestId={msg.requestId}
    questions={msg.questions}
    choicesOnly={msg.choicesOnly}
    resolved={msg.resolved}
    response={msg.response}
    selectedLabels={msg.selectedLabels}
    images={msg.images}
    attachments={msg.attachments}
    unsent={msg.unsent}
    timedOut={msg.timedOut}
  />

{:else if msg.kind === 'elicitation'}
  <ElicitationBlock
    {sessionId}
    requestId={msg.requestId}
    request={msg.request}
    resolved={msg.resolved}
    action={msg.action}
  />

{:else if msg.kind === 'limit'}
  <LimitBlock
    {sessionId}
    requestId={msg.requestId}
    limit={msg.limit}
    used={msg.used}
    reachedAt={msg.reachedAt}
    resolved={msg.resolved}
    decision={msg.decision}
    timedOut={msg.timedOut}
    askedAt={msg.askedAt}
    granted={msg.granted}
  />

{:else if msg.kind === 'thinking'}
  <ThinkingBlock thinking={msg.thinking} />

{:else if msg.kind === 'system'}
  <SystemBlock text={msg.text} variant={msg.level === 'warning' ? 'warning' : 'info'} />

{:else if msg.kind === 'error'}
  <div class="relative group/error">
    <SystemBlock text={msg.text} variant="error" />
    <MessageActionsButton msgId={msg.id} class="absolute right-0 bottom-0 z-10 bg-card group-hover/error:opacity-100" />
  </div>
  {#if msg.auth}
    <Button
      variant="link"
      size="inline"
      class="ml-4 mt-1 text-xs"
      onclick={() => settingsStore.openAt('agents')}
    >
      Open Settings → Agents
    </Button>
  {/if}

{:else if msg.kind === 'git_identity_missing'}
  <GitIdentityNotice />

{:else if msg.kind === 'files_kept'}
  <FilesKeptBlock {sessionId} reason={msg.reason} copy={msg.copy} at={msg.at} />

{:else if msg.kind === 'cut_off'}
  <CutOffBlock {sessionId} message={msg} />

{:else if msg.kind === 'files_made'}
  <FilesMadeBlock {sessionId} files={msg.files} more={msg.more} incomplete={msg.incomplete} />

{:else if msg.kind === 'result'}
  <!-- Focus only shows a turn that ended with errors (isMessageVisible), and
       without its cost and time. -->
  <div class="py-1 border-t border-border mt-1">
    <div class="text-xs text-muted-foreground">
      {msg.isError ? 'completed with errors' : 'done'}
      {#if msg.totalCostUsd !== undefined && viewMode !== 'focus' && coveredByPlan(sessionId) === false}
        <span class="ml-2">${msg.totalCostUsd.toFixed(4)}</span>
      {/if}
      {#if msg.durationMs !== undefined && viewMode !== 'focus'}
        <span class="ml-2">{(msg.durationMs / 1000).toFixed(1)}s</span>
      {/if}
    </div>
    {#if msg.errors?.length}
      <div class="text-xs text-destructive mt-1">{msg.errors.join(', ')}</div>
    {/if}
  </div>
{/if}
