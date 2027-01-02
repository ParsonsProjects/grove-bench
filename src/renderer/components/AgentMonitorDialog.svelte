<script lang="ts">
  /**
   * The agent monitor: every open thread in every project, what its agent
   * and subagents are doing, and the shells and monitors it left running,
   * with a way to stop each and to jump to it. Opened from the title bar
   * (AgentMonitorTrigger) or Ctrl+Shift+A; loads on first use (App.svelte).
   *
   * Its rows are agentMonitorStore's snapshot, read again every second while
   * it is open. Processes and memory aren't here yet: they need sampling in
   * main (docs/agent-monitor-plan.md).
   */
  import { untrack } from 'svelte';
  import { agentMonitorStore as monitor, MONITOR_REFRESH_MS, type MonitorSelection } from '../stores/agentMonitor.svelte.js';
  import { isActive, keepFinished, searchText, type MonitorThread } from '../lib/agent-monitor.js';
  import { AGENT_SPRITES } from '../lib/agent-sprite.js';
  import { triageForSprite } from '../lib/session-triage.js';
  import { moveFocus } from '../lib/return-focus.js';
  import { heldFocus, nearestLeft, type HeldFocus } from '../lib/list-focus.js';
  import { navStep } from '../lib/thread-list-nav.js';
  import AgentMonitorDoing from './AgentMonitorDoing.svelte';
  import AgentMonitorDetail from './AgentMonitorDetail.svelte';
  import StatusDot from './StatusDot.svelte';
  import * as Dialog from '$lib/components/ui/dialog/index.js';
  import * as Segmented from '$lib/components/ui/segmented/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Input } from '$lib/components/ui/input/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import ActivityIcon from '@lucide/svelte/icons/activity';
  import BotIcon from '@lucide/svelte/icons/bot';
  import EyeIcon from '@lucide/svelte/icons/eye';
  import SearchIcon from '@lucide/svelte/icons/search';
  import TerminalIcon from '@lucide/svelte/icons/terminal';
  import XIcon from '@lucide/svelte/icons/x';

  // Read the threads now and every second while open. untrack: refresh reads
  // every thread's state, which this effect mustn't rerun on.
  $effect(() => {
    if (!monitor.open) return;
    untrack(() => {
      // Nothing from the last time it was open: a list that goes with the
      // pointer in it doesn't say that the pointer left.
      pointerInList = false;
      drawn = { filter: '', rows: [] };
      navKey = null;
      moves = [];
      onPointerLeave();
      monitor.refresh();
      // The side pane is on the first row from the start, and stays on it: its
      // buttons never become another thread's unless you pick one.
      if (!monitor.selection && rows[0]) monitor.selection = { kind: 'thread', threadId: rows[0].id };
    });
    const timer = setInterval(() => monitor.refresh(), MONITOR_REFRESH_MS);
    return () => clearInterval(timer);
  });

  /** Name | Doing now | Stop */
  const COLS = 'grid grid-cols-[minmax(14rem,1fr)_minmax(0,1.6fr)_1.25rem] items-center gap-x-3';

  let q = $derived(monitor.query.trim().toLowerCase());
  let shown = $derived(monitor.threads.filter((t) => (monitor.show === 'all' || isActive(t)) && (!q || searchText(t).includes(q))));
  let bodyEl = $state<HTMLDivElement | null>(null);
  let listEl = $state<HTMLDivElement | null>(null);
  let pointerInList = false;
  let drawn: { filter: string; rows: MonitorThread[] } = { filter: '', rows: [] };
  /** `shown`, with what has finished or stopped matching the filter while the
   *  pointer or the keyboard is in the list. Not what a new filter leaves
   *  out. Looked at again with each refresh, so that is when they go. */
  let rows = $derived.by(() => {
    const filter = `${monitor.show} ${q}`;
    const inList = pointerInList || !!listEl?.contains(document.activeElement);
    const before = inList && drawn.filter === filter ? drawn.rows : [];
    drawn = { filter, rows: keepFinished(before, shown, monitor.threads, Date.now()) };
    return drawn.rows;
  });
  /** Grouped by project, in the order the threads come. */
  let projects = $derived.by(() => {
    const byRepo = new Map<string, MonitorThread[]>();
    for (const t of rows) byRepo.set(t.repoPath, [...(byRepo.get(t.repoPath) ?? []), t]);
    return [...byRepo.values()];
  });

  // Counted as the title bar and the sidebar's chips count them (starting up
  // and installing are working too), so the three agree.
  let working = $derived(monitor.threads.filter((t) => triageForSprite(t.state) === 'working').length);
  let waiting = $derived(monitor.threads.filter((t) => triageForSprite(t.state) === 'needs-you').length);
  let subagents = $derived(monitor.threads.reduce((n, t) => n + t.subagents.length, 0));
  let shells = $derived(monitor.threads.reduce((n, t) => n + t.shells.length, 0));

  /** What the side pane shows. */
  let selection = $derived(monitor.selection);

  const rowKey = (s: MonitorSelection): string =>
    `${s.kind} ${s.threadId} ${s.kind === 'subagent' ? s.toolUseId : s.kind === 'shell' ? s.taskId : ''}`;
  let selectedKey = $derived(selection && rowKey(selection));
  const isSelected = (s: MonitorSelection): boolean => rowKey(s) === selectedKey;

  // The list is one Tab stop, as the sidebar's is: the row the keyboard was
  // on last, else the selected one, else the first. From it Tab goes to its
  // Stop, then on to the side pane.
  let navKey = $state<string | null>(null);
  let keys = $derived(projects.flat().flatMap((t) => [
    rowKey({ kind: 'thread', threadId: t.id }),
    ...t.subagents.map((a) => rowKey({ kind: 'subagent', threadId: t.id, toolUseId: a.toolUseId })),
    ...t.shells.map((sh) => rowKey({ kind: 'shell', threadId: t.id, taskId: sh.taskId })),
  ]));
  let tabStop = $derived([navKey, selectedKey].find((k) => k !== null && keys.includes(k)) ?? keys[0]);
  const tabindex = (sel: MonitorSelection) => (rowKey(sel) === tabStop ? 0 : -1);
  const rowAt = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>('[data-monitor-row]')?.dataset.monitorKey ?? null : null);

  /** Up, Down, Home and End go through the rows, and the side pane with them. */
  function moveInList(e: KeyboardEvent) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const at = rowAt(e.target);
    const to = at && navStep(keys.map((key) => ({ key })), at, e.key);
    if (!to) return;
    e.preventDefault();
    const row = [...listEl?.querySelectorAll<HTMLElement>('[data-monitor-row]') ?? []].find((r) => r.dataset.monitorKey === to);
    const show = row?.querySelector<HTMLElement>('[data-monitor-show]');
    show?.focus();
    if (to !== selectedKey) show?.click();
  }

  // Rows still come and go, and the side pane's buttons with them, so a redraw
  // can put another Stop where the pointer is, or is going. One pressed with
  // the pointer works once it has been in its place for a moment, and under a
  // pointer that lies still, once that has moved.
  const TIME_TO_SEE_MS = 600;
  /** What the places of the Stops depend on. They are measured only when it
   *  changes, not with each refresh. */
  let places = $derived.by(() => {
    const stops = (t: MonitorThread) => [t.id, t.turnRunning || !!t.finishedAt, ...t.subagents.map((a) => `${a.toolUseId} ${a.taskId} ${a.finishedAt}`), ...t.shells.map((sh) => `${sh.taskId} ${sh.finishedAt}`)];
    const picked = monitor.threads.find((t) => t.id === selection?.threadId);
    return JSON.stringify([projects.map((p) => [p[0].repoPath, ...p.map(stops)]), selectedKey, picked && stops(picked), monitor.error]);
  });
  type Spot = { stop: string | undefined; rect: DOMRect };
  /** Where the Stops were before each of the last redraws that moved some. */
  let moves: { at: number; before: Map<Element, Spot> }[] = [];
  let pointer: { x: number; y: number } | null = null;
  /** A redraw put a Stop under the pointer, which hasn't moved since. */
  let slid = false;
  let stopBefore: string | undefined;
  const stopUnderPointer = () => (pointer ? document.elementFromPoint?.(pointer.x, pointer.y)?.closest<HTMLElement>('[data-monitor-stop]')?.dataset.monitorStop : undefined);
  $effect.pre(() => {
    void places;
    stopBefore = stopUnderPointer();
    if (!bodyEl) return;
    const at = performance.now();
    const stops = bodyEl.querySelectorAll<HTMLElement>('[data-monitor-stop]');
    const before = new Map([...stops].map((el): [Element, Spot] => [el, { stop: el.dataset.monitorStop, rect: el.getBoundingClientRect() }]));
    moves = [...moves.filter((m) => at - m.at < TIME_TO_SEE_MS), { at, before }];
  });
  $effect(() => {
    void places;
    const now = stopUnderPointer();
    if (now && now !== stopBefore) slid = true;
  });
  function onPointerMove(e: PointerEvent) {
    // The browser sends one after a redraw too, from where the pointer was.
    if (pointer && (pointer.x !== e.clientX || pointer.y !== e.clientY)) slid = false;
    pointer = { x: e.clientX, y: e.clientY };
  }
  function onPointerLeave() {
    pointer = null;
    slid = false;
  }
  /** Whether this Stop was where it is pressed before each of the last moves. */
  function inPlace(el: HTMLElement, { clientX: x, clientY: y }: MouseEvent): boolean {
    const now = performance.now();
    return moves.every(({ at, before }) => {
      if (now - at >= TIME_TO_SEE_MS) return true;
      const was = before.get(el);
      return !!was && was.stop === el.dataset.monitorStop
        && x >= was.rect.left && x <= was.rect.right && y >= was.rect.top && y <= was.rect.bottom;
    });
  }
  /** No detail: pressed with the keyboard, which stays on its own button. */
  function guardStop(e: MouseEvent) {
    const stop = e.detail !== 0 && e.target instanceof Element ? e.target.closest<HTMLElement>('[data-monitor-stop]') : null;
    if (!stop || (!slid && inPlace(stop, e))) return;
    e.preventDefault();
    e.stopPropagation();
  }

  // Stopping something takes its button, and often its row, away. The dialog's
  // focus trap would send the keyboard to its first control: it goes to the
  // row instead, or the next one, or the selected one from the side pane.
  let held: HeldFocus | null = null;
  $effect.pre(() => {
    void [projects, selection];
    held = heldFocus(bodyEl, '[data-monitor-row]');
  });
  $effect(() => {
    void [projects, selection];
    const was = held;
    held = null;
    if (!was || was.el.isConnected) return;
    const show = (row: Element | null | undefined) => row?.querySelector('[data-monitor-show]');
    void moveFocus(
      () => (was.item?.isConnected ? show(was.item) : null),
      () => show(nearestLeft(was)),
      () => bodyEl?.querySelector('[data-monitor-row="selected"] [data-monitor-show]'),
      () => filterInput,
    );
  });

  const FINISHED_MARK = { tone: 'muted', motion: 'none' } as const;
  const rowMark = (sel: MonitorSelection) => (isSelected(sel) ? 'selected' : '');
  const rowClass = (sel: MonitorSelection) => `relative h-7 px-3 ${isSelected(sel) ? 'bg-accent' : 'hover:bg-accent/50'}`;

  /** Opens with the cursor in the filter box, so typing narrows the list. */
  let filterInput = $state<HTMLInputElement | null>(null);
  function focusFilter(e: Event) {
    e.preventDefault();
    filterInput?.focus();
  }
</script>

{#snippet stopIcon()}
  <svg class="size-3" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><rect x="2" y="2" width="8" height="8" /></svg>
{/snippet}

<!-- A row is one button to select it, under the cells; its Stop sits above. -->
{#snippet selectButton(sel: MonitorSelection, label: string)}
  <button class="absolute inset-0 scroll-mt-6 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ring" aria-label="Show {label}" aria-current={isSelected(sel) ? 'true' : undefined} tabindex={tabindex(sel)} data-monitor-show onclick={() => monitor.select(sel)}></button>
{/snippet}

<!-- Once what it stops has finished it can't be pressed, but stays, and so
     does a keyboard on it. -->
{#snippet stopButton(sel: MonitorSelection, key: string, finished: boolean, stopping: boolean, title: string, label: string, stop: () => void)}
  <Button
    variant="quiet-destructive"
    size="icon-2xs"
    busy={stopping && !finished}
    class="aria-busy:cursor-wait {finished ? 'cursor-not-allowed hover:bg-transparent hover:text-muted-foreground' : ''}"
    title={finished ? 'It has finished' : stopping ? 'Stopping…' : title}
    aria-label={label}
    {...finished ? { 'aria-disabled': true } : {}}
    tabindex={tabindex(sel)}
    data-monitor-stop={key}
    onclick={finished ? undefined : stop}
  >{@render stopIcon()}</Button>
{/snippet}

<Dialog.Root bind:open={monitor.open}>
  <Dialog.Content
    class="flex h-[85vh] max-h-[90vh] w-[95vw] flex-col gap-0 overflow-hidden p-0 text-xs sm:max-w-6xl"
    showCloseButton={false}
    onOpenAutoFocus={focusFilter}
  >
    <header class="flex h-10 shrink-0 items-center gap-3 border-b border-border bg-card/50 px-3">
      <ActivityIcon class="size-4 text-muted-foreground" aria-hidden="true" />
      <Dialog.Title class="text-sm font-medium">Agent monitor</Dialog.Title>
      <Dialog.Description class="sr-only">What every thread's agent and subagents are running, in every project.</Dialog.Description>
      <Segmented.Root bind:value={monitor.show} aria-label="Threads">
        <Segmented.Item value="running">Running</Segmented.Item>
        <Segmented.Item value="all">All threads</Segmented.Item>
      </Segmented.Root>
      <div class="flex-1"></div>
      <div class="relative w-72">
        <SearchIcon class="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input bind:ref={filterInput} bind:value={monitor.query} placeholder="Filter threads, tools, files" class="h-7 pl-7 text-xs md:text-xs" aria-label="Filter" />
      </div>
      <Button variant="quiet" size="icon-xs" title="Close (Esc)" aria-label="Close" onclick={() => (monitor.open = false)}><XIcon /></Button>
    </header>

    <!-- Totals across every project, whatever the filter -->
    <div class="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1 border-b border-border px-3 py-1.5 text-caption text-muted-foreground" data-testid="monitor-totals">
      <span class="flex items-center gap-1.5"><Pulse size="xs" tone={working ? 'working' : 'muted'} motion={working ? 'pulse' : 'none'} /><span class="tabular-nums text-foreground">{working}</span> working</span>
      <span class="flex items-center gap-1.5"><Pulse size="xs" tone={waiting ? 'attention' : 'muted'} motion={waiting ? 'pulse' : 'none'} /><span class="tabular-nums text-foreground">{waiting}</span> need{waiting === 1 ? 's' : ''} you</span>
      <span class="flex items-center gap-1.5"><BotIcon class="size-3" aria-hidden="true" /><span class="tabular-nums text-foreground">{subagents}</span> subagent{subagents === 1 ? '' : 's'}</span>
      <span class="flex items-center gap-1.5"><TerminalIcon class="size-3" aria-hidden="true" /><span class="tabular-nums text-foreground">{shells}</span> in the background</span>
    </div>

    <!-- In a small window the details go under the list: beside them, what each
         is doing would have no width. -->
    <div class="@container flex min-h-0 flex-1">
    <div bind:this={bodyEl} class="flex min-h-0 min-w-0 flex-1 flex-col @[44rem]:flex-row" role="presentation" onpointerover={onPointerMove} onpointermove={onPointerMove} onpointerleave={onPointerLeave} onclickcapture={guardStop}>
      <div
        bind:this={listEl}
        class="min-h-0 min-w-0 flex-1 overflow-y-auto"
        role="presentation"
        onpointerenter={() => (pointerInList = true)}
        onpointerleave={() => (pointerInList = false)}
        onfocusin={(e) => (navKey = rowAt(e.target) ?? navKey)}
        onkeydown={moveInList}
      >
        <div class="{COLS} sticky top-0 z-20 h-6 border-b border-border bg-background px-3 text-micro tracking-wide text-muted-foreground uppercase" aria-hidden="true">
          <span>Thread</span><span>Doing now</span><span></span>
        </div>

        {#if projects.length === 0}
          <div class="flex flex-col items-center gap-2 px-6 py-16 text-center">
            <p class="font-pixel text-base text-foreground">{q ? 'Nothing matches' : 'Nothing running'}</p>
            <p class="text-muted-foreground">{q ? `No thread, tool or subagent matches “${monitor.query.trim()}”.` : 'No agent is working, waiting on you or running anything in the background.'}</p>
            {#if !q && monitor.show === 'running'}<Button variant="link" size="inline" onclick={() => (monitor.show = 'all')}>Show all threads</Button>{/if}
          </div>
        {/if}

        {#each projects as threads (threads[0].repoPath)}
          <section aria-label={threads[0].project}>
            <SectionLabel as="h2" class="border-b border-border/50 px-3 pt-2.5 pb-1">{threads[0].project}</SectionLabel>
            <ul>
              {#each threads as t (t.id)}
                {@const sel: MonitorSelection = { kind: 'thread', threadId: t.id }}
                <li class="{COLS} {rowClass(sel)}" data-testid="monitor-thread" data-monitor-row={rowMark(sel)} data-monitor-key={rowKey(sel)}>
                  {@render selectButton(sel, t.title)}
                  <span class="pointer-events-none flex min-w-0 items-center gap-2">
                    <StatusDot state={t.state} />
                    <span dir="auto" class="truncate font-medium">{t.title}</span>
                    {#if t.agent}<span class="shrink-0 text-caption text-muted-foreground">{t.agent}</span>{/if}
                  </span>
                  <span class="pointer-events-none min-w-0"><AgentMonitorDoing doing={t.doing} idle={AGENT_SPRITES[t.state].label} /></span>
                  <span class="relative z-10 flex justify-end">
                    {#if t.turnRunning || t.finishedAt}
                      {@render stopButton(sel, `turn ${t.id}`, !!t.finishedAt, false, 'Interrupt the turn', `Interrupt the turn in ${t.title}`, () => monitor.interrupt(t.id))}
                    {/if}
                  </span>
                </li>

                {#each t.subagents as a (a.toolUseId)}
                  {@const subSel: MonitorSelection = { kind: 'subagent', threadId: t.id, toolUseId: a.toolUseId }}
                  <li class="{COLS} {rowClass(subSel)}" data-testid="monitor-subagent" data-monitor-row={rowMark(subSel)} data-monitor-key={rowKey(subSel)}>
                    {@render selectButton(subSel, a.description)}
                    <span class="pointer-events-none flex min-w-0 items-center gap-2 pl-4">
                      <Pulse size="xs" {...a.finishedAt ? FINISHED_MARK : a.doing.kind === 'waiting' ? { tone: 'attention' } : {}} />
                      <BotIcon class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <!-- A plugin's subagent can have a long name: it leaves half for what it was asked. -->
                      <span class="max-w-1/2 shrink-0 truncate text-purple-400">{a.type}</span>
                      <span class="truncate text-muted-foreground">{a.description}</span>
                    </span>
                    <span class="pointer-events-none min-w-0"><AgentMonitorDoing doing={a.doing} idle="Finished" /></span>
                    <span class="relative z-10 flex justify-end">
                      {#if a.taskId}
                        {@const taskId = a.taskId}
                        {@render stopButton(subSel, `task ${taskId}`, !!a.finishedAt, a.stopping, 'Stop this subagent', `Stop ${a.description}`, () => void monitor.stopTask(t.id, taskId))}
                      {:else}
                        <Button variant="quiet-destructive" size="icon-2xs" disabled class="disabled:cursor-not-allowed" title={a.finishedAt ? 'It has finished' : 'Runs inside the turn: interrupt the turn to stop it'} aria-label="Can't stop {a.description} on its own">{@render stopIcon()}</Button>
                      {/if}
                    </span>
                  </li>
                {/each}

                {#each t.shells as sh (sh.taskId)}
                  {@const shellSel: MonitorSelection = { kind: 'shell', threadId: t.id, taskId: sh.taskId }}
                  <li class="{COLS} {rowClass(shellSel)}" data-testid="monitor-shell" data-monitor-row={rowMark(shellSel)} data-monitor-key={rowKey(shellSel)}>
                    {@render selectButton(shellSel, sh.description)}
                    <span class="pointer-events-none flex min-w-0 items-center gap-2 pl-4">
                      <Pulse size="xs" {...sh.finishedAt ? FINISHED_MARK : {}} />
                      {#if sh.kind === 'monitor'}
                        <EyeIcon class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span class="shrink-0 text-status-working">Monitor</span>
                      {:else}
                        <TerminalIcon class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span class="shrink-0 text-status-working">Shell</span>
                      {/if}
                      <span class="truncate text-muted-foreground">{sh.description}</span>
                    </span>
                    <span class="pointer-events-none truncate text-muted-foreground">{sh.finishedAt ? 'Finished' : sh.stopping ? 'Stopping…' : 'In the background'}</span>
                    <span class="relative z-10 flex justify-end">
                      {@render stopButton(shellSel, `task ${sh.taskId}`, !!sh.finishedAt, sh.stopping, `Stop this ${sh.kind}`, `Stop ${sh.description}`, () => void monitor.stopTask(t.id, sh.taskId))}
                    </span>
                  </li>
                {/each}
              {/each}
            </ul>
          </section>
        {/each}
      </div>

      <aside class="flex h-1/2 w-full shrink-0 flex-col border-t border-border bg-card/30 @[44rem]:h-auto @[44rem]:w-[22rem] @[44rem]:border-t-0 @[44rem]:border-l" aria-label="Details">
        <AgentMonitorDetail {selection} {rows} />
      </aside>
    </div>
    </div>
  </Dialog.Content>
</Dialog.Root>
