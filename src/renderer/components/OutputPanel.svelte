<script lang="ts">
  import { onMount, onDestroy, tick, untrack, type Snippet } from 'svelte';
  import { messageStore, type JumpRequest } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import XIcon from '@lucide/svelte/icons/x';
  import MarkdownBlock from './MarkdownBlock.svelte';
  import LinkQuestion from './LinkQuestion.svelte';
  import type { AskedLink } from '$lib/link-address.js';
  import ThreadMessage from './ThreadMessage.svelte';
  import ThreadTurn from './ThreadTurn.svelte';
  import MessageSearchBar from './MessageSearchBar.svelte';
  import MessageQueue from './MessageQueue.svelte';
  import { queueSummary, steerClock } from '$lib/queue-summary.svelte.js';
  import SelectionMenu from './SelectionMenu.svelte';
  import BookmarkLinks from './BookmarkLinks.svelte';
  import ActivityContextMenu from './ActivityContextMenu.svelte';
  import LazyImageLightbox from './LazyImageLightbox.svelte';
  import { provideThreadImages } from '$lib/thread-images.svelte.js';
  import GroveWalk from './GroveWalk.svelte';
  import { bookmarkStore } from '../stores/bookmarks.svelte.js';
  import { threadCommentStore, type ThreadComment } from '../stores/threadComments.svelte.js';
  import ThreadCommentBox from './ThreadCommentBox.svelte';
  import { ThreadMarks, type MarkAnchor } from '$lib/thread-marks.js';
  import { findPhrase, findQuote, MAX_QUOTE, quoteOf, sourceHolds, stripSpace } from '$lib/text-anchor.js';
  import { markdownWithLinks, type FoundLink } from '$lib/selection-links.js';
  import { arrivalScene } from '../stores/arrivalScene.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { filterVisibleMessages, foldNarration, hasAgentReply, narrationIds, threadMessages, type MessageViewMode, type ThreadRow } from '$lib/message-view.js';
  import { drawnInTurn, groupTurns, isPrompt, isWorkStep, settledCount, turnStatus, turnViewMessages, type Turn, type TurnStatus } from '$lib/turns.js';
  import { coveredByPlan } from '$lib/plan-cost.svelte.js';
  import { usageStore } from '../stores/usage.svelte.js';
  import { dayDividers, dayStart } from '$lib/message-dates.js';
  import { whileShown } from '$lib/while-shown.js';
  import { findPanel, isFindKey, modalOpen } from '$lib/keyboard-shortcuts.js';
  import { provideMessageActions } from '$lib/message-actions.js';
  import { keepFocus } from '$lib/return-focus.js';
  import { clockNow } from '$lib/second-clock.js';
  import { focusAfterAnswer, isWaiting, requestLosesKeyboard } from '$lib/waiting-request.js';
  import { sessionRepoColor } from '$lib/session-repo-color.js';
  import { sessionSpriteState } from '$lib/session-sprite-state.js';
  import type { Bookmark, EventSearchHit, TextQuote } from '../../shared/types.js';
  import type { ChatMessage } from '../stores/messages.svelte.js';

  let { sessionId }: { sessionId: string } = $props();

  /** One lightbox for the thread's images, which steps through them all. */
  const threadImages = provideThreadImages();
  let contextMenu = $state<{ openFor: (msgId: string, button: HTMLElement) => void }>();
  provideMessageActions((msgId, button) => contextMenu?.openFor(msgId, button));

  let scrollContainer = $state<HTMLDivElement>();
  let shouldAutoScroll = $state(true);

  // Every conversation's pane stays mounted, hidden but for the open one.
  // A hidden one's chat stands still at what it last showed (whileShown),
  // and opening it brings in what came meanwhile. On another tab of the open
  // conversation it keeps up, as a jump to a message can start from there.
  let threadOpen = $derived(store.activeSessionId === sessionId);
  let allMessages = $derived.by(whileShown(() => threadOpen, () => messageStore.getMessages(sessionId)));
  let streamingText = $derived(messageStore.getStreamingText(sessionId));
  // Nor does a hidden pane draw its live reply (re-parsed on every flush);
  // shown again, it draws what has arrived so far.
  let paneShown = $derived(threadOpen && messageStore.isThreadShown(sessionId));
  /** A link in the reply being written that waits for its answer: asked about
   *  here, as that text goes once the reply is done. */
  let asked = $state.raw<AskedLink | null>(null);
  let streamingThinking = $derived(messageStore.getStreamingThinking(sessionId));
  let isRunning = $derived(messageStore.getIsRunning(sessionId));
  let activity = $derived(messageStore.getActivity(sessionId));

  // ─── What the agent waits on you for ───
  let waiting = $derived(messageStore.needsInput(sessionId) ? allMessages.filter(isWaiting) : []);
  // Before drawing: an answered request's buttons go, and the keyboard with them.
  $effect.pre(() => {
    const now = waiting;
    untrack(() => { if (requestLosesKeyboard(scrollContainer, now)) void focusAfterAnswer(sessionId); });
  });

  // View mode — Detailed shows everything; Summary draws each turn with its
  // steps folded behind a summary line; Focus shows only assistant text,
  // questions (with answers) and unanswered permissions.
  // The picker is in the thread's ⋯ menu; the default comes from settings.
  let viewMode = $derived(messageStore.getViewMode(sessionId));
  // Summary draws each turn as its prompt, a summary line and its answer
  // (ThreadTurn), its steps folded behind the line rather than left out.
  // Detailed and Focus draw rows.
  let turnView = $derived(viewMode === 'summary');
  // Summary and Focus are for reading: one centred column. Detailed, for
  // seeing every step, uses the width for commands' output and diffs, with
  // the prose still kept to a readable line.
  let column = $derived(viewMode !== 'detailed');
  // Subagents' messages are in their own threads (SubagentPanel).
  let thread = $derived(threadMessages(allMessages));
  /** What the view draws of a thread. */
  function visibleOf(msgs: ChatMessage[], mode: MessageViewMode): ChatMessage[] {
    return mode === 'summary' ? turnViewMessages(msgs) : filterVisibleMessages(msgs, mode);
  }
  let filteredMessages = $derived(visibleOf(thread, viewMode));
  // Focus folds the agent's notes while working into one line per run, and
  // so does Summary before the first prompt (rows). In a Summary turn they
  // are steps, folded behind its summary line.
  const NO_NOTES = new Set<string>();
  let notes = $derived(viewMode === 'detailed' ? NO_NOTES : narrationIds(thread));

  // ─── Lazy loading: only render recent messages, load older on demand ───
  const PAGE_SIZE = 50;
  /** Scrolled down to within this many px of the bottom, the view follows
   *  new output. */
  const FOLLOW_PX = 100;
  let visibleCount = $state(PAGE_SIZE);
  // The fill (fillView): a thread too short to scroll reads on by itself.
  /** Events of history the fill reads by itself, since the thread was
   *  opened, its view changed or Load older was clicked: one whose view
   *  hides nearly all of it isn't read whole. */
  const FILL_MAX_EVENTS = 2000;
  let fillRead = 0;
  /** Where reading a page failed. The fill doesn't try it again by itself,
   *  or a page that can't be read would be tried every frame; scrolling and
   *  Load older still do. */
  let fillFailedAt: number | null = null;
  /** How many messages the fill drew. followLatest keeps that many, or each
   *  prompt sent would drop them and the fill draw them all again. */
  let filledCount = 0;

  /** Where the newest `count` messages start. In Summary, at the prompt of
   *  the turn that falls in: a turn is drawn whole. Its steps are folded, so
   *  a part of it would look like all of it, with the wrong counts, and one
   *  under way would be drawn anew as each message came. */
  function windowStart(count: number): number {
    const start = Math.max(0, filteredMessages.length - count);
    if (!turnView || start === 0) return start;
    for (let i = start; i >= 0; i--) if (isPrompt(filteredMessages[i])) return i;
    return start;
  }
  /** How many messages of the loaded ones are above the ones drawn. */
  let olderCount = $derived(windowStart(visibleCount));
  let hasOlderMessages = $derived(olderCount > 0);

  // ─── A loaded page draws newest first, a batch per frame ───
  // History arrives in one go (a conversation waking, the app starting).
  // Drawing a whole page of it at once (markdown, tool blocks, layout) kept
  // the window from painting for a few hundred ms, so the newest batch draws
  // first and older ones join above it a batch per frame. Anything the user
  // asks for (older messages, a jump) still draws at once.
  const RENDER_BATCH = 10;
  let renderCap = $state(Infinity);
  // Set when the thread is empty (or this pane just mounted), so the next
  // load starts small. Not state: only this effect reads it.
  let batchNextLoad = true;
  $effect.pre(() => {
    const len = filteredMessages.length;
    if (len === 0) { batchNextLoad = true; filledCount = 0; return; }
    if (!batchNextLoad) return;
    batchNextLoad = false;
    if (len > RENDER_BATCH) renderCap = RENDER_BATCH;
  });
  // ─── Opening a conversation that worked on out of sight ───
  // Its chat stood still (allMessages), so all it said meanwhile comes in at
  // once. A prompt among it (one queued while away) follows the conversation
  // again, as sending does. More than a batch of it, while following, draws
  // newest first and the rest a batch per frame, as a load does: the rows
  // in between are held back (`held`, by index in filteredMessages), and the
  // rows already drawn stay, with whatever the reader opened in them. If the
  // last message drawn is gone (the history was cleared or replaced), the
  // new history draws as a load. Scrolled up, it all joins below the reader
  // at once.
  let held = $state<{ from: number; to: number } | null>(null);
  // ─── A jump far back leaves the messages between out ───
  // Drawn to the end, a jump to the start of a long thread would freeze the
  // window for seconds. So Detailed and Focus draw the messages around where
  // it goes and the newest ones, and a row stands in for those between until
  // the reader scrolls near it (drawIntoGap). Summary draws whole turns,
  // their steps folded, which is quick enough.
  /** The ids of the messages drawn on either side of the gap. */
  let gap = $state.raw<{ above: string; below: string } | null>(null);
  /** The messages left out, by index in filteredMessages. */
  let gapRange = $derived.by(() => {
    if (!gap || turnView) return null;
    const { above, below } = gap;
    const from = filteredMessages.findIndex((m) => m.id === above) + 1;
    const to = filteredMessages.findLastIndex((m) => m.id === below);
    return from > 0 && to > from ? { from, to } : null;
  });

  /** Leave out the messages from index `from` up to `to`, or none. */
  function setGap(from: number, to: number) {
    gap = !turnView && to > from ? { above: filteredMessages[from - 1].id, below: filteredMessages[to].id } : null;
  }

  /** Draw from the message at `index` on, but for a gap after the page it's
   *  in when it's far above the ones drawn from `to` on. */
  function drawFrom(index: number, to: number) {
    visibleCount = Math.max(PAGE_SIZE, filteredMessages.length - index);
    setGap(index + PAGE_SIZE, to);
  }

  // The newest message drawn while hidden. Not state: only this effect reads it.
  let lastDrawnWhileHidden: { id: string | undefined } | null = null;
  $effect.pre(() => {
    const msgs = filteredMessages;
    if (!threadOpen) {
      lastDrawnWhileHidden = { id: msgs.at(-1)?.id };
      return;
    }
    if (!lastDrawnWhileHidden) return;
    const { id } = lastDrawnWhileHidden;
    lastDrawnWhileHidden = null;
    const seen = id === undefined ? -1 : msgs.findLastIndex((m) => m.id === id);
    const came = msgs.length - seen - 1;
    if (msgs.slice(seen + 1).some((m) => m.kind === 'user')) untrack(followLatest);
    if (came <= RENDER_BATCH || !untrack(() => shouldAutoScroll)) return;
    if (untrack(() => gap)) untrack(followLatest);
    if (seen < 0) renderCap = RENDER_BATCH;
    else held = { from: seen + 1, to: msgs.length - RENDER_BATCH };
  });
  $effect(() => {
    if (!held) return;
    const frame = requestAnimationFrame(() => {
      if (held) held = held.to - RENDER_BATCH > held.from ? { ...held, to: held.to - RENDER_BATCH } : null;
    });
    return () => cancelAnimationFrame(frame);
  });
  $effect(() => {
    if (renderCap === Infinity) return;
    if (renderCap >= Math.min(visibleCount, filteredMessages.length)) {
      renderCap = Infinity;
      return;
    }
    const frame = requestAnimationFrame(drawOlderBatch);
    return () => cancelAnimationFrame(frame);
  });

  function drawOlderBatch() {
    // Following the conversation, the scroll effect below keeps the bottom
    // in view. Scrolled up, keep the reader's place as messages join above.
    if (shouldAutoScroll) renderCap += RENDER_BATCH;
    else void keepingPlace(() => { renderCap += RENDER_BATCH; });
  }

  /** Make a change that draws rows above the reader without moving what
   *  they see. Chromium's scroll anchoring does that itself, but not at the
   *  very top (scrollTop 0), so the row in view is measured before and
   *  after, and only what is left over is made up. */
  async function keepingPlace(change: () => void) {
    const el = scrollContainer;
    const row = el && el.clientHeight > 0 ? rowInView(el) : undefined;
    // A fold of notes is drawn anew when older notes join it (it's keyed by
    // its first), so it's found again by a message it holds; so is a turn
    // whose prompt joins it.
    const id = row?.dataset.msgId ?? row?.querySelector<HTMLElement>('[data-msg-id]')?.dataset.msgId;
    const before = row ? placeOf(row, id).getBoundingClientRect().top : 0;
    const hadKeyboard = !!el?.contains(document.activeElement);
    const from = el?.scrollTop ?? 0;
    change();
    await tick();
    // The "Load older" button may have gone, with the keyboard on it.
    if (hadKeyboard) void keepFocus(() => el);
    if (!el || !row) return;
    const now = row.isConnected ? row : id ? rowHolding(el, id) : undefined;
    if (!now) return;
    const moved = placeOf(now, id).getBoundingClientRect().top - before;
    if (Math.abs(moved) >= 1) el.scrollTop += moved;
    // Further down than it was, but not by the reader (handleScroll).
    last.top += el.scrollTop - from;
  }

  /** Where the reader sees a row's message `id`: the row itself, for a
   *  message or a fold of notes; in a turn, the message. A prompt joining a
   *  turn above its first message moves that, while the turn's own top
   *  stays put. */
  function placeOf(row: HTMLElement, id: string | undefined): HTMLElement {
    if (row.dataset.turnRow === undefined || !id) return row;
    return row.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(id)}"]`) ?? row;
  }

  /** The first row (a message, a fold of notes or a turn) at least partly in view. */
  function rowInView(el: HTMLElement): HTMLElement | undefined {
    const viewTop = el.getBoundingClientRect().top;
    for (const child of Array.from(el.children)) {
      if (!(child instanceof HTMLElement) || !(child.dataset.msgId || child.dataset.notes !== undefined || child.dataset.turnRow !== undefined)) continue;
      if (child.getBoundingClientRect().bottom > viewTop) return child;
    }
    return undefined;
  }

  /** The row (the message's own, or the fold it's in) drawing a message. */
  function rowHolding(el: HTMLElement, id: string): HTMLElement | undefined {
    let node = el.querySelector(`[data-msg-id="${id}"]`);
    while (node && node.parentElement !== el) node = node.parentElement;
    return node instanceof HTMLElement ? node : undefined;
  }

  /** Draw everything in the window now (before a change the user asked for). */
  function drawAll() {
    renderCap = Infinity;
    held = null;
  }

  let renderedCount = $derived(Math.min(visibleCount, renderCap));
  /** The messages drawn, and where the held ones are left out of them (-1:
   *  none are). */
  let drawn = $derived.by(() => {
    const all = filteredMessages;
    const start = windowStart(renderedCount);
    const out = held ?? gapRange;
    if (out && out.to > start && out.to <= all.length) {
      const before = all.slice(start, Math.max(start, out.from));
      return { msgs: [...before, ...all.slice(out.to)], gapAt: before.length };
    }
    return { msgs: start > 0 ? all.slice(start) : all, gapAt: -1 };
  });
  let messages = $derived(drawn.msgs);
  let rows = $derived.by((): (ThreadRow | { kind: 'gap' })[] => {
    if (turnView) return [];
    if (!gapRange || held || drawn.gapAt < 0) return foldNarration(messages, notes);
    return [...foldNarration(messages.slice(0, drawn.gapAt), notes), { kind: 'gap' }, ...foldNarration(messages.slice(drawn.gapAt), notes)];
  });

  // ─── Summary: the drawn messages as turns ───
  /** A run of drawn messages starting at `first` comes after a prompt that
   *  isn't drawn just before it. */
  function continuesTurnAt(first: ChatMessage | undefined): boolean {
    if (!first || isPrompt(first)) return false;
    const firstPrompt = filteredMessages.findIndex(isPrompt);
    return firstPrompt >= 0 && filteredMessages.indexOf(first) > firstPrompt;
  }
  let groups = $derived.by(() => {
    if (!turnView) return [];
    const { msgs, gapAt } = drawn;
    if (gapAt < 0) return groupTurns(msgs, continuesTurnAt(msgs[0]));
    // The newest messages drawn after the held ones aren't the rest of the
    // turn before them: they open with the rest of their own.
    const before = msgs.slice(0, gapAt);
    const after = msgs.slice(gapAt);
    return [...groupTurns(before, continuesTurnAt(before[0])), ...groupTurns(after, continuesTurnAt(after[0]))];
  });
  /** The turn the agent is working on: the last, while it runs. */
  let liveTurnId = $derived.by(() => {
    const last = groups.at(-1);
    return last?.kind === 'turn' && (isRunning || !!streamingText) ? last.turn.id : null;
  });
  /** Turns the reader folded or opened, and turns whose steps they showed
   *  or hid, by their prompt's id (readerKey). Others start open, with their
   *  steps folded; a running one says what it's doing instead. */
  let foldedByReader = $state<Record<string, boolean>>({});
  let stepsByReader = $state<Record<string, boolean>>({});
  /** Running turns the reader asked to see every step of, not the last few. */
  let allStepsByReader = $state<Record<string, boolean>>({});
  /** What the reader's choices for a turn are kept under: its prompt's id,
   *  drawn or not. A turn drawn without its prompt is `continued:` and its
   *  first message (groupTurns), and that changes as older messages join
   *  above it, then becomes the prompt's id once the prompt draws, so it
   *  can't hold them: the steps the reader opened would fold again. */
  function readerKey(turn: Turn): string {
    if (turn.prompt) return turn.prompt.id;
    const first = turn.msgs[0];
    for (let i = first ? filteredMessages.indexOf(first) - 1 : -1; i >= 0; i--) {
      const msg = filteredMessages[i];
      if (isPrompt(msg)) return msg.id;
    }
    return turn.id;
  }
  let turnState = $derived.by(() => {
    const turns = groups.flatMap((g) => (g.kind === 'turn' ? [g.turn] : []));
    const state = new Map<string, { key: string; status: TurnStatus; folded: boolean; workOpen: boolean; allSteps: boolean }>();
    for (const turn of turns) {
      const live = turn.id === liveTurnId;
      const status = turnStatus(turn, live);
      const running = status === 'working' || status === 'attention';
      const key = readerKey(turn);
      state.set(turn.id, {
        key,
        status,
        folded: !running && (foldedByReader[key] ?? false),
        workOpen: stepsByReader[key] ?? false,
        allSteps: allStepsByReader[key] ?? false,
      });
    }
    return state;
  });
  /** The groups to draw, each turn with its state. A turn leaving the list
   *  keeps the state it was drawn with: Svelte (5.58 on) can read it once
   *  more then, and a running turn that read as done would draw its text
   *  where it had none, which throws. */
  let drawnGroups = $derived(groups.map((g) => (g.kind === 'turn' ? { ...g, at: turnState.get(g.turn.id)! } : g)));
  // The agent carries on with a turn the reader folded: it stays open after,
  // or its new answer would be out of sight.
  $effect(() => {
    for (const { key, status } of turnState.values()) {
      if ((status === 'working' || status === 'attention') && foldedByReader[key]) foldedByReader[key] = false;
    }
  });
  /** On a plan, a turn's cost isn't billed, so turns leave it out, and while
   *  it isn't known whether it's one. */
  let showCost = $derived(coveredByPlan(sessionId) === false);
  // Whether it's a plan isn't known until plan usage is asked for, which a
  // live turn's end does, but not a thread opened from history: ask, as the
  // status bar does (the store throttles and shares it across threads).
  $effect(() => {
    if (!paneShown || coveredByPlan(sessionId) !== null) return;
    if (!messages.some((m) => m.kind === 'result' && m.totalCostUsd !== undefined)) return;
    void untrack(() => usageStore.refresh(sessionId).catch(() => {}));
  });

  /** Open the turn a message is in, and its steps if it's one, so a jump
   *  can scroll to it. */
  function revealInTurn(id: string) {
    for (const g of groups) {
      if (g.kind !== 'turn') continue;
      const msg = g.turn.prompt?.id === id ? g.turn.prompt : g.turn.msgs.find((m) => m.id === id);
      if (!msg) continue;
      const at = turnState.get(g.turn.id);
      if (!at) return;
      foldedByReader[at.key] = false;
      const running = at.status === 'working' || at.status === 'attention';
      if (isWorkStep(msg, notes, running && g.turn.msgs.indexOf(msg) >= settledCount(g.turn))) {
        stepsByReader[at.key] = true;
        allStepsByReader[at.key] = true;
      }
      return;
    }
  }

  // ─── Day dividers above the first prompt of each day ───
  // Over the messages drawn, so the first prompt drawn always has one and
  // the top of the view says what day it is. "Today" and "Yesterday" move
  // on at midnight: checked each minute while the pane shows, and when it
  // is shown again.
  let today = $state(dayStart(Date.now()));
  $effect(() => {
    if (!paneShown) return;
    const check = () => { today = dayStart(Date.now()); };
    check();
    const timer = setInterval(check, 60_000);
    return () => clearInterval(timer);
  });
  // Summary's go above a turn, so a message sent into one doesn't take it.
  let dividers = $derived(dayDividers(turnView ? messages.filter(isPrompt) : messages, today));

  // Whether there are older events on disk that haven't been loaded into the store yet
  let hasUnloadedEvents = $derived(messageStore.hasOlderEvents(sessionId));
  let unloadedEventCount = $derived(messageStore.olderEventCount(sessionId));
  let isLoadingOlderEvents = $derived(messageStore.isLoadingOlder(sessionId));

  // ─── First turn: the agent walks to its bench (stores/arrivalScene) ───
  // Stands in for the empty chat and the working row until the first reply
  // shows, as the view mode shows it: in Focus, say, a first turn of reads
  // keeps the scene up. In Summary the turn's first step ends it, as the turn
  // then says what the agent is doing (ThreadTurn). Live thinking doesn't
  // end it; the caption says "Thinking..." instead.
  let session = $derived(store.sessions.find((s) => s.id === sessionId));
  let agentLive = $derived(session?.status === 'starting' || session?.status === 'installing' || session?.status === 'running');
  // A turn's end counts even where Focus hides it (it went fine).
  let replied = $derived(
    hasAgentReply(filteredMessages) || thread.some((m) => m.kind === 'result') || !!streamingText || hasUnloadedEvents,
  );
  let arrival = $derived(
    settingsStore.current.groveCharacters && agentLive && !replied ? arrivalScene.for(sessionId) : null,
  );

  // Starting a conversation with a message begins the scene (see
  // draftStore.start): the message only shows once the agent is ready, so
  // there is nothing here to go on before then. A first message sent later,
  // in a conversation started without one, begins it here. It ends at the
  // reply, or when the agent stops or goes to sleep without one; Stop ends
  // it too (PromptEditor). Hidden, the chat stands still, so a reply may not
  // show in it yet: it only begins while open.
  $effect(() => {
    if (replied || !agentLive) {
      untrack(() => arrivalScene.end(sessionId));
    } else if (threadOpen && isRunning && allMessages.some((m) => m.kind === 'user')) {
      untrack(() => arrivalScene.begin(sessionId));
    }
  });
  onDestroy(() => arrivalScene.end(sessionId));

  // Reset visible count when switching sessions
  $effect(() => {
    sessionId; // track
    visibleCount = PAGE_SIZE;
    gap = null;
    filledCount = 0;
    foldedByReader = {};
    stepsByReader = {};
    allStepsByReader = {};
  });

  function expandVisibleCount(newCount: number) {
    void keepingPlace(() => {
      drawAll();
      visibleCount = Math.min(newCount, filteredMessages.length);
    });
  }

  function loadOlderMessages() {
    expandVisibleCount(filteredMessages.length - olderCount + PAGE_SIZE);
  }

  function showAllMessages() {
    expandVisibleCount(filteredMessages.length);
  }

  async function loadOlderEvents() {
    // Asked for: the fill may read on from here again, a failed page too.
    fillRead = 0;
    fillFailedAt = null;
    await messageStore.loadOlderEvents(sessionId);
    // Show all messages after loading older events (they're already in the
    // store). Counted there: switched away meanwhile, this chat stands still.
    const count = visibleOf(threadMessages(messageStore.getMessages(sessionId)), viewMode).length;
    await keepingPlace(() => {
      drawAll();
      visibleCount = count;
    });
  }

  // ─── Scrolling up near the top draws older messages ───
  // Within a screen of the top, the next page of the loaded messages joins
  // above, a batch per frame (drawOlderBatch) so scrolling doesn't stall.
  // Once they're all drawn, the next page of history is read first, and
  // more after it while a page holds nothing this view shows (Focus, say,
  // over a run of tool calls): drawing nothing, it wouldn't move the view,
  // so no scroll would ask again. Not while a jump scrolls to its message
  // (drawing above would stop it short of it): the reader's next wheel,
  // click, touch or key goes on.
  let jumpScrolling = false;
  /** Where the jump under way scrolls to (-1: it hasn't begun to). */
  let jumpTop = -1;
  /** Counts the jumps, the places kept (keepPlaceInView) and the reader's own
   *  moves, so that one knows when another has taken the view over. */
  let viewTaken = 0;

  async function loadOlderOnScroll() {
    if (jumpScrolling || renderCap !== Infinity || held) return;
    while (!hasOlderMessages) {
      if (!hasUnloadedEvents || isLoadingOlderEvents) return;
      const loaded = await readOlderPage();
      // Back at the bottom, jumping or switched away meanwhile (this chat
      // stands still), or the page didn't load.
      if (shouldAutoScroll || jumpScrolling || !paneShown || renderCap !== Infinity || held) return;
      if (!loaded) return;
    }
    // The first batch now: the "Load older" row may go with it, and at the
    // very top there is no scrolling up to make up for that alone.
    await keepingPlace(drawNextOlder);
  }

  /** Draw the next page of the loaded messages above the ones drawn: a
   *  batch now, the rest a batch per frame (drawOlderBatch). */
  function drawNextOlder() {
    const drawn = filteredMessages.length - olderCount;
    visibleCount = Math.min(drawn + PAGE_SIZE, filteredMessages.length);
    renderCap = drawn + RENDER_BATCH;
  }

  /** Scrolling near the gap a jump left draws on into it, a batch per frame:
   *  below the reader coming down to it, above the one coming up. */
  let drawingIntoGap = false;
  async function drawIntoGap() {
    if (drawingIntoGap) return;
    drawingIntoGap = true;
    try {
      while (gapRange && paneShown && !jumpScrolling && renderCap === Infinity && !held) {
        const el = scrollContainer;
        const row = el?.querySelector('[data-gap]')?.getBoundingClientRect();
        if (!el || el.clientHeight === 0 || !row) return;
        const view = el.getBoundingClientRect();
        if (row.top > view.bottom + el.clientHeight || row.bottom < view.top - el.clientHeight) return;
        const { from, to } = gapRange;
        if (row.top >= view.top) setGap(from + RENDER_BATCH, to);
        else await keepingPlace(() => setGap(from, to - RENDER_BATCH));
        await new Promise(requestAnimationFrame);
      }
    } finally {
      drawingIntoGap = false;
    }
  }

  /** The gap's buttons: the next `count` messages below the ones above it. */
  function drawMoreOfGap(count: number) {
    if (!gapRange) return;
    setGap(gapRange.from + count, gapRange.to);
    void keepFocus(() => scrollContainer?.querySelector('[data-gap] button'), () => scrollContainer);
  }

  /** Read the next page of history into the store. False if none loaded
   *  (there was none, or the history was replaced meanwhile); throws if
   *  reading it failed. */
  async function readOlderPage(): Promise<boolean> {
    const unloaded = unloadedEventCount;
    await messageStore.loadOlderEvents(sessionId);
    await tick();
    return unloadedEventCount < unloaded;
  }

  // ─── A thread too short to scroll reads on by itself ───
  // Scrolling is what loads older messages, so a thread that shows too
  // little to scroll would stop at the "Load older" row: Focus over a long
  // run of tool calls or a subagent's work, say, where the newest page held
  // nothing it shows, or only a line. (WorkspacePane reads back to the last
  // thing it shows as the history loads; this fills the screen from there.)
  // Until the reader can scroll up (FOLLOW_PX past the bottom, as
  // handleScroll needs), the loaded messages are drawn, then the next page
  // of history is read, until there is no more or FILL_MAX_EVENTS are read.
  // Checked when the thread is shown, its view changes, a page finishes
  // drawing or a load ends (below), when it follows new output (the scroll
  // effect), and when the view or a row changes height (the observers).

  // A view of its own: what the fill drew and read was for the last one.
  $effect(() => {
    viewMode; // track
    filledCount = 0;
    fillRead = 0;
  });
  // Opened again: it may read as much again.
  $effect(() => {
    if (paneShown) fillRead = 0;
  });
  $effect(() => {
    viewMode; // track
    if (!paneShown || renderCap !== Infinity || held || isLoadingOlderEvents) return;
    if (!hasOlderMessages && !hasUnloadedEvents) return;
    // A frame later, once the rows just drawn are laid out.
    const frame = requestAnimationFrame(() => void fillView());
    return () => cancelAnimationFrame(frame);
  });

  let filling = false;
  async function fillView() {
    if (filling) return;
    filling = true;
    try {
      while (paneShown && !jumpScrolling && renderCap === Infinity && !held) {
        const el = scrollContainer;
        // No layout (hidden), or it scrolls: scrolling up reads the rest.
        if (!el || el.clientHeight === 0 || el.scrollHeight - el.clientHeight >= FOLLOW_PX) return;
        if (hasOlderMessages) {
          // Loaded but not drawn: the next of them. The effect above checks
          // again once they're drawn.
          drawNextOlder();
          filledCount = visibleCount;
          return;
        }
        const unloaded = unloadedEventCount;
        if (!hasUnloadedEvents || isLoadingOlderEvents || fillRead >= FILL_MAX_EVENTS || fillFailedAt === unloaded) return;
        let loaded: boolean;
        try {
          loaded = await readOlderPage();
        } catch (e) {
          fillFailedAt = unloaded;
          console.error(`[OutputPanel] reading older history failed for ${sessionId}:`, e);
          return;
        }
        fillRead += Math.max(0, unloaded - unloadedEventCount);
        if (!loaded) return;
      }
    } finally {
      filling = false;
    }
  }

  function endJumpScroll() {
    viewTaken++;
    jumpScrolling = false;
  }

  /** Scroll to a row, or to a passage in one. New output isn't followed
   *  from here, or the next of it would snap back to the bottom. */
  function jumpTo(target: Element | Range) {
    const el = scrollContainer;
    if (!el) return;
    shouldAutoScroll = false;
    viewTaken++;
    jumpScrolling = true;
    const row = target instanceof Element;
    const { top, height } = target.getBoundingClientRect();
    // A row goes in the middle (one taller than the view, from its top), a
    // passage a third of the way down.
    const above = row ? Math.max(0, (el.clientHeight - height) / 2) : el.clientHeight / 3;
    const to = el.scrollTop + top - el.getBoundingClientRect().top - above;
    jumpTop = Math.max(0, Math.min(to, el.scrollHeight - el.clientHeight));
    if (row) target.scrollIntoView({ behavior: 'smooth', block: height > el.clientHeight ? 'start' : 'center' });
    else el.scrollTo({ top: jumpTop, behavior: 'smooth' });
    // There already: no scroll comes, nor its end.
    if (Math.abs(jumpTop - el.scrollTop) < 1) jumpOver();
  }

  /** A jump has got where it was going. At the very end, new output is
   *  followed again, but not with the gap in view: then the end is only near
   *  for as long as the messages before it are left out. */
  function jumpOver() {
    endJumpScroll();
    const el = scrollContainer;
    const gapRow = el?.querySelector('[data-gap]');
    const gapInView = !!el && !!gapRow && gapRow.getBoundingClientRect().bottom > el.getBoundingClientRect().top;
    if (el && el.clientHeight > 0 && !gapInView && el.scrollHeight - el.scrollTop - el.clientHeight < 2) shouldAutoScroll = true;
    handleScroll();
  }

  function handleScrollEnd() {
    // Not the end of a scroll from before the jump, nor before it began to.
    if (jumpScrolling && jumpTop >= 0 && scrollContainer && Math.abs(scrollContainer.scrollTop - jumpTop) < 2) jumpOver();
  }

  /** The lowest scrollTop since a key or the wheel scrolled up while
   *  following: not following again until the reader is back at the very end,
   *  or wheels down near it. Known from the press, not its scroll, which new
   *  output would undo before it got anywhere. */
  let movedUpTo: number | null = null;

  function handleScrollerKey(e: KeyboardEvent) {
    endJumpScroll();
    if (e.altKey || e.metaKey || e.defaultPrevented || !scrollContainer) return;
    if (e.target instanceof Element && e.target.closest('input, textarea, select, [data-comment-box]')) return;
    if (e.key === 'End' && !e.shiftKey) {
      // Follow from here: the browser would stop where the end was as the key
      // was pressed, short of what is still being written.
      e.preventDefault();
      scrollToBottom();
      return;
    }
    // Space on a control presses it.
    const up = e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home'
      || (e.key === ' ' && e.shiftKey && e.target === scrollContainer);
    if (up) readerScrollsUp(scrollContainer);
    else if (e.key === 'ArrowDown' || e.key === 'PageDown' || (e.key === ' ' && e.target === scrollContainer)) readerScrollsDown(scrollContainer);
  }

  /** What the thread held when the view was last at its end. */
  let atEnd: { drawn: ChatMessage[] | null; streamed: string } = { drawn: null, streamed: '' };

  function noteAtEnd() {
    atEnd = { drawn: messages, streamed: streamingText };
  }

  /** The reader goes down. At the very end no scroll comes to say so, so new
   *  output is followed from here. With the end still far off, though no
   *  output has come since the view was there, they go through something they
   *  opened at the end, which made the thread longer with no scroll to tell
   *  of it. */
  function readerScrollsDown(el: HTMLElement) {
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (below < 2) {
      movedUpTo = null;
      shouldAutoScroll = true;
    } else if (below >= FOLLOW_PX && messages === atEnd.drawn && streamingText === atEnd.streamed) shouldAutoScroll = false;
  }

  function readerScrollsUp(el: HTMLElement) {
    if (el.scrollTop <= 0) return;
    movedUpTo = el.scrollTop;
    shouldAutoScroll = false;
  }

  /** The reader's own wheel or click: any jump's scroll is over, and a
   *  bookmark's ring goes (not on a key, which may be Ctrl+C). */
  function readerMoved() {
    endJumpScroll();
    maybeClearHighlight();
  }

  function handleWheel(e: WheelEvent) {
    readerMoved();
    const el = scrollContainer;
    // Ctrl zooms, Shift scrolls sideways.
    if (!el || e.ctrlKey || e.shiftKey || e.deltaY === 0) return;
    if (e.deltaY > 0) {
      movedUpTo = null;
      readerScrollsDown(el);
    }
    else if (shouldAutoScroll && !scrollsUpInside(e.target, el)) readerScrollsUp(el);
  }

  /** Whether a block in the thread with a scrollbar of its own (a command's
   *  output) takes a wheel up at `target`. */
  function scrollsUpInside(target: EventTarget | null, el: HTMLElement): boolean {
    for (let node = target instanceof Element ? target : null; node && node !== el; node = node.parentElement) {
      if (node.scrollTop > 0 && node.scrollHeight > node.clientHeight) return true;
    }
    return false;
  }

  /** The mouse is down on the thread's scrollbar (or the space around its
   *  rows): a move up is the reader's, whatever came meanwhile. */
  let dragging = false;

  function handleMouseDown(e: MouseEvent) {
    readerMoved();
    dragging = e.target === scrollContainer;
  }

  // Message search state — results come from the main-process full-history
  // search (dropdown in MessageSearchBar); currentMatchId rings the jumped-to row.
  let searchOpen = $state(false);
  let currentMatchId = $state<string | null>(null);

  /** Jump to a search result: page in only as deep as the match, reveal it, scroll. */
  async function handleJump(hit: EventSearchHit, searched: string) {
    jumpNotice = null;
    try {
      if (!await jumpToEventIndex(hit.eventIndex, { find: findSearched(searched) }) && threadOpen) jumpNotice = { title: NOT_FOUND };
    } catch (e) {
      jumpFailed(e);
    }
  }

  /** Page in to the given event index, reveal the message it produced and scroll
   *  to it. Returns true if the message was located, false otherwise (so callers
   *  can re-resolve a stale index or fall back), as when it isn't the one with
   *  `uuid`, or that the bookmark was made on. Throws when the history can't
   *  be read. */
  async function jumpToEventIndex(eventIndex: number, { uuid = null, saved, find }: { uuid?: string | null; saved?: Bookmark; find?: Finder } = {}): Promise<boolean> {
    await messageStore.loadOlderUntil(sessionId, eventIndex);
    const found = await messageStore.findMessageForEvent(sessionId, eventIndex);
    // Switched away meanwhile: this chat stands still, so the target may not
    // be in it yet. A bookmark's jump waits until it's open again.
    if (!found || !threadOpen) return false;
    const id = saved || uuid ? markedMessage(found, uuid, saved) : found;
    if (!id) return false;
    await showMessage(id, find);
    return true;
  }

  /** The message a bookmark was made on: `found`, at its place in the
   *  history, or another one with its uuid, if that has its text. None when
   *  another message has the place now. */
  function markedMessage(found: string, uuid: string | null, saved?: Bookmark): string | null {
    const named = uuid ? messagesOf(uuid) : thread.filter((m) => m.id === found);
    const at = named.find((m) => m.id === found);
    if (!at) return null;
    const quote = saved && quoteOfBookmark(saved);
    const holds = (m: ChatMessage) => !!quote && sourceHolds(m, quote);
    if (holds(at)) return found;
    const held = named.find(holds);
    if (held) return held.id;
    // With no uuid, only its text says it's the one: as drawn too, as a line
    // of Grove's own words ("Worked 41s") isn't in the message.
    if (!uuid) {
      const row = scrollContainer?.querySelector(`[data-msg-id="${found}"]`);
      return quote && row && findQuote(row, quote) ? found : null;
    }
    // Some agents give their thinking and their reply one uuid, and older
    // bookmarks on the reply have the thinking's place, the first with it: go
    // to the reply if it's the only one.
    const replies = named.filter((m) => m.kind !== 'thinking');
    if (at.kind !== 'thinking' || replies.length === 0) return found;
    return replies.length === 1 ? replies[0].id : null;
  }

  function messagesOf(uuid: string): ChatMessage[] {
    return thread.filter((m) => 'uuid' in m && m.uuid === uuid);
  }

  /** Finds the text a jump is to in the row of its message. */
  type Finder = (row: Element) => Range | null;

  function findSearched(searched: string): Finder {
    return (row) => findPhrase(row, searched);
  }

  function findBookmarked(saved: Bookmark): Finder {
    return (row) => {
      marks?.resolve();
      return marks?.rangeOf(`b:${saved.id}`) ?? findQuote(row, quoteOfBookmark(saved));
    };
  }

  /** Find a jump's text in its row, opening what hides it there (a step, its
   *  output, the lines past the first), each of which may hold another. */
  async function findInRow(row: Element, find: Finder): Promise<Range | null> {
    for (let level = 0; level < 3; level++) {
      const range = find(row);
      if (range) return range;
      const closed = row.querySelectorAll<HTMLElement>('button[aria-expanded="false"]:not([aria-haspopup])');
      if (closed.length === 0) return null;
      closed.forEach((button) => button.click());
      await tick();
    }
    return find(row);
  }

  /** Unfold what a passage is in, and scroll any block with a scrollbar of
   *  its own to it. */
  async function bringOut(range: Range) {
    const around: HTMLElement[] = [];
    for (let node = range.startContainer.parentElement; node && node !== scrollContainer; node = node.parentElement) around.push(node);
    const folds = around.filter((node) => node instanceof HTMLDetailsElement && !node.open);
    for (const fold of folds) (fold as HTMLDetailsElement).open = true;
    if (folds.length > 0) await tick();
    for (const block of around) {
      if (block.scrollHeight <= block.clientHeight) continue;
      const box = block.getBoundingClientRect();
      const { top } = range.getBoundingClientRect();
      if (top < box.top || top > box.bottom - 16) block.scrollTop += top - box.top - block.clientHeight / 3;
    }
  }

  /** Reveal a message, ring it and scroll to it, or to the text in it that
   *  `find` finds. */
  async function showMessage(target: string, find?: Finder) {
    const id = await revealMessage(target);
    currentMatchId = id;
    // Not following new output, nor drawing above, from here to the scroll.
    shouldAutoScroll = false;
    viewTaken++;
    jumpScrolling = true;
    jumpTop = -1;
    requestAnimationFrame(() => void (async () => {
      const el = scrollContainer?.querySelector(`[data-msg-id="${id}"]`);
      if (!el) {
        endJumpScroll();
        return;
      }
      // A folded note: unfold it, or there is nothing to scroll to.
      const fold = el.closest<HTMLDetailsElement>('details[data-notes]');
      if (fold) fold.open = true;
      const range = find ? await findInRow(el, find) : null;
      if (range) await bringOut(range);
      // Not if the reader moved, or jumped on, meanwhile.
      if (jumpScrolling && currentMatchId === id) jumpTo(range ?? el);
    })());
  }

  /** Draw a message of the thread, whatever the view leaves out of it (rows
   *  older than the ones drawn, a folded turn, a view that hides it).
   *  Returns the id of the row the message shows in. */
  async function revealMessage(target: string): Promise<string> {
    let id = target;
    // The target must be drawn to scroll to it, even mid-way through a load.
    drawAll();

    // Summary and Focus don't draw the result of a turn that went fine (a
    // search can find text in it): go to the turn's answer, which
    // both draw, rather than switch to Detailed for it.
    if (viewMode !== 'detailed') id = drawnInTurn(turnViewMessages(thread), id);
    // The target may be hidden by the current view mode (thinking or a
    // filtered tool call). Reveal details so it can be scrolled to.
    if (viewMode !== 'detailed' && !filteredMessages.some((m) => m.id === id)) {
      messageStore.setViewMode(sessionId, 'detailed');
      await tick();
    }
    // If the target is older than the rendered window, expand to include it.
    if (!messages.some((m) => m.id === id)) {
      const matchIdx = filteredMessages.findIndex((m) => m.id === id);
      if (matchIdx >= 0) drawFrom(matchIdx, gapRange?.to ?? olderCount);
      await tick();
    }
    // In Summary, the turn it's in may be folded, or its steps hidden.
    if (turnView) {
      revealInTurn(id);
      await tick();
    }
    return id;
  }

  // ─── Bookmark jump (cross-session, driven by messageStore.pendingJumpBySession) ───
  /** Why a jump went nowhere, with its bookmark, whose text (and links) the
   *  notice shows. */
  let jumpNotice = $state<{ title: string; bookmark?: Bookmark } | null>(null);
  const NOT_FOUND = "Couldn't find this message in the thread";
  let jumpInFlight = false;

  // Bookmark jumps ring the target, then clear on the next user scroll/click
  // (unlike search, which keeps the ring while you navigate between results).
  // Armed after the jump's own programmatic scrollIntoView so only genuine user
  // gestures (wheel / mousedown) dismiss it — scrollIntoView fires neither.
  let clearHighlightOnInteraction = false;
  function maybeClearHighlight() {
    if (!clearHighlightOnInteraction) return;
    clearHighlightOnInteraction = false;
    currentMatchId = null;
  }

  $effect(() => {
    const req = messageStore.pendingJumpBySession[sessionId];
    // Track message count so a jump left pending retries.
    const _loaded = allMessages.length;
    // Not before the history is in: there is nothing to look in yet, and no
    // telling how far back it reaches.
    if (!req || !threadOpen || jumpInFlight || !messageStore.isHistoryLoaded(sessionId)) return;
    jumpInFlight = true;
    void (async () => {
      try {
        let next: JumpRequest | undefined = req;
        while (next) {
          jumpNotice = null;
          try {
            await resolveBookmarkJump(next);
          } catch (e) {
            jumpFailed(e, next.bookmarkId);
            finishJump(next);
          }
          // A jump asked for while this one ran was skipped above: take it now.
          const pending: JumpRequest | undefined = messageStore.pendingJumpBySession[sessionId];
          next = pending && !sameJump(pending, next) && threadOpen ? pending : undefined;
        }
      } finally {
        jumpInFlight = false;
      }
    })();
  });

  // By fields: search hits all share bookmarkId ''.
  function sameJump(a: JumpRequest, b: JumpRequest): boolean {
    return a.eventIndex === b.eventIndex && a.uuid === b.uuid && a.bookmarkId === b.bookmarkId;
  }
  /** Clear `req` once handled, but not a newer request that replaced it. */
  function finishJump(req: JumpRequest) {
    const pending = messageStore.pendingJumpBySession[sessionId];
    if (pending && sameJump(pending, req)) messageStore.clearJump(sessionId);
  }

  async function resolveBookmarkJump(req: JumpRequest) {
    const saved = bookmarkOf(req.bookmarkId).bookmark;
    const find = saved ? findBookmarked(saved) : req.searched ? findSearched(req.searched) : undefined;
    // Resolve to a concrete event index — cached first, then via the durable uuid.
    let eventIndex = req.eventIndex;
    if (eventIndex == null && req.uuid) {
      eventIndex = await window.groveBench.findEventIndexByUuid(sessionId, req.uuid);
      if (eventIndex != null) void bookmarkStore.patchEventIndex(req.bookmarkId, eventIndex);
    }
    if (eventIndex == null) {
      sayNotFound(req.bookmarkId, true);
      finishJump(req);
      return;
    }

    if (await jumpToEventIndex(eventIndex, { uuid: req.uuid, saved, find })) {
      clearHighlightOnInteraction = true;
      finishJump(req);
      return;
    }

    // Cached index was stale (history shifted) — re-resolve via uuid once.
    // A bookmark with no uuid has nothing else to find it by.
    let gone = !!saved && !req.uuid;
    if (req.uuid && threadOpen) {
      const ei = await window.groveBench.findEventIndexByUuid(sessionId, req.uuid);
      gone = ei == null;
      if (ei != null && ei !== eventIndex) {
        void bookmarkStore.patchEventIndex(req.bookmarkId, ei);
        if (await jumpToEventIndex(ei, { uuid: req.uuid, saved, find })) {
          clearHighlightOnInteraction = true;
          finishJump(req);
          return;
        }
      }
      // Some agents give their thinking and their reply one uuid, and older
      // bookmarks on the reply have the thinking's place, the first with it.
      // From there on everything is loaded: go to the reply if it's the only
      // message with the uuid.
      const named = ei != null && threadOpen ? messagesOf(req.uuid).filter((m) => m.kind !== 'thinking') : [];
      if (named.length === 1) {
        await showMessage(named[0].id, find);
        clearHighlightOnInteraction = true;
        finishJump(req);
        return;
      }
    }

    // Still not found. If the user switched away meanwhile, keep the request
    // pending so the effect retries when the thread is open again; otherwise
    // say so, with the stored text.
    if (!threadOpen) return;
    sayNotFound(req.bookmarkId, gone);
    finishJump(req);
  }

  function bookmarkOf(bookmarkId: string): { bookmark?: Bookmark } {
    const bookmark = bookmarkStore.list.find((b) => b.id === bookmarkId);
    return bookmark ? { bookmark } : {};
  }

  /** `gone`: the history no longer has the message, not only this chat. */
  function sayNotFound(bookmarkId: string, gone: boolean) {
    jumpNotice = { title: gone ? 'This message is no longer in the thread' : NOT_FOUND, ...bookmarkOf(bookmarkId) };
  }

  function jumpFailed(e: unknown, bookmarkId = '') {
    console.error(`[OutputPanel] jump failed for ${sessionId}:`, e);
    jumpNotice = { title: "Couldn't load the thread's history to find this message", ...bookmarkOf(bookmarkId) };
  }

  // Text-selection actions (Bookmark / To prompt) are handled by the reusable
  // SelectionMenu component, mounted below with this pane's scroll container.

  // ─── Marks: bookmarked passages and comments, highlighted ───
  // ThreadMarks finds each passage in the row of its message whenever the
  // rows change, and paints it (lib/thread-marks.ts). Comments wait in
  // threadCommentStore and go with the next message (PromptEditor).
  let comments = $derived(threadCommentStore.list(sessionId));
  let threadBookmarks = $derived(bookmarkStore.list.filter((b) => b.sessionId === sessionId && (b.messageUuid || b.eventIndex != null)));

  /** One saved before quotes were is found by its text alone. */
  function quoteOfBookmark(b: Bookmark): TextQuote {
    return b.quote ?? { exact: stripSpace(b.selectedText).slice(0, MAX_QUOTE), prefix: '', suffix: '' };
  }

  /** The comment box open in the thread. Kept in threadCommentStore, so a
   *  message sent meanwhile takes what's typed in it. */
  let composer = $derived(threadCommentStore.draft(sessionId));
  /** Counts the boxes opened, so each opens afresh (focused, placed). */
  let composerOpened = $state(0);
  /** The open box's passage as the marks know it: its comment's, or one of
   *  its own for a new comment. ThreadMarks keeps a passage's range by its
   *  key, so a new box mustn't take the last one's. */
  let composerKey = $derived(composer ? (composer.id === null ? `new:${composerOpened}` : `c:${composer.id}`) : null);
  let marks = $state.raw<ThreadMarks | null>(null);
  /** Counts the marks' looks, so the comment box is placed again after each. */
  let marksLayout = $state(0);
  /** A comment the bar's Show couldn't find in the thread, while it waits. */
  let missingCommentId = $state<string | null>(null);
  let missingComment = $derived(comments.find((c) => c.id === missingCommentId) ?? null);

  /** The rows a passage may be in: the one it was made on, this run, then
   *  every message with its uuid (one answer can be several rows, and ids
   *  are new after a restart). */
  let rowsOf = $derived.by(() => {
    const ids = new Set<string>();
    const byUuid = new Map<string, string[]>();
    for (const m of thread) {
      ids.add(m.id);
      const uuid = 'uuid' in m ? m.uuid : undefined;
      if (uuid) byUuid.set(uuid, [...(byUuid.get(uuid) ?? []), m.id]);
    }
    return (msgId: string | null, uuid: string | null): string[] => [
      ...(msgId && ids.has(msgId) ? [msgId] : []),
      ...(uuid ? (byUuid.get(uuid) ?? []).filter((id) => id !== msgId) : []),
    ];
  });

  /** The rows by their place in the history, for bookmarks with no uuid. */
  let rowsAt = $derived.by(() => {
    const rows = new Map<number | null, string[]>();
    if (threadBookmarks.every((b) => b.messageUuid)) return rows;
    for (const m of thread) rows.set(messageStore.getEventIndexForMessageId(sessionId, m.id), [m.id]);
    return rows;
  });

  let anchors = $derived.by(() => {
    const list: MarkAnchor[] = [];
    for (const b of threadBookmarks) {
      const quote = quoteOfBookmark(b);
      // One on a message with no uuid (an error) has only its place.
      const rows = b.messageUuid ? rowsOf(null, b.messageUuid) : rowsAt.get(b.eventIndex) ?? [];
      if (quote.exact) list.push({ key: `b:${b.id}`, kind: 'bookmark', rows, quote });
    }
    for (const c of comments) {
      const open = composer?.id === c.id;
      list.push({ key: `c:${c.id}`, kind: open ? 'comment-open' : 'comment', rows: rowsOf(c.msgId, c.messageUuid), quote: c.quote });
    }
    if (composer && composer.id === null && composerKey) {
      list.push({ key: composerKey, kind: 'comment-open', rows: rowsOf(composer.msgId, composer.messageUuid), quote: composer.quote });
    }
    return list;
  });

  // Only the pane on screen keeps marks; hidden, it paints none.
  $effect(() => {
    const el = scrollContainer;
    if (!el || !paneShown) return;
    const tracker = new ThreadMarks(sessionId, el, () => { marksLayout++; });
    marks = tracker;
    return () => {
      tracker.destroy();
      marks = null;
    };
  });
  $effect(() => {
    marks?.setAnchors(anchors);
  });

  /** The passage the open comment box is about, once it's found. */
  let composerRange = $derived.by(() => {
    void marksLayout;
    return composerKey && marks ? marks.rangeOf(composerKey) : undefined;
  });

  /** What had the keyboard when the comment box opened. */
  let commentFrom: Element | null = null;

  /** The box went: back to what opened it, or else to its message. */
  function leaveComment(msgId: string | null | undefined) {
    const from = commentFrom === document.body ? null : commentFrom;
    commentFrom = null;
    void keepFocus(
      () => from,
      () => (msgId ? scrollContainer?.querySelector(`[data-message-actions="${CSS.escape(msgId)}"]`) : null),
      () => scrollContainer,
    );
  }

  function saveComposer() {
    const msgId = composer?.msgId;
    threadCommentStore.saveDraft(sessionId);
    leaveComment(msgId);
  }

  function cancelComposer() {
    const msgId = composer?.msgId;
    threadCommentStore.closeDraft(sessionId);
    leaveComment(msgId);
  }

  /** Comment on a passage selected in the thread (SelectionMenu, the
   *  right-click menu), or on a whole message (its Message actions). */
  function startComment(selection: { text: string; msgId: string; links: FoundLink[]; range: Range }) {
    const row = scrollContainer?.querySelector(`[data-msg-id="${selection.msgId}"]`);
    const found = row ? quoteOf(row, selection.range) : null;
    if (!found) return;
    const msg = thread.find((m) => m.id === selection.msgId);
    composerOpened++;
    commentFrom = document.activeElement;
    threadCommentStore.openDraft(sessionId, {
      id: null,
      msgId: selection.msgId,
      messageUuid: (msg && 'uuid' in msg && msg.uuid) || null,
      quote: found.quote,
      at: found.at,
      passage: markdownWithLinks(selection.text, selection.links),
      body: '',
    });
    window.getSelection()?.removeAllRanges();
  }

  function deleteComposer() {
    const { id, msgId } = composer ?? {};
    threadCommentStore.closeDraft(sessionId);
    if (id) threadCommentStore.remove(sessionId, id);
    leaveComment(msgId);
  }

  function openComment(id: string) {
    const c = comments.find((x) => x.id === id);
    if (!c || composer?.id === id) return;
    composerOpened++;
    commentFrom = document.activeElement;
    threadCommentStore.openDraft(sessionId, {
      id: c.id,
      msgId: c.msgId,
      messageUuid: c.messageUuid,
      quote: $state.snapshot(c.quote),
      at: c.at,
      passage: c.passage,
      body: c.body,
    });
  }

  /** A click on a comment's passage opens its box. Not a click that ends a
   *  selection, or one on a link or control. */
  function openCommentAt(e: MouseEvent) {
    if (e.button !== 0 || !marks) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    if (e.target instanceof Element && e.target.closest('a, button, input, textarea, summary, [data-comment-box]')) return;
    // A new comment's box is open already; the others' keys are `c:` and the id.
    const key = marks.markAt(e.clientX, e.clientY, ['comment', 'comment-open']);
    if (key?.startsWith('c:')) openComment(key.slice(2));
  }

  // The comments bar's Show: bring the passage into view and open its box.
  $effect(() => {
    const req = threadCommentStore.openRequest;
    if (!req || req.sessionId !== sessionId || !paneShown || !marks) return;
    untrack(() => {
      threadCommentStore.clearOpenRequest();
      void showComment(req.id);
    });
  });

  async function showComment(id: string) {
    const c = comments.find((x) => x.id === id);
    if (!c) return;
    const key = `c:${id}`;
    marks?.resolve();
    const range = marks?.rangeOf(key) ?? await drawComment(c, key);
    const el = scrollContainer;
    if (!range || !el) {
      // Say so, rather than do nothing. Not if the thread was left meanwhile.
      if (paneShown && marks) missingCommentId = id;
      return;
    }
    missingCommentId = null;
    openComment(id);
    await bringOut(range);
    jumpTo(range);
  }

  /** Draw the message a comment is on, as a jump to a bookmark does, and
   *  look for its passage again. One older than the history loaded is
   *  loaded first, found by its uuid. */
  async function drawComment(c: ThreadComment, key: string): Promise<Range | undefined> {
    if (rowsOf(c.msgId, c.messageUuid).length === 0 && c.messageUuid) {
      const index = await window.groveBench.findEventIndexByUuid(sessionId, c.messageUuid);
      if (index == null) return undefined;
      await messageStore.loadOlderUntil(sessionId, index);
      await tick();
    }
    const row = rowsOf(c.msgId, c.messageUuid)[0];
    if (!row) return undefined;
    await revealMessage(row);
    await tick();
    marks?.resolve();
    return marks?.rangeOf(key);
  }

  /** What had the keyboard when the search opened. */
  let searchFrom: Element | null = null;

  function openSearch() {
    searchFrom = document.activeElement;
    searchOpen = true;
  }

  /** The keyboard goes back where it was, or to the thread, where the arrow
   *  keys scroll, when the search went to a match. */
  function closeSearch() {
    const from = currentMatchId === null && searchFrom !== document.body ? searchFrom : scrollContainer;
    searchOpen = false;
    searchFrom = null;
    currentMatchId = null;
    void keepFocus(() => from);
  }

  function handleSearchKeydown(e: KeyboardEvent) {
    // Inactive session panes stay mounted (hidden via CSS); only the active
    // session should toggle its search bar on Ctrl/Cmd+F, and only while its
    // chat is in view (a tab with no room beside it hides this pane the same way).
    if (!threadOpen) return;
    if (!messageStore.isThreadShown(sessionId)) return;
    // Behind a dialog it would take the keyboard from it.
    // A diff or a Preview page has its own find while the keyboard is there.
    if (isFindKey(e) && !modalOpen() && !findPanel()) {
      e.preventDefault();
      if (searchOpen) closeSearch();
      else openSearch();
    }
    if (e.key === 'Escape') {
      jumpNotice = null;
      missingCommentId = null;
      clearHighlightOnInteraction = false;
      currentMatchId = null;
    }
  }

  onMount(() => {
    window.addEventListener('keydown', handleSearchKeydown);
  });

  onDestroy(() => {
    window.removeEventListener('keydown', handleSearchKeydown);
  });

  // Re-enable auto-scroll when the user sends a message
  // Track filteredMessages (not the sliced `messages`) to avoid false triggers
  // when the user loads older messages and the visible window grows.
  // Before drawing, so the window is set before its rows are.
  // Not state: only this effect reads it.
  let prevMessages: ChatMessage[] = [];
  $effect.pre(() => {
    const msgs = filteredMessages;
    const prev = prevMessages;
    prevMessages = msgs;
    // A message beside the gap went (a rewind, another view): the newest page.
    if (untrack(() => gap && !gapRange)) {
      gap = null;
      visibleCount = PAGE_SIZE;
    }
    if (msgs.length <= prev.length) return;
    const last = msgs.at(-1);
    // A prompt sent, not one already last when an older page joined above.
    if (last?.kind === 'user' && last.id !== prev.at(-1)?.id) {
      untrack(followLatest);
      return;
    }
    untrack(() => {
      // Following, the window slides. Not off the turns the fill drew above a
      // short one in Summary, or it would draw them again, over and over, nor
      // off the messages above a gap.
      if (!hasOlderMessages || (shouldAutoScroll && !gap && !(turnView && filledCount > 0))) return;
      // Scrolled up to read: the window runs from the oldest message drawn
      // (maybe the one being read) to the end, so new output grows it
      // instead of sliding it, and an older page joining above stays out.
      const oldest = prev[Math.max(0, prev.length - visibleCount)];
      const at = oldest ? msgs.findIndex((m) => m.id === oldest.id) : -1;
      const next = at >= 0 ? msgs.length - at : visibleCount + msgs.length - prev.length;
      // Mid-way through drawing a page, the rows drawn so far stay too.
      if (renderCap !== Infinity) renderCap += Math.max(0, next - visibleCount);
      visibleCount = next;
    });
  });

  // ─── Another view, at the same place ───
  // The rows are other ones, of other heights, so the browser would leave
  // the reader at the same number of pixels, over other messages. Before
  // drawing, to see the message at the top of the view first.
  // Not state: only this effect reads it.
  let drawnMode: MessageViewMode | undefined;
  $effect.pre(() => {
    const mode = viewMode;
    untrack(() => {
      if (drawnMode !== undefined && mode !== drawnMode) void keepPlaceInView();
      drawnMode = mode;
    });
  });

  async function keepPlaceInView() {
    const el = scrollContainer;
    if (!el || el.clientHeight === 0) return;
    endJumpScroll();
    if (shouldAutoScroll) {
      await tick();
      if (shouldAutoScroll) toEnd(el);
      return;
    }
    const viewTop = el.getBoundingClientRect().top;
    // One in a closed fold is where the fold is, not where it would be open.
    const rowOf = (m: HTMLElement) => m.closest<HTMLElement>('details[data-notes]:not([open])') ?? m;
    const seen = [...el.querySelectorAll<HTMLElement>('[data-msg-id]')].find((m) => rowOf(m).getBoundingClientRect().bottom > viewTop);
    const at = seen ? thread.findIndex((m) => m.id === seen.dataset.msgId) : -1;
    if (!seen || at < 0) return;
    const before = rowOf(seen).getBoundingClientRect().top - viewTop;
    // The view may leave the message out: the last one before it, then.
    const upTo = new Set(thread.slice(0, at + 1).map((m) => m.id));
    const nearest = Math.max(0, filteredMessages.findLastIndex((m) => upTo.has(m.id)));
    drawAll();
    drawFrom(nearest, filteredMessages.length - PAGE_SIZE);
    // Until it's in its place, a scroll isn't the reader's: the browser makes
    // one when the thread gets shorter.
    const taken = ++viewTaken;
    jumpScrolling = true;
    jumpTop = -1;
    await tick();
    while (viewTaken === taken && el.clientHeight > 0) {
      // Nor is all of it drawn: a turn's steps are folded.
      const rows = new Map([...el.querySelectorAll<HTMLElement>('[data-msg-id]')].map((m) => [m.dataset.msgId, m]));
      const shown = filteredMessages.findLast((m) => upTo.has(m.id) && rows.has(m.id));
      const message = rows.get(shown?.id);
      const row = message && rowOf(message);
      if (!row) break;
      const { top, height } = row.getBoundingClientRect();
      // As far down as it was, if it's the same one, with some of it in view.
      const to = shown?.id === seen.dataset.msgId ? Math.max(before, Math.min(0, FOLLOW_PX - height)) : 0;
      const place = el.scrollTop + top - viewTop - to;
      el.scrollTop = place;
      // Folded, a page of messages can be a few lines, with too little under
      // the place to scroll to it: draw on into the gap until there is enough.
      if (!gapRange || (place - el.scrollTop < 1 && el.scrollHeight > el.clientHeight)) break;
      setGap(gapRange.from + PAGE_SIZE, gapRange.to);
      await new Promise(requestAnimationFrame);
    }
    if (viewTaken !== taken) return;
    endJumpScroll();
    last = { top: el.scrollTop, height: el.scrollHeight, drawn: messages };
    if (gap) void drawIntoGap();
  }

  $effect(() => {
    // Hidden, there's nothing to scroll: the observer below pins it on showing.
    if (!paneShown) return;
    const _len = messages.length;
    const _st = streamingText;
    const _stk = streamingThinking; // follow the live thinking line as it grows
    if (shouldAutoScroll && scrollContainer) {
      requestAnimationFrame(() => {
        // Not if the reader scrolled up since (a page drawing in batches
        // asks for this on every batch).
        if (shouldAutoScroll && scrollContainer) {
          toEnd(scrollContainer);
          // New output may still leave it too short to scroll.
          if (hasOlderMessages || hasUnloadedEvents) void fillView();
        }
      });
    }
  });

  // The effect above can't scroll while the chat is hidden (another
  // conversation or tab is open): a hidden element has no layout, so the
  // write is dropped, and on showing it the browser restores the old offset.
  // Output that arrived meanwhile then sits below the view, and a pane that
  // loaded its history while hidden opens at the top. Showing it resizes the
  // container from 0, so pin to the bottom then, and on any other resize
  // (window, prompt box), while following the conversation. Taller, it may
  // no longer scroll, so it reads on (fillView).
  $effect(() => {
    const el = scrollContainer;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (el.clientHeight === 0) return;
      if (shouldAutoScroll) toEnd(el);
      void fillView();
    });
    observer.observe(el);
    return () => observer.disconnect();
  });

  // Rows change height while the container stays the same (a tool block or
  // fold of notes opened or closed, an image loaded or failed, a row drawn),
  // which the observer above doesn't see: the thread may no longer scroll.
  // A frame's changes come in one call.
  const rowObserver = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
    if (scrollContainer && scrollContainer.clientHeight > 0) void fillView();
  });
  onDestroy(() => rowObserver?.disconnect());
  /** Watch a row of the thread. A message in a fold of notes is left out
   *  (`watch` false): the fold's own height changes with it. */
  function watchRow(node: HTMLElement, watch = true) {
    if (watch) rowObserver?.observe(node);
    return { destroy: () => rowObserver?.unobserve(node) };
  }

  // ─── The queue, at the end of the thread ───
  const clock = steerClock(() => sessionId);
  let waitingToSend = $derived(queueSummary(sessionId, clock.now));
  let queueHeight = $state(0);
  /** The queue grows and shrinks without a new message: stay at the bottom
   *  when following (scrolled up, the Bottom button says what waits). Gone,
   *  the thread may no longer scroll, so it reads on (fillView). */
  function watchQueue(node: HTMLElement) {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!scrollContainer || scrollContainer.clientHeight === 0) return;
      queueHeight = node.offsetHeight;
      if (shouldAutoScroll) toEnd(scrollContainer);
      void fillView();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }

  // Thread images (attachments, tool screenshots) load after the scroll
  // above and make the content taller without resizing the container, so
  // the observer doesn't see them. Stay at the bottom when following. A
  // frame later, so a failed image's placeholder has replaced it by then.
  function followImageLoad(e: Event) {
    if (!(e.target instanceof HTMLImageElement)) return;
    requestAnimationFrame(() => {
      if (shouldAutoScroll && scrollContainer && scrollContainer.clientHeight > 0) {
        toEnd(scrollContainer);
      }
    });
  }

  /** Where the view last was, and the thread it was over: a scroll up of the
   *  same thread is the reader's. */
  let last: { top: number; height: number; drawn: ChatMessage[] | null } = { top: 0, height: 0, drawn: null };

  function toEnd(el: HTMLElement) {
    // Dragged up since: this would take the scrollbar back.
    if (dragging && el.scrollTop <= last.top - 1) {
      shouldAutoScroll = false;
      return;
    }
    el.scrollTop = el.scrollHeight;
    last = { top: el.scrollTop, height: el.scrollHeight, drawn: messages };
    noteAtEnd();
  }

  function handleScroll() {
    if (!scrollContainer) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollContainer;
    // Hidden: no layout, so this says nothing about where the user is.
    if (clientHeight === 0) return;
    const below = scrollHeight - scrollTop - clientHeight;
    const moved = scrollTop - last.top;
    const sameThread = scrollHeight === last.height && messages === last.drawn;
    last = { top: scrollTop, height: scrollHeight, drawn: messages };
    if (movedUpTo !== null) {
      const back = below < 2 && scrollTop > movedUpTo;
      movedUpTo = back ? null : Math.min(movedUpTo, scrollTop);
    }
    // A jump's own scroll passes near the end without going there.
    if (jumpScrolling) return;
    // Only the reader's scroll stops it, up, or down through something they
    // opened (readerScrollsDown), and getting to the end starts it. Not how
    // far off the end is: when much comes at once, the scroll to where the
    // end was finds the new end far below. Nor the end coming up to the view
    // as the thread gets shorter (another view, something folded).
    if (movedUpTo !== null) shouldAutoScroll = false;
    else if (below < 2 || (moved > 0 && below < FOLLOW_PX)) {
      if (moved > 0) shouldAutoScroll = true;
      noteAtEnd();
    } else if (moved <= -1 && (sameThread || dragging)) shouldAutoScroll = false;
    else if (moved >= 1 && (sameThread || dragging)) readerScrollsDown(scrollContainer);
    if (!shouldAutoScroll && scrollTop < clientHeight) void loadOlderOnScroll();
    if (gap) void drawIntoGap();
  }

  function scrollToBottom() {
    if (scrollContainer) {
      dragging = false;
      followLatest();
      toEnd(scrollContainer);
      // The button goes.
      void keepFocus(() => scrollContainer);
    }
  }

  /** Back to the live end: follow new output and render only the latest page
   *  again, so a window grown by reading back (loading older messages, or
   *  output arriving while scrolled up) doesn't stay large for the rest of
   *  the session. Only on a deliberate return (sending, Scroll to bottom):
   *  a jump's smooth scroll passes near the bottom and would lose its target. */
  function followLatest() {
    endJumpScroll();
    shouldAutoScroll = true;
    movedUpTo = null;
    gap = null;
    visibleCount = Math.max(PAGE_SIZE, filledCount);
  }
</script>

<svelte:window onmouseup={() => { dragging = false; }} />

{#if searchOpen}
  <MessageSearchBar {sessionId} onclose={closeSearch} onjump={handleJump} />
{/if}

<div class="flex-1 relative overflow-hidden">
<!-- A Tab stop, so the arrow and Page keys scroll it. Its region (Thread,
     WorkspacePane) names the pane; this names what's in it. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  role="group"
  aria-label="Messages"
  tabindex="0"
  data-region-focus
  class="pixel-bg h-full overflow-y-auto overflow-x-hidden py-3 relative outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset {column ? 'thread-column' : 'thread-wide px-4'}"
  data-thread-width={column ? 'column' : 'wide'}
  class:flex={arrival !== null}
  class:flex-col={arrival !== null}
  bind:this={scrollContainer}
  onscroll={handleScroll}
  onscrollend={handleScrollEnd}
  onloadcapture={followImageLoad}
  onerrorcapture={followImageLoad}
  onmousedown={handleMouseDown}
  onclick={openCommentAt}
  onwheel={handleWheel}
  onkeydown={handleScrollerKey}
  ontouchstart={endJumpScroll}
>
  <!-- Clipped to the view: the dots reach 726px down, and unclipped they
       made a short chat scroll, so following it hid the first messages. -->
  <div class="absolute inset-0 overflow-hidden pointer-events-none">
    {#each Array(20) as _, i (i)}
      <span
        class="blue-pixel absolute"
        style="
          width: 4px; height: 4px;
          top: {Math.round((8 + (((i * 37 + 13) * 7) % 84)) / 100 * 800 / 6) * 6}px;
          left: {Math.round((5 + (((i * 53 + 7) * 11) % 90)) / 100 * 1400 / 6) * 6}px;
          animation-delay: {(i * 1.3) % 6}s;
        "
      ></span>
    {/each}
  </div>

  <!-- Not over history still to read: it isn't a new thread, and it reads on
       by itself (fillView). -->
  {#if messages.length === 0 && !streamingText && arrival === null && !hasUnloadedEvents && !waitingToSend}
    <div class="flex items-center justify-center h-full text-muted-foreground">
      <div class="text-center relative z-10">
        <p class="text-sm mb-1">Waiting for input...</p>
        <p class="text-xs">Type a message below to start the thread.</p>
      </div>
    </div>
  {/if}

  <!-- One row at a time, the loaded messages (newer) first: a page of
       history joining above then swaps the row for one as tall, which keeps
       the reader's place at the very top too (see keepingPlace). -->
  {#if !hasOlderMessages && hasUnloadedEvents}
    <div class="flex items-center justify-center gap-2 py-2 relative z-10">
      <Button
        variant="subtle"
        size="xs"
        onclick={loadOlderEvents}
        busy={isLoadingOlderEvents}
        class="bg-card/80"
      >
        {isLoadingOlderEvents ? 'Loading...' : `\u2191 Load ${unloadedEventCount} older events from history`}
      </Button>
    </div>
  {/if}

  {#if hasOlderMessages}
    <div class="flex items-center justify-center gap-2 py-2 relative z-10">
      <Button
        variant="subtle"
        size="xs"
        onclick={loadOlderMessages}
        class="bg-card/80"
      >
        &uarr; Load {Math.min(PAGE_SIZE, olderCount)} older messages
      </Button>
      {#if olderCount > PAGE_SIZE}
        <Button
          variant="subtle"
          size="xs"
          onclick={showAllMessages}
          class="bg-card/80"
        >
          Show all ({olderCount})
        </Button>
      {/if}
    </div>
  {/if}

  {#snippet dayDivider(day: string)}
    <div role="separator" aria-label={day} class="flex items-center gap-3 mt-3 mb-1 text-caption text-muted-foreground select-none">
      <span class="flex-1 border-t border-border"></span>
      {day}
      <span class="flex-1 border-t border-border"></span>
    </div>
  {/snippet}

  {#snippet messageRow(msg: ChatMessage, top = false)}
    {@const day = dividers.get(msg.id)}
    {#if day}{@render dayDivider(day)}{/if}
    <div
      data-msg-id={msg.id}
      class={currentMatchId === msg.id ? 'ring-1 ring-yellow-500/60 bg-yellow-500/10' : ''}
      use:watchRow={top}
    >
      <ThreadMessage {sessionId} {msg} {viewMode} />
    </div>
  {/snippet}

  <!-- A message in a Summary turn: the turn is the row watched, and its day
       divider goes above the turn. -->
  {#snippet turnRow(msg: ChatMessage, mode: MessageViewMode, content: Snippet | undefined)}
    <div
      data-msg-id={msg.id}
      class={currentMatchId === msg.id ? 'ring-1 ring-yellow-500/60 bg-yellow-500/10' : ''}
    >
      {#if content}{@render content()}{:else}<ThreadMessage {sessionId} {msg} viewMode={mode} />{/if}
    </div>
  {/snippet}

  {#snippet threadRows(list: (ThreadRow | { kind: 'gap' })[])}
    {#each list as row (row.kind === 'message' ? row.msg.id : row.kind === 'gap' ? 'gap' : `notes-${row.msgs[0].id}`)}
      {#if row.kind === 'message'}
        {@render messageRow(row.msg, true)}
      {:else if row.kind === 'gap'}
        {@const count = gapRange ? gapRange.to - gapRange.from : 0}
        <div data-gap class="flex items-center justify-center gap-2 py-2 relative z-10 [overflow-anchor:none]">
          <Button
            variant="subtle"
            size="xs"
            onclick={() => drawMoreOfGap(PAGE_SIZE)}
            class="bg-card/80"
          >
            &darr; Load {Math.min(PAGE_SIZE, count)} newer messages
          </Button>
          {#if count > PAGE_SIZE}
            <Button
              variant="subtle"
              size="xs"
              onclick={() => drawMoreOfGap(count)}
              class="bg-card/80"
            >
              Show all ({count})
            </Button>
          {/if}
        </div>
      {:else}
        <!-- Keyed by its first note, so it stays open as more notes join. -->
        <details data-notes class="py-1 text-xs" use:watchRow>
          <summary class="cursor-pointer text-muted-foreground hover:text-foreground/60 italic select-none">
            {row.msgs.length === 1 ? '1 note' : `${row.msgs.length} notes`} while working
          </summary>
          <div class="mt-1 pl-3 border-l-2 border-border">
            {#each row.msgs as msg (msg.id)}
              {@render messageRow(msg)}
            {/each}
          </div>
        </details>
      {/if}
    {/each}
  {/snippet}

  {#if turnView}
    {#each drawnGroups as group (group.kind === 'turn' ? group.turn.id : group.id)}
      {#if group.kind === 'rows'}
        <!-- Before the first prompt: rows, as the view always drew them. -->
        {@render threadRows(foldNarration(group.msgs, notes))}
      {:else}
        {@const turn = group.turn}
        {@const at = group.at}
        {@const day = turn.prompt ? dividers.get(turn.prompt.id) : undefined}
        <div data-turn-row use:watchRow>
          {#if day}{@render dayDivider(day)}{/if}
          <ThreadTurn
            {sessionId}
            {turn}
            status={at.status}
            {notes}
            folded={at.folded}
            onfold={(folded: boolean) => { foldedByReader[at.key] = folded; }}
            workOpen={at.workOpen}
            onwork={(open: boolean) => { stepsByReader[at.key] = open; }}
            allSteps={at.allSteps}
            onallsteps={() => { allStepsByReader[at.key] = true; }}
            {showCost}
            visible={paneShown}
            streaming={!!streamingText}
            row={turnRow}
            activity={turn.id === liveTurnId && arrival === null ? liveActivity : undefined}
            live={turn.id === liveTurnId && arrival === null ? liveText : undefined}
          />
        </div>
      {/if}
    {/each}
  {:else}
    {@render threadRows(rows)}
  {/if}

  <!-- What the agent is doing now (its thinking, or the working line) and
       the reply it's writing: in the running turn in Summary (where
       ThreadTurn puts the first, the second where its answer goes), else
       under the thread. -->
  {#snippet liveActivity()}
    <!-- Streaming thinking (live) — suppressed in focus mode -->
    {#if streamingThinking && viewMode !== 'focus' && arrival === null}
      {@const trimmed = streamingThinking.trimEnd()}
      {@const lastLine = trimmed.slice(trimmed.lastIndexOf('\n') + 1).trim() || 'thinking...'}
      <div class="py-1 flex items-center gap-2 text-xs text-muted-foreground italic truncate">
        <span class="inline-block w-1.5 h-3 bg-purple-400 animate-pulse shrink-0"></span>
        <span class="truncate">{lastLine}</span>
      </div>
    {/if}

    <!-- Not while a prompt waits for the user: the agent isn't working then. -->
    {#if !streamingText && arrival === null && isRunning && !messageStore.needsInput(sessionId) && (!streamingThinking || viewMode === 'focus')}
      <div class="py-2 flex items-center gap-2 text-xs text-muted-foreground">
        <Pulse motion="spin" />
        {@render activityLabel()}
      </div>
    {/if}
  {/snippet}

  {#snippet liveText()}
    <!-- Streaming text (live) -->
    {#if streamingText}
      <div class="py-1 text-sm text-foreground">
        {#if paneShown}<MarkdownBlock content={streamingText} streaming {sessionId} onask={(link: AskedLink) => { asked = link; }} />{/if}
        <span class="inline-block w-1.5 h-4 bg-muted-foreground animate-pulse ml-0.5 align-text-bottom"></span>
      </div>
    {/if}
  {/snippet}

  {#if !(turnView && liveTurnId !== null && arrival === null)}
    {@render liveActivity()}
    {@render liveText()}
  {/if}

  {#if !streamingText && arrival !== null}
    <!-- The first turn: the agent walks up to its bench and gets to work.
         Only the open conversation draws it, so it picks up from its start
         time when shown again rather than replaying a stale animation. -->
    <div class="flex-1 flex items-center justify-center py-6">
      {#if threadOpen}
        <GroveWalk seed={sessionId} projectColor={sessionRepoColor(sessionId)} spriteState={session ? sessionSpriteState(session) : 'starting'} {arrival}>
          {#snippet caption()}
            <p class="text-sm mt-4 text-muted-foreground">
              {#if session?.status === 'installing'}
                Setting up the worktree...
              {:else if session?.status === 'starting' || !isRunning}
                Starting agent...
              {:else}
                {@render activityLabel()}
              {/if}
            </p>
          {/snippet}
        </GroveWalk>
      {/if}
    </div>
  {/if}

  {#snippet activityLabel()}
    {#if activity.activity === 'thinking'}
      <span class="text-purple-400">Thinking...</span>
    {:else if activity.activity === 'tool_starting'}
      {@const seconds = paneShown ? messageStore.getToolSeconds(sessionId, activity.toolUseId, clockNow()) : 0}
      <span class="text-yellow-400">
        Running {activity.toolName ?? 'tool'}{#if activity.toolSummary}&nbsp;<span class="text-muted-foreground">{activity.toolSummary}</span>{/if}{#if seconds > 0}&nbsp;({seconds}s){/if}
      </span>
    {:else if activity.activity === 'generating'}
      <span class="text-status-working">Writing...</span>
    {:else}
      <span>Working...</span>
    {/if}
  {/snippet}

  {#if asked}
    <LinkQuestion link={asked} within={scrollContainer} onanswer={() => { asked = null; }} />
  {/if}

  <!-- `top` holds it at the foot of a thread too short to scroll, less the
       h-1 under it. In a longer one its place is below that already, so it
       does nothing. -->
  <div class="sticky z-10" style:top="calc(100% - {queueHeight + 4}px)" {@attach watchQueue}>
    <MessageQueue {sessionId} />
  </div>

  <div class="h-1"></div>

  {#if composer && scrollContainer}
    <!-- Keyed, so another comment's box starts afresh. -->
    {#key composerOpened}
      <ThreadCommentBox
        container={scrollContainer}
        range={composerRange}
        layout={marksLayout}
        bind:body={composer.body}
        isNew={composer.id === null}
        onsave={saveComposer}
        oncancel={cancelComposer}
        ondelete={composer.id === null ? undefined : deleteComposer}
      />
    {/key}
  {/if}
</div>

{#if !shouldAutoScroll}
  <Button
    variant="subtle"
    size="xs"
    onclick={scrollToBottom}
    class="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 bg-card shadow-xl"
    title="Scroll to bottom"
  >
    &darr; Bottom{#if waitingToSend}{' '}<span class="text-muted-foreground">· {waitingToSend}</span>{/if}
  </Button>
{/if}

{#if missingComment}
  <div class="absolute top-2 left-3 right-16 z-30 bg-popover border border-border shadow-xl" data-testid="missing-comment">
    <Notice tone="warning" title="Commented text not found in the thread">
      {#snippet actions()}
        <Button
          variant="quiet"
          size="icon-2xs"
          onclick={() => { missingCommentId = null; void keepFocus(() => scrollContainer); }}
          title="Dismiss"
          aria-label="Dismiss"
        ><XIcon /></Button>
      {/snippet}
      <p class="mb-1">It still goes with your next message, quoting:</p>
      <pre class="whitespace-pre-wrap break-words max-h-40 overflow-y-auto">{missingComment.passage}</pre>
    </Notice>
  </div>
{/if}
<!-- A jump that went nowhere: why, and the bookmark's text -->
{#if jumpNotice}
  <div class="absolute top-2 left-3 right-16 z-30 bg-popover border border-border shadow-xl">
    <Notice tone="warning" title={jumpNotice.title}>
      {#snippet actions()}
        <Button
          variant="quiet"
          size="icon-2xs"
          onclick={() => { jumpNotice = null; void keepFocus(() => scrollContainer); }}
          title="Dismiss"
          aria-label="Dismiss"
        ><XIcon /></Button>
      {/snippet}
      {#if jumpNotice.bookmark}
        <p class="mb-1">You bookmarked:</p>
        <pre class="whitespace-pre-wrap break-words max-h-40 overflow-y-auto">{jumpNotice.bookmark.selectedText}</pre>
        <BookmarkLinks bookmark={jumpNotice.bookmark} />
      {/if}
    </Notice>
  </div>
{/if}
</div>

<SelectionMenu {sessionId} container={scrollContainer} oncomment={startComment} />
<ActivityContextMenu bind:this={contextMenu} {sessionId} container={scrollContainer} oncomment={startComment} />
<LazyImageLightbox images={threadImages} />

<style>
  /* Detailed: the prose keeps to 80 characters a line (WCAG 1.4.8),
     left-aligned with the commands and diffs, which use the width. Tables
     take what their columns need. */
  .thread-wide :global(.markdown-content > :is(p, ul, ol, h1, h2, h3, h4, h5, h6, blockquote)) {
    max-width: 80ch;
  }
  .thread-wide :global(.user-prompt) {
    max-width: calc(80ch + 1.5rem);
  }
  /* The wrapper too, so the table's copy button stays at its corner. */
  .thread-wide :global(.markdown-content .table-wrapper) {
    width: fit-content;
    max-width: 100%;
  }
  .thread-wide :global(.markdown-content table) {
    width: auto;
    max-width: 100%;
  }
</style>
