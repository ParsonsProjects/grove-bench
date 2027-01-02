<script lang="ts">
  /**
   * The activity lozenge: a dot and one word for what the agent is doing
   * (the tool's name, Thinking, Writing, Ready, or Needs you, which fills
   * it amber), or only the dot while it is ready for you. It comes last on
   * its side, so nothing shifts as the word changes. The square is the state and the word is the kind, as in the
   * Thread tab. A rate-limit warning puts an amber mark on its corner.
   *
   * Its popup holds the detail the bar used to show: the tools still
   * running (a subagent's open its thread), background tasks (with Stop),
   * the rate limit and memory compaction, the agent's tasks (a list of
   * their own, with a way back), how many files the thread has (which opens
   * the Files tab), and how long the last turn took and what it cost, with
   * links to all threads' usage and the limits (StatusBarLastTurn).
   */
  import { messageStore, type ChatToolCallMessage, type PendingTool } from '../stores/messages.svelte.js';
  import { backgroundTaskStore } from '../stores/backgroundTask.svelte.js';
  import { subagentPanelStore } from '../stores/subagentPanel.svelte.js';
  import { isAgentCall } from '../lib/message-view.js';
  import { lastTurnFailed } from '../lib/turns.js';
  import { rateLimitStore } from '../stores/rateLimit.svelte.js';
  import { memoryStore } from '../stores/memory.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { threadItemsStore } from '../stores/threadItems.svelte.js';
  import { formatResetTime } from '../lib/reset-time.js';
  import { formatTokens } from '../lib/context-usage.js';
  import { whileShown } from '../lib/while-shown.js';
  import { keepFocus } from '../lib/return-focus.js';
  import { focusWaitingRequest } from '../lib/waiting-request.js';
  import { lozenge, lozengeMark } from '../lib/lozenge.js';
  import { clockNow } from '../lib/second-clock.js';
  import { taskProgress } from '../../shared/thread-items.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import { menuItem } from '$lib/components/ui/menu/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
  import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
  import StatusBarPopover from './StatusBarPopover.svelte';
  import StatusBarTasks from './StatusBarTasks.svelte';
  import StatusBarLastTurn from './StatusBarLastTurn.svelte';
  import { errorMessage } from '../../shared/error-message.js';

  let { sessionId }: { sessionId: string } = $props();

  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  /** A permission prompt or question is waiting on the user. */
  let needsInput = $derived(messageStore.needsInput(sessionId));
  let activity = $derived(messageStore.getActivity(sessionId));

  // Every conversation's status bar is mounted, hidden but for the open
  // one's. The lists below go over the whole thread, so a hidden one keeps
  // what it last showed until it's open again.
  let threadOpen = $derived(store.activeSessionId === sessionId);
  let pendingTools = $derived.by(whileShown(() => threadOpen, () => messageStore.getPendingTools(sessionId)));
  /** All of them are subagents' calls: the conversation itself may be idle. */
  let onlySubagentTools = $derived(pendingTools.length > 0 && pendingTools.every((t) => t.inSubagent));
  let rateLimit = $derived(rateLimitStore.get(sessionId));
  let showRateLimit = $derived(!!rateLimit && rateLimit.status !== 'allowed');
  let rateLimited = $derived(rateLimit?.status === 'rejected');
  /** Memory compaction running for this session's repo. */
  let memoryCompacting = $derived.by(() => {
    const repo = store.sessions.find((s) => s.id === sessionId)?.repoPath;
    if (!repo) return false;
    return memoryStore.compacting && memoryStore.compactingRepo === repo;
  });
  /** Not a foreground shell the turn waits on, as the sidebar's badge. */
  let backgroundTasks = $derived(backgroundTaskStore.listed(sessionId));
  /** The Agent calls in the conversation, so a background subagent's task
   *  can open its thread. */
  let agentCalls = $derived.by(whileShown(() => threadOpen, () => new Set(
    messageStore.getMessages(sessionId).filter(isAgentCall).map((m) => (m as ChatToolCallMessage).toolUseId),
  )));
  let runningBgTasks = $derived(backgroundTasks.filter((t) => t.status === 'running'));
  let bgTaskStopError = $state('');

  // The thread's tasks and files load the first time it is the open thread
  // (every pane is mounted, and a hidden one needn't ask), then stay current
  // with its live events.
  $effect(() => {
    if (threadOpen) threadItemsStore.ensure(sessionId);
  });
  let items = $derived(threadItemsStore.get(sessionId));
  let tasks = $derived(items?.tasks ?? []);
  let files = $derived(items?.files ?? []);
  let progress = $derived(taskProgress(tasks));

  let failed = $derived(lastTurnFailed(messageStore.getMessages(sessionId), messageStore.hasOlderEvents(sessionId)));

  type Now = {
    word: string;
    /** The word's colour; the dot carries the state. */
    wordClass: string;
    dot: 'working' | 'attention' | 'error' | 'muted';
    /** A line under the word in the popup, when the word needs one. */
    sentence?: string;
  };

  /** The lozenge's word, most pressing first: an answer the agent waits
   *  for, then what it is doing, then work still going on without it. */
  let now = $derived.by((): Now => {
    if (needsInput) {
      return { word: 'Needs you', wordClass: '', dot: 'attention', sentence: 'The agent is waiting for your answer in the thread.' };
    }
    if (isRunning) {
      if (activity.activity === 'thinking') return { word: 'Thinking', wordClass: 'text-purple-400', dot: 'working' };
      if (activity.activity === 'tool_starting') return { word: activity.toolName ?? 'Tool', wordClass: 'text-yellow-400', dot: 'working' };
      if (activity.activity === 'generating') return { word: 'Writing', wordClass: 'text-status-working', dot: 'working' };
      return { word: 'Working', wordClass: 'text-status-working', dot: 'working' };
    }
    if (onlySubagentTools) return { word: 'Subagent', wordClass: 'text-yellow-400', dot: 'working', sentence: 'A subagent is still running a tool.' };
    if (runningBgTasks.length > 0) return { word: 'Background', wordClass: 'text-status-working', dot: 'working', sentence: 'A background task is still running.' };
    if (memoryCompacting) return { word: 'Compacting', wordClass: 'text-status-working', dot: 'working', sentence: 'Project memory is being compacted.' };
    if (rateLimited) return { word: 'Rate limited', wordClass: 'text-red-400', dot: 'error' };
    if (failed) return { word: 'Error', wordClass: 'text-status-error', dot: 'error', sentence: 'The last turn ended with an error. Send a message to carry on.' };
    return { word: 'Ready', wordClass: '', dot: 'muted', sentence: 'Ready for your next message.' };
  });
  /** The current tool's running time, shown in the popup. */
  let toolSeconds = $derived(
    threadOpen && isRunning && !needsInput && activity.activity === 'tool_starting' ? messageStore.getToolSeconds(sessionId, activity.toolUseId, clockNow()) : 0,
  );
  /** A rate-limit warning the word doesn't already say. */
  let rateMark = $derived(showRateLimit && now.word !== 'Rate limited');

  let open = $state(false);
  /** The popup's page: the summary, or the task list. */
  let view = $state<'summary' | 'tasks'>('summary');
  $effect(() => { if (!open) view = 'summary'; });

  let backButton = $state<HTMLElement | null>(null);
  let tasksRow = $state<HTMLElement | null>(null);
  /** Turn the page. What was pressed goes with the old one. */
  function show(page: typeof view) {
    view = page;
    void keepFocus(() => (page === 'tasks' ? backButton : tasksRow));
  }

  let lozengeTitle = $derived(
    `${now.word}${toolSeconds ? ` (${toolSeconds}s)` : ''}${rateMark ? ', rate limit warning' : ''}. Click for tools, background tasks, tasks, files and usage`,
  );

  async function stopBgTask(taskId: string) {
    bgTaskStopError = '';
    try {
      await backgroundTaskStore.stop(sessionId, taskId);
    } catch (err) {
      bgTaskStopError = errorMessage(err);
    }
  }

  let bgTasksEl = $state<HTMLElement | null>(null);
  let lozengeButton = $state<HTMLElement | null>(null);
  /** The row goes with its button: on to the task that took its place. */
  function dismissBgTask(taskId: string, index: number) {
    backgroundTaskStore.remove(sessionId, taskId);
    void keepFocus(() => {
      const left = bgTasksEl?.querySelectorAll('[data-task-action]');
      return left?.[Math.min(index, left.length - 1)];
    }, () => lozengeButton);
  }

  // Hidden, the popup's lists keep what they last showed (whileShown), so
  // close it rather than have it come back open and out of date.
  $effect(() => { if (!threadOpen) open = false; });

  function openSubagent(toolUseId: string) {
    open = false;
    subagentPanelStore.show(sessionId, toolUseId);
  }

  function openFiles() {
    open = false;
    messageStore.setActiveTab(sessionId, 'files');
  }

  function showThread() {
    open = false;
    void focusWaitingRequest(sessionId);
  }
</script>

{#snippet pendingTool(task: PendingTool)}
  <Pulse size="xs" />
  <span class="text-yellow-400 font-medium shrink-0">{task.toolName}</span>
  <span class="text-muted-foreground truncate flex-1">{task.summary}</span>
  {#if task.inSubagent}
    <span class="text-muted-foreground shrink-0">in {task.inSubagent}</span>
  {/if}
  {@const seconds = messageStore.getToolSeconds(sessionId, task.toolUseId, clockNow())}
  {#if seconds > 0}
    <span class="text-muted-foreground shrink-0">{seconds}s</span>
  {/if}
{/snippet}

<StatusBarPopover bind:open label="Activity" panelClass="w-80 max-h-[70vh] overflow-y-auto" testid="activity-popup">
  {#snippet trigger()}
    <button
      bind:this={lozengeButton}
      onclick={() => (open = !open)}
      class={lozenge({ tone: needsInput ? 'attention' : 'default', open, class: 'max-w-24 @xl:max-w-32' })}
      aria-label="Activity: {now.word}"
      title={lozengeTitle}
      aria-haspopup="dialog"
      aria-expanded={open}
      data-testid="activity"
    >
      <Pulse tone={now.dot} size="xs" motion={now.dot === 'working' || now.dot === 'attention' ? 'pulse' : 'none'} />
      <!-- Nothing to say while it waits for you to type: only the square. -->
      {#if now.word !== 'Ready'}<span class="truncate {now.wordClass} hidden {needsInput ? '@xs:inline' : '@md:inline'}">{now.word}</span>{/if}
      {#if rateMark}<span class={lozengeMark}></span>{/if}
    </button>
  {/snippet}

  {#if view === 'tasks' && tasks.length > 0}
    <button bind:this={backButton} class="flex items-center gap-0.5 mb-2 text-muted-foreground hover:text-foreground transition-colors" onclick={() => show('summary')}>
      <ChevronLeftIcon class="size-3" />Activity
    </button>
    <StatusBarTasks {sessionId} {tasks} eventIndex={items?.tasksEventIndex ?? null} onjump={() => (open = false)} />
  {:else}
    <!-- What the agent is doing, in words. -->
    <div class="flex items-center gap-1.5 min-w-0" data-testid="activity-now">
      <Pulse tone={now.dot} size="xs" motion={now.dot === 'working' || now.dot === 'attention' ? 'pulse' : 'none'} />
      <span class="font-medium {now.wordClass || 'text-foreground'}">{now.word}</span>
      {#if toolSeconds > 0}<span class="text-muted-foreground">{toolSeconds}s</span>{/if}
    </div>
    {#if now.sentence}
      <div class="mt-1 flex items-center gap-2">
        <p class="flex-1 text-muted-foreground">{now.sentence}</p>
        {#if needsInput}
          <Button variant="subtle" size="2xs" onclick={showThread}>Show</Button>
        {/if}
      </div>
    {/if}

    {#if (rateLimit && showRateLimit) || memoryCompacting}
      <div class="mt-2 space-y-1">
        {#if rateLimit && showRateLimit}
          <div class="flex items-center gap-1.5 {rateLimited ? 'text-red-400' : 'text-amber-500'}" data-testid="rate-limit">
            <Pulse tone={rateLimited ? 'error' : 'attention'} size="xs" />
            {rateLimited ? 'Rate limited' : 'Rate limit warning'}
            {#if rateLimit.utilization}({Math.round(rateLimit.utilization * 100)}%){/if}
            {#if rateLimit.resetsAt}
              <span class="text-muted-foreground" title={new Date(rateLimit.resetsAt * 1000).toLocaleString()}>
                resets {formatResetTime(rateLimit.resetsAt)}
              </span>
            {/if}
          </div>
        {/if}
        {#if memoryCompacting}
          <button
            onclick={() => { open = false; memoryStore.openPanelOn(memoryStore.compactingRepo); }}
            class="flex items-center gap-1.5 text-status-working hover:text-foreground transition-colors"
            title="Project memory is being compacted: click to open the memory panel"
          >
            <Pulse tone="current" size="xs" />
            Compacting memory
          </button>
        {/if}
      </div>
    {/if}

    {#if pendingTools.length > 0}
      <div class="mt-3 pt-2 border-t border-border">
        <SectionLabel class="mb-1">{onlySubagentTools ? 'Subagent tools' : 'Tools'} running</SectionLabel>
        <!-- Out to the panel's edges, so a row to pick can reach them
             without the list scrolling sideways. -->
        <div class="space-y-1.5 max-h-48 overflow-y-auto -mx-3 px-3">
          {#each pendingTools as task, i (i)}
            {#if task.subagentCall}
              {@const call = task.subagentCall}
              <!-- A row to pick, like a menu's, its text in line with the
                   rows that can't be opened. -->
              <button
                onclick={() => openSubagent(call)}
                class={menuItem({ class: '-mx-2.5 w-[calc(100%+1.25rem)]' })}
                title="Open this subagent's thread"
              >
                {@render pendingTool(task)}
                <span class="text-muted-foreground shrink-0">&rsaquo;</span>
              </button>
            {:else}
              <div class="flex items-center gap-2">
                {@render pendingTool(task)}
              </div>
            {/if}
          {/each}
        </div>
      </div>
    {/if}

    {#if backgroundTasks.length > 0}
      <div class="mt-3 pt-2 border-t border-border">
        <SectionLabel class="mb-1">Background tasks</SectionLabel>
        {#if bgTaskStopError}
          <Notice tone="danger" class="mb-2 break-words">Could not stop task: {bgTaskStopError}</Notice>
        {/if}
        <div bind:this={bgTasksEl} class="space-y-2 max-h-64 overflow-y-auto">
          {#each backgroundTasks as task, i (task.taskId)}
            <div class="border border-border/50 p-2">
              <div class="flex items-center gap-2 mb-1">
                {#if task.status === 'running'}
                  <span class="w-1.5 h-1.5 bg-status-working animate-pulse shrink-0"></span>
                {:else if task.status === 'completed'}
                  <span class="w-1.5 h-1.5 bg-green-500 shrink-0"></span>
                {:else}
                  <span class="w-1.5 h-1.5 bg-red-500 shrink-0"></span>
                {/if}
                {#if task.toolUseId && agentCalls.has(task.toolUseId)}
                  {@const call = task.toolUseId}
                  <!-- The arrow stays in view however long the name. -->
                  <button
                    onclick={() => openSubagent(call)}
                    class="group/open flex items-center gap-1 min-w-0 flex-1 text-left"
                    title="Open this subagent's thread"
                  >
                    <span class="text-foreground font-medium truncate group-hover/open:underline">{task.description || 'Background task'}</span>
                    <span class="text-muted-foreground shrink-0">&rsaquo;</span>
                  </button>
                {:else}
                  <span class="text-foreground font-medium truncate flex-1">{task.description || 'Background task'}</span>
                {/if}
                <span class="text-muted-foreground shrink-0 capitalize">{task.status}</span>
                <!-- One button: it keeps the keyboard as the task stops. -->
                <Button
                  variant={task.status === 'running' ? 'quiet-destructive' : 'quiet'}
                  size="icon-2xs"
                  onclick={() => (task.status === 'running' ? stopBgTask(task.taskId) : dismissBgTask(task.taskId, i))}
                  busy={task.status === 'running' && task.stopping}
                  class="aria-disabled:cursor-wait"
                  title={task.status !== 'running' ? 'Dismiss' : task.stopping ? 'Stopping…' : 'Stop task'}
                  aria-label={task.status !== 'running' ? 'Dismiss' : task.stopping ? 'Stopping task' : 'Stop task'}
                  data-task-action
                >
                  {#if task.status === 'running'}
                    <svg class="w-3 h-3" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><rect x="2" y="2" width="8" height="8" /></svg>
                  {:else}
                    <XIcon />
                  {/if}
                </Button>
              </div>
              {#if task.summary || (task.status === 'running' && task.step)}
                <p class="text-muted-foreground text-micro mb-1 line-clamp-2">{task.summary || task.step}</p>
              {/if}
              <div class="flex items-center gap-3 text-micro text-muted-foreground">
                {#if task.lastToolName}
                  <span class="text-yellow-400">{task.lastToolName}</span>
                {/if}
                {#if task.toolUses > 0}
                  <span>{task.toolUses} tool use{task.toolUses !== 1 ? 's' : ''}</span>
                {/if}
                {#if task.totalTokens > 0}
                  <span>{formatTokens(task.totalTokens)} tokens</span>
                {/if}
                {#if task.durationMs > 0}
                  <span>{(task.durationMs / 1000).toFixed(1)}s</span>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    {#if tasks.length > 0 || files.length > 0}
      <!-- Each opens its list in the popup, with a way back. -->
      <div class="mt-3 pt-1 border-t border-border -mx-3">
        {#if tasks.length > 0}
          <button bind:this={tasksRow} onclick={() => show('tasks')} class={menuItem({ class: 'px-3 justify-between' })} title="The agent's to-do list">
            <span class="text-muted-foreground">Tasks</span>
            <span class="flex items-center gap-1 text-foreground">{progress.done} of {progress.total} done<ChevronRightIcon class="size-3 text-muted-foreground" /></span>
          </button>
        {/if}
        {#if files.length > 0}
          <button onclick={openFiles} class={menuItem({ class: 'px-3 justify-between' })} title="Files you attached, the agent made, and tools returned (Alt+7)">
            <span class="text-muted-foreground">Files</span>
            <span class="flex items-center gap-1 text-foreground">{files.length} file{files.length === 1 ? '' : 's'}<ChevronRightIcon class="size-3 text-muted-foreground" /></span>
          </button>
        {/if}
      </div>
    {/if}

    <div class="mt-3 pt-2 border-t border-border">
      <StatusBarLastTurn {sessionId} active={open} onclose={() => (open = false)} />
    </div>
  {/if}
</StatusBarPopover>
