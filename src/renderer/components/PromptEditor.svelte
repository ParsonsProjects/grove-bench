<script lang="ts">
  import type { Snippet } from 'svelte';
  import { tick, untrack } from 'svelte';
  import { messageStore } from '../stores/messages.svelte.js';
  import { focusLost, keepFocus } from '../lib/return-focus.js';
  import { comboboxAria, optionId } from '../lib/combobox.js';
  import { interruptTurn } from '../lib/interrupt-turn.js';
  import { promptIndex, sentPrompts, type SentPrompt } from '../lib/prompt-history.js';
  import { unsentStore } from '../stores/unsent.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { terminalStore } from '../stores/terminal.svelte.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { store as sessionStore } from '../stores/sessions.svelte.js';
  import type FilePickerPopup from './FilePickerPopup.svelte';
  import { lazyComponent } from '../lib/lazy-component.js';
  import { canCompact, isThreadCommand } from '../lib/agent-commands.js';
  import SlashMenu from './SlashMenu.svelte';
  import ReferencePopup from './ReferencePopup.svelte';
  import { ListSelection } from '../lib/list-selection.svelte.js';
  import { moveSelection, PICKER_KEYS } from '../lib/file-picker.js';
  import { matchCommands } from '../lib/slash-list.js';
  import { atToken, dragKind, droppedThread, prAttachment, prToken, threadAttachment, threadMention, withReference } from '../lib/prompt-references.js';
  import { errorMessage } from '../../shared/error-message.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
  import CheckIcon from '@lucide/svelte/icons/check';
  import CornerDownRightIcon from '@lucide/svelte/icons/corner-down-right';
  import ListPlusIcon from '@lucide/svelte/icons/list-plus';
  import PaperclipIcon from '@lucide/svelte/icons/paperclip';
  import Maximize2Icon from '@lucide/svelte/icons/maximize-2';
  import SquareIcon from '@lucide/svelte/icons/square';
  import {
    type AttachedFile,
    processFiles,
    filesFromPaste,
    isPlainPaste,
    longPasteNote,
    attachmentPayload,
  } from '$lib/file-attachments.js';
  import AttachmentChips from './AttachmentChips.svelte';
  import ThreadCommentsBar from './ThreadCommentsBar.svelte';
  import PutAside from './PutAside.svelte';
  import { promptStash, putAsideLabel, type Saved } from '../stores/promptStash.svelte.js';
  import { matchesKey } from '../lib/keyboard-shortcuts.js';
  import { threadCommentStore } from '../stores/threadComments.svelte.js';
  import { commentReply, inThreadOrder } from '../lib/thread-comment-reply.js';
  import { extractAtRefs, buildRefTags, buildOutgoingMessage } from '$lib/prompt-file-refs.js';
  import { withAttachmentLabel } from '../../shared/prompt-text.js';

  /** `column`: under the Thread tab in Summary or Focus, so the box lines
   *  up with the thread's reading column. */
  let { sessionId, column = false, above, foot }: {
    sessionId: string;
    column?: boolean;
    /** Over the box: what comes next (WhatNext). */
    above?: Snippet;
    /** Under the text: the agent's settings and the branch (StatusBar). */
    foot?: Snippet;
  } = $props();

  // Restore the draft before the first render (sessionId is stable per
  // instance). Set in onMount instead, the resize below would measure the
  // textarea before bind:value had written the draft into it.
  let value = $state(untrack(() => messageStore.getDraft(sessionId)));
  let textarea: HTMLTextAreaElement;

  // Sync draft to store whenever value changes
  $effect(() => {
    messageStore.setDraft(sessionId, value);
  });

  // Auto-resize textarea when mounting with a restored draft
  $effect(() => {
    if (textarea && value) {
      autoResize();
    }
  });

  // A pane that mounts hidden (another conversation or the draft is open)
  // can't size its prompt box: autoResize skips it while there is no layout.
  // Showing the pane gives the textarea a width, so size it then. Resizing
  // inside the callback lands before paint; the browser then reports a
  // "ResizeObserver loop" error, which is benign (error-handling.ts skips it).
  $effect(() => {
    const el = textarea;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let shown = el.clientWidth > 0;
    const observer = new ResizeObserver(() => {
      const wasShown = shown;
      shown = el.clientWidth > 0;
      if (shown && !wasShown && (value || showSuggestion)) autoResize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  });

  // Insert text pushed from elsewhere (e.g. the activity thread's "copy
  // selection to prompt", or a rewind's message text, which replaces it).
  // Initialised from the current nonce so a stale request doesn't re-fire
  // when this editor (re)mounts.
  let lastInsertNonce = untrack(() => messageStore.promptInsertBySession[sessionId]?.nonce ?? 0);
  $effect(() => {
    const req = messageStore.promptInsertBySession[sessionId];
    if (!req || req.nonce === lastInsertNonce) return;
    lastInsertNonce = req.nonce;
    // An insert with no text (a queued image-only prompt) adds no new line.
    value = req.replace ? req.text : value && req.text ? `${value}\n${req.text}` : value || req.text;
    if (req.replace) boxFill++;
    if (req.replaceAttachments) attachedFiles = [...(req.attachments ?? [])];
    else if (req.attachments?.length) attachedFiles = [...attachedFiles, ...req.attachments];
    if (req.putAside) untrack(() => sayPutAside(req.putAside!, true));
    void tick().then(() => { textarea?.focus(); autoResize(); });
  });
  // Asked for the keyboard, by something that closed. A thread still waking
  // has no box yet: it takes it when it shows, unless you've gone elsewhere.
  $effect(() => {
    if (!textarea || sessionStore.messageBoxFocus !== sessionId || sessionStore.activeSessionId !== sessionId) return;
    sessionStore.messageBoxFocus = null;
    void tick().then(() => { if (focusLost()) textarea?.focus(); });
  });
  let userResized = $state(false);
  let pickerOpen = $state(false);
  let pickerQuery = $state('');
  let atStartIndex = $state(-1);
  /** The # list of pull requests, for what is typed after the #. */
  let prQuery = $state<string | null>(null);
  let prStart = -1;
  /** Where the cursor was after what an open list is for. */
  let typedTo = -1;
  let prPopup: { handleKeydown(e: KeyboardEvent): boolean } | undefined = $state();
  let prListed = $state(false);
  let prActiveId = $state<string>();
  let repoPath = $derived(sessionStore.sessions.find((s) => s.id === sessionId)?.repoPath ?? '');
  let pickerRef: FilePickerPopup | undefined = $state();
  /** The row the file picker is on, for aria-activedescendant. */
  let pickerActiveId = $state<string>();
  // The @ file picker (and fuse.js, which only it uses here) loads the first
  // time @ is typed.
  const loadFilePicker = lazyComponent(() => import('./FilePickerPopup.svelte'));

  // The larger editor: the same text in a dialog, for a long message. Loads
  // the first time it opens, then stays mounted so it closes with its
  // animation. Enter adds a line there; Ctrl+Enter sends.
  const loadTextEditor = lazyComponent(() => import('./TextEditorDialog.svelte'));
  let expanded = $state(false);
  let expandedEditorWanted = $state(false);
  let expandedEditor: { focus(): void } | undefined = $state();
  function expand() {
    closePicker();
    closeCommandPicker();
    expandedEditorWanted = true;
    expanded = true;
  }
  // Another thread or the draft opened over this one (Ctrl+N, the finder)
  // leaves this pane mounted but hidden. Its editor closes too, or it would
  // stay on screen over the other one and send into this thread.
  const onScreen = $derived(sessionStore.activeSessionId === sessionId);
  $effect(() => {
    if (expanded && !onScreen) expanded = false;
  });
  function handleExpandedKeydown(e: KeyboardEvent) {
    plainPaste = isPlainPaste(e);
    if (handleStashKey(e)) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !e.isComposing) {
      e.preventDefault();
      sendExpanded();
    }
  }
  // The editor takes dropped files and threads. Dragged text moves or drops in it as
  // usual, which the small box's handlers would stop.
  function handleExpandedDragOver(e: DragEvent) {
    if (dragKind(e.dataTransfer)) handleDragOver(e);
  }
  function handleExpandedDrop(e: DragEvent) {
    if (dragKind(e.dataTransfer)) void handleDrop(e);
  }
  function sendExpanded() {
    if (handleSubmit({ steer: steersWith(false) })) expanded = false;
  }
  /** Back in the small box, with the cursor at the end of the text. */
  function returnToBox() {
    if (!textarea || !onScreen) return;
    textarea.focus();
    textarea.setSelectionRange(value.length, value.length);
    autoResize();
  }
  /** Give the cursor back to the box in use: the larger editor when open. */
  function refocus() {
    if (expanded) expandedEditor?.focus();
    else textarea?.focus();
  }

  // File attachments (drag-drop, paste, file picker), restored and kept in
  // the store like the draft so they outlive this editor.
  /** Whether this conversation's agent takes image attachments. */
  let allowImages = $derived(agentsStore.supports(sessionStore.sessions.find((s) => s.id === sessionId)?.agentType, 'imageAttachments'));

  let attachedFiles = $state<AttachedFile[]>(untrack(() => [...messageStore.getAttachments(sessionId)]));
  $effect(() => {
    messageStore.setAttachments(sessionId, $state.snapshot(attachedFiles));
  });
  let dragOver = $state<'files' | 'thread' | null>(null);
  let dropMessage = $state<{ text: string; isError: boolean } | null>(null);
  let dropMessageTimer: ReturnType<typeof setTimeout> | undefined;

  // Slash command autocomplete
  let commandsWanted = $state(false);

  /** The text as it was last typed. The lists are for that: a message put in
   *  the box by anything else (Up, a queued one to edit) closes them. */
  let typedValue = '';
  $effect.pre(() => {
    if (value === typedValue) return;
    untrack(() => {
      closePicker();
      closeCommandPicker();
    });
  });

  /** What follows a / while the message is that one word. */
  let commandQuery = $derived(/^\/\S*$/.test(value) ? value.slice(1) : null);
  let commandPickerOpen = $derived(commandsWanted && commandQuery !== null);

  // /compact only for an agent that can summarise the thread.
  let builtinCommands = $derived([
    ...(canCompact(sessionId) ? [{ name: 'compact', description: 'Compact thread to free context space' }] : []),
    { name: 'clear', description: 'Clear thread and start fresh' },
    { name: 'rewind', description: 'Rewind to a previous checkpoint' },
  ]);

  // Include custom slash commands from session info
  let customCommands = $derived.by(() => {
    const info = messageStore.getSystemInfo(sessionId);
    return info.slashCommands
      .filter((c) => c !== 'compact' && c !== 'clear')
      .map((c) => ({ name: c, description: '' }));
  });

  let allCommands = $derived([...builtinCommands, ...customCommands]);

  let filteredCommands = $derived(commandQuery === null ? [] : matchCommands(allCommands, commandQuery));

  let commandRows = $derived(filteredCommands.map((c) => ({ ...c, label: `/${c.name}` })));
  const commandSelection = new ListSelection(() => (commandPickerOpen ? filteredCommands.map((c) => c.name) : []), () => (commandPickerOpen ? commandQuery : null));

  const uid = $props.id();
  const pickerListId = `${uid}-files`;
  const prListId = `${uid}-prs`;
  const commandListId = `${uid}-commands`;
  /** The open list, for a screen reader: the file picker takes the keys first. */
  let listAria = $derived(pickerOpen
    ? comboboxAria(true, pickerListId, pickerActiveId)
    : prQuery !== null && prListed ? comboboxAria(true, prListId, prActiveId)
    : comboboxAria(commandPickerOpen && filteredCommands.length > 0, commandListId, commandSelection.index < 0 ? undefined : optionId(commandListId, commandSelection.index)));

  let isRunning = $derived(messageStore.getIsRunning(sessionId));

  // The input is always usable — never gated on system_init or on a running
  // turn. The SDK's system_init can take 30+ seconds (or never arrive for a
  // fresh query until it has a prompt to process), so the first prompt goes
  // straight to main, where it waits in the SDK's input stream until the
  // agent connects. Anything submitted while the agent is busy (connecting
  // or mid-turn) is queued in the store and sent when the turn finishes; the
  // queue is shown at the end of the thread (MessageQueue), where items can
  // be changed or removed before they go.
  let willQueue = $derived(!messageStore.canSendNow(sessionId));
  // A queued message open in the box: Enter saves it in its place.
  let queuedEdit = $derived(messageStore.getQueuedEdit(sessionId));
  // Claude can take a message into the turn it is running (a steer); other
  // agents queue it. Only an agent that says so can (declares, not supports).
  let canSteer = $derived(agentsStore.declares(sessionStore.sessions.find((s) => s.id === sessionId)?.agentType, 'steering'));
  let steerable = $derived(isRunning && canSteer && !queuedEdit);
  // Alt held in the box swaps what Enter and the send button do.
  let altHeld = $state(false);
  // Only a setting that says so makes Enter steer.
  let enterSteers = $derived(settingsStore.current.steerOnEnter === true);
  let steerNow = $derived(steerable && enterSteers !== altHeld);
  /** Whether a send with Alt held (or not) steers. */
  function steersWith(alt: boolean): boolean {
    return steerable && enterSteers !== alt;
  }
  // The agent's guess at the next prompt, shown as the empty box's
  // placeholder until something is typed. Tab takes it.
  let suggestion = $derived(
    settingsStore.current.promptSuggestions && !isRunning ? messageStore.getPromptSuggestion(sessionId) : null,
  );
  // Not over an attachment: Enter would send that, not the suggestion.
  let showSuggestion = $derived(!!suggestion && !value && attachedFiles.length === 0);
  // Attachments alone (an image with nothing typed) are a message too.
  // Comments on the thread's passages go with the next message, so they
  // can be sent alone. Not into a queued message being edited.
  // So is what's typed in a comment box still open in the thread.
  let comments = $derived(threadCommentStore.list(sessionId));
  let draftTyped = $derived(!!threadCommentStore.draft(sessionId)?.body.trim());
  let sendsComments = $derived((comments.length > 0 || draftTyped) && !queuedEdit);
  let canSend = $derived(!!value.trim() || attachedFiles.length > 0 || sendsComments);

  // Size the empty box to the suggestion, which may wrap, and back to one
  // line when it goes. Chromium counts a placeholder in scrollHeight. Keyed
  // on the text, so a newer suggestion of another length is sized too.
  $effect(() => {
    const shown = showSuggestion ? suggestion : null;
    untrack(() => {
      if (!textarea || value || userResized) return;
      if (shown) autoResize();
      else textarea.style.height = '';
    });
  });

  /** Send, queue or run what is in the box. False if it stays there. */
  function handleSubmit(opts: { steer?: boolean } = {}): boolean {
    // Sent now, they would be left for the next message.
    if (reading > 0 || (!queuedEdit && messageStore.isReattaching(sessionId))) {
      showDropMessage('Still reading the attached files. Send again in a moment.', false);
      return false;
    }
    if (!canSend) return false;
    const text = value.trim();
    const slash = isThreadCommand(sessionId, text);

    // A command can't take attachments, and left in the box they would go
    // on their own with the next Enter.
    if (attachedFiles.length > 0 && (text.startsWith('!') || slash)) {
      showDropMessage(`A ${text.startsWith('!') ? 'shell' : 'slash'} command can't take attached files. Remove them, or send them in the next message.`, true);
      return false;
    }

    // Shell command: ! prefix runs directly in terminal
    if (text.startsWith('!')) {
      const cmd = text.slice(1).trim();
      if (cmd) {
        value = '';
        closePicker();
        closeCommandPicker();
        userResized = false;
        if (textarea) textarea.style.height = '';
        messageStore.setActiveTab(sessionId, 'terminal');
        // Ensure PTY is alive, then write the command + Enter. Shares the
        // in-flight check with the terminal panel mounting on tab switch.
        void (async () => {
          await terminalStore.ensureAlive(sessionId);
          terminalStore.write(sessionId, cmd + '\r');
        })();
      }
      return !!cmd;
    }

    // Check if it's a slash command
    if (slash) {
      messageStore.submitCommand(sessionId, text);
      value = '';
      closePicker();
      closeCommandPicker();
      userResized = false;
      if (textarea) textarea.style.height = '';
      // Sending from the Changes tab returns to Activity so the response shows.
      messageStore.showThread(sessionId);
      return true;
    }

    // @ references are read from what was typed, not from the passages
    // the comments quote.
    const refs = extractAtRefs(text);
    // A comment box open in the thread is saved first, so what's typed in
    // it goes too.
    if (sendsComments) threadCommentStore.saveDraft(sessionId);
    const sent = sendsComments ? inThreadOrder(threadCommentStore.list(sessionId), messageStore.getMessages(sessionId)) : [];
    const message = sent.length > 0 ? commentReply(sent, text) : text;

    // Text files go in the message text; images and other files alongside it
    const { tags: droppedTags, images, files } = attachmentPayload(attachedFiles);

    const displayText = withAttachmentLabel(attachedFiles.map((f) => f.name), message);
    // Kept on a queued prompt so Edit can restore it as typed.
    const typed = { text: message, attachments: $state.snapshot(attachedFiles) };

    // Sends now if the agent is idle, otherwise parks the prompt in the
    // queue, or steers it into the running turn. A steer is text only: one
    // with images or other files waits for the turn to end.
    const steer = opts.steer === true && images.length === 0 && files.length === 0;
    if (opts.steer && !steer) showDropMessage("Messages with attached images or files can't be steered, so this one waits in the queue.", false);
    const outgoing = buildOutgoingMessage(droppedTags, message);
    // The store keeps its place while the files it names are read.
    const whenRead = refs.length > 0
      ? buildRefTags(refs, (ref) => window.groveBench.readFile(sessionId, ref), attachedFiles.map((f) => f.name))
        .then((refTags) => buildOutgoingMessage([...droppedTags, ...refTags], message))
      : undefined;
    if (steer) messageStore.submitSteer(sessionId, { displayText, outgoing, typed, reading: whenRead });
    else {
      messageStore.submitMessage(sessionId, {
        displayText,
        outgoing,
        images: images.length > 0 ? images : undefined,
        files: files.length > 0 ? files : undefined,
        typed,
        reading: whenRead,
      });
    }

    if (sent.length > 0) threadCommentStore.removeMany(sessionId, sent.map((c) => c.id));
    value = '';
    attachedFiles = [];
    messageStore.clearPromptSuggestion(sessionId);
    closePicker();
    closeCommandPicker();
    userResized = false;
    if (container) container.style.height = '';
    if (textarea) textarea.style.height = '';
    // Sending from the Changes tab returns to Activity so the response shows
    // (no-op when already on Activity).
    messageStore.showThread(sessionId);
    return true;
  }

  /** Put the suggested prompt in the box, to send as it is or edit first. */
  function useSuggestion(text: string) {
    value = text;
    messageStore.clearPromptSuggestion(sessionId);
    textarea?.focus();
    autoResize();
  }

  // ─── Earlier prompts: Up in the empty box ───

  /** The one Up or Down put in the box. */
  let recalled: SentPrompt | null = null;
  /** The read of older history for the next one, while it goes on. */
  let readingBack: object | null = null;
  // The box used for anything else meanwhile, even if it is empty again, or
  // another thread opened: what was read no longer goes in it.
  $effect(() => {
    void value;
    void queuedEdit;
    void onScreen;
    readingBack = null;
  });
  /** How far back one press reads: far enough for a long run of tool calls,
   *  not a whole long thread. */
  const READ_BACK_MAX_EVENTS = 2000;

  /** Whether the box holds what Up put there, untouched and with the cursor
   *  still at its end. Otherwise the arrow keys move through the text. */
  function isRecalled(): boolean {
    return recalled !== null && value === recalled.text
      && textarea.selectionStart === value.length && textarea.selectionEnd === value.length;
  }

  function showRecalled(prompt: SentPrompt | null) {
    recalled = prompt;
    value = prompt?.text ?? '';
    void tick().then(() => {
      if (!textarea) return;
      // The empty box may show a suggestion, which can wrap.
      if (value || showSuggestion) autoResize();
      else if (!userResized) textarea.style.height = '';
      textarea.setSelectionRange(value.length, value.length);
      textarea.scrollTop = textarea.scrollHeight;
    });
  }

  /** The prompt sent before the one in the box, or the last one sent. */
  function promptBefore(): SentPrompt | undefined {
    const prompts = sentPrompts(messageStore.getMessages(sessionId));
    if (!recalled) return prompts.at(-1);
    const at = promptIndex(prompts, recalled);
    return at > 0 ? prompts[at - 1] : undefined;
  }

  /** Read older history until it holds an earlier prompt, and show that
   *  unless the box was used meanwhile. */
  async function readBack() {
    const read = {};
    readingBack = read;
    const from = messageStore.olderEventCount(sessionId);
    try {
      while (!promptBefore() && messageStore.hasOlderEvents(sessionId)) {
        const before = messageStore.olderEventCount(sessionId);
        if (from - before >= READ_BACK_MAX_EVENTS) break;
        await messageStore.loadOlderEvents(sessionId);
        if (readingBack !== read || !textarea || (recalled && !isRecalled())) return;
        if (messageStore.olderEventCount(sessionId) >= before) break; // no progress
      }
      const prompt = promptBefore();
      if (prompt) showRecalled(prompt);
    } catch { /* the next press tries again */ } finally {
      if (readingBack === read) readingBack = null;
    }
  }

  /** Up in the empty box brings back what you sent before, and Down goes
   *  forward again, until you edit it or move the cursor. */
  function handleHistoryKey(e: KeyboardEvent): boolean {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return false;
    // A queued message open in the box: Enter would save the old one over it.
    if (queuedEdit) return false;
    if (!isRecalled()) {
      if (value || e.key === 'ArrowDown') return false;
      recalled = null;
    }
    if (recalled) {
      const prompts = sentPrompts(messageStore.getMessages(sessionId));
      const at = promptIndex(prompts, recalled);
      // Gone from the thread (cleared, or rewound past): only text now.
      if (at < 0) return false;
      if (e.key === 'ArrowDown') {
        showRecalled(prompts[at + 1] ?? null);
        return true;
      }
    }
    const prompt = promptBefore();
    if (prompt) showRecalled(prompt);
    else if (messageStore.hasOlderEvents(sessionId)) {
      if (!readingBack) void readBack();
    } else if (!recalled) return false;
    return true;
  }

  /** Counts the times the box was emptied or given another message, so what
   *  was being read for the one before isn't attached to it. */
  let boxFill = 0;

  function emptyBox() {
    boxFill++;
    value = '';
    attachedFiles = [];
    closePicker();
    closeCommandPicker();
    userResized = false;
    if (container) container.style.height = '';
    if (textarea) textarea.style.height = '';
  }

  // ─── Messages put aside (promptStash) ───

  let canPutAside = $derived((!!value.trim() || attachedFiles.length > 0) && !queuedEdit);

  /** Whether the box can be swapped for something else now. Says why not. */
  function boxIsFree(): boolean {
    if (queuedEdit) showDropMessage('Finish editing the queued message first.', false);
    // Read after the swap, they would join the wrong message.
    else if (reading > 0 || messageStore.isReattaching(sessionId)) showDropMessage('Still reading the attached files. Try again in a moment.', false);
    else return true;
    return false;
  }

  /** `replaced`: the box holds another message now, so Alt+S would put that
   *  one aside too. The list has what was in it. */
  function sayPutAside(saved: Saved, replaced = false) {
    const what = replaced ? 'What you had typed is put aside' : 'Put aside';
    if (saved === 'text') showDropMessage(`${what}. The files put aside in this thread are too big to save, so they won't be there after a restart.`, false, 6000);
    else if (saved === 'part') showDropMessage(`${what}, but there isn't room to save every message put aside in this thread, so a restart would lose some.`, true, 6000);
    else if (replaced) showDropMessage(`${what}. The note button, "${putAsideLabel(promptStash.list(sessionId).length)}", brings it back.`, false, 6000);
    else showDropMessage(`${what}. Alt+S in the empty box brings it back.`, false);
    putAsideNote = dropMessage;
  }

  /** The last note that said something was put aside. */
  let putAsideNote: typeof dropMessage = null;

  function putAside() {
    if (!canPutAside || !boxIsFree()) return;
    const saved = promptStash.add(sessionId, value, $state.snapshot(attachedFiles));
    emptyBox();
    sayPutAside(saved);
    refocus();
  }

  function bringBack(id: string) {
    if (!boxIsFree()) return;
    const swapping = canPutAside;
    const back = promptStash.swap(sessionId, id, { text: value, attachments: $state.snapshot(attachedFiles) });
    if (!back) return;
    emptyBox();
    value = back.item.text;
    attachedFiles = [...back.item.attachments];
    if (swapping) sayPutAside(back.saved, true);
    else if (dropMessage === putAsideNote) dropMessage = null;
    void tick().then(() => {
      autoResize();
      refocus();
      textarea?.setSelectionRange(value.length, value.length);
    });
  }

  /** Alt+S puts the message aside, or in the empty box brings back the
   *  latest. Held down, it does so once. */
  function handleStashKey(e: KeyboardEvent): boolean {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !matchesKey(e, 's')) return false;
    e.preventDefault();
    if (e.repeat) return true;
    const latest = promptStash.list(sessionId)[0];
    if (value.trim() || attachedFiles.length > 0) {
      if (boxIsFree()) putAside();
    } else if (latest) bringBack(latest.id);
    else showDropMessage('No message put aside in this thread.', false);
    return true;
  }

  function handleKeydown(e: KeyboardEvent) {
    plainPaste = isPlainPaste(e);
    // Keys that belong to an input method (Japanese, Chinese): Enter there
    // takes its suggestion, not this message.
    if (e.isComposing) return;
    if (handleStashKey(e)) return;
    if (pickerOpen && pickerRef) {
      if (pickerRef.handleKeydown(e)) return;
    } else if (pickerOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closePicker();
        return;
      }
      // Its code is still loading: Enter would send the half-typed name.
      if (PICKER_KEYS.has(e.key) && !e.shiftKey) {
        e.preventDefault();
        return;
      }
    }

    if (prQuery !== null && prPopup?.handleKeydown(e)) return;

    // Command picker navigation
    if (commandPickerOpen && filteredCommands.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        commandSelection.select(moveSelection(e.key, commandSelection.index, filteredCommands.length)!);
        return;
      }
      if ((e.key === 'Tab' || e.key === 'Enter') && !e.shiftKey) {
        e.preventDefault();
        if (!commandSelection.settle()) return;
        const cmd = filteredCommands[commandSelection.index];
        if (e.key === 'Enter') selectCommand(cmd);
        else {
          value = `/${cmd.name} `;
          closeCommandPicker();
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeCommandPicker();
        return;
      }
    } else if (commandPickerOpen && e.key === 'Escape') {
      e.preventDefault();
      closeCommandPicker();
      return;
    }

    if (handleHistoryKey(e)) {
      e.preventDefault();
      return;
    }

    // Ctrl+C with nothing to copy empties the box, as in a terminal, but
    // puts the message aside. With Alt it is AltGr, which types a letter.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && matchesKey(e, 'c')
      && (value.trim() || attachedFiles.length > 0)
      && textarea.selectionStart === textarea.selectionEnd && !window.getSelection()?.toString()) {
      e.preventDefault();
      if (boxIsFree()) putAside();
      return;
    }

    // Tab takes the suggested prompt. Without one, Tab moves focus as usual.
    if (e.key === 'Tab' && showSuggestion && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      useSuggestion(suggestion!);
      return;
    }

    // Tab goes on out of the box: a list left open would lie over the thread.
    if (e.key === 'Tab') {
      closePicker();
      closeCommandPicker();
      return;
    }

    // Esc leaves the queued message being edited as it was.
    if (e.key === 'Escape' && queuedEdit) {
      e.preventDefault();
      messageStore.cancelQueuedEdit(sessionId);
      return;
    }

    if (e.key === 'Alt') altHeld = true;

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      // Not while it is held: it may have picked from a list just now.
      if (!e.repeat) handleSubmit({ steer: steersWith(e.altKey) });
    }
  }

  /** The box was left for something else, not the window for another: the
   *  lists would stay over the thread, where Escape doesn't reach them. */
  function handleBlur() {
    altHeld = false;
    if (document.activeElement === textarea) return;
    closePicker();
    closeCommandPicker();
  }

  function handleKeyup(e: KeyboardEvent) {
    if (e.key === 'Alt') altHeld = false;
  }

  function autoResize() {
    if (!textarea || userResized) return;
    // Hidden: no layout, so scrollHeight reads 0 and the box would collapse
    // to its padding. The observer above sizes it once it is shown.
    if (textarea.clientWidth === 0) return;
    textarea.style.height = '0';
    // scrollHeight leaves out the border, and the box is border-box, so add
    // it back or the box comes out 2px short (and shrinks on the first key)
    const border = textarea.offsetHeight - textarea.clientHeight;
    const scrollH = textarea.scrollHeight + border;
    // Cap textarea itself at 150px, let container flex naturally
    textarea.style.height = Math.min(scrollH, 150) + 'px';
  }

  function handleInput() {
    autoResize();

    commandsWanted = true;

    const pos = textarea?.selectionStart ?? 0;
    typedTo = pos;
    const textBefore = value.slice(0, pos);
    const at = atToken(textBefore);

    if (at) {
      pickerOpen = true;
      atStartIndex = at.start;
      pickerQuery = at.query;
    } else {
      closePicker();
    }

    // A command can't take what # attaches.
    const pr = isCommand(value) ? null : prToken(textBefore);
    prQuery = pr?.query ?? null;
    prStart = pr?.start ?? -1;
  }

  function closePicker() {
    pickerOpen = false;
    pickerQuery = '';
    atStartIndex = -1;
    pickerActiveId = undefined;
    prQuery = null;
    prStart = -1;
  }

  /** A / command or ! shell command, which goes without attachments. */
  function isCommand(text: string): boolean {
    return /^\s*!/.test(text) || isThreadCommand(sessionId, text);
  }

  function closeCommandPicker() {
    commandsWanted = false;
  }

  /** The cursor moved off what was typed: the lists were for that. */
  function handleSelectionChange() {
    if (!pickerOpen && prQuery === null) return;
    if (textarea.selectionStart !== typedTo || textarea.selectionEnd !== typedTo) closePicker();
  }

  /** Put `text` where what was typed for a list is. */
  function replaceTyped(start: number, text: string) {
    const before = `${value.slice(0, start)}${text} `;
    value = before + value.slice(typedTo).replace(/^ /, '');
    closePicker();
    textarea?.focus();
    void tick().then(() => {
      textarea?.setSelectionRange(before.length, before.length);
      autoResize();
    });
  }

  function selectFile(path: string) {
    replaceTyped(atStartIndex, `@${path}`);
  }

  // ─── Threads and pull requests (prompt-references) ───

  function selectThread(id: string) {
    replaceTyped(atStartIndex, threadMention(id));
    attachReference(() => threadAttachment(id), 'Reading the thread…');
  }

  function selectPr(number: number) {
    replaceTyped(prStart, `#${number}`);
    attachReference(() => prAttachment(repoPath, number), `Reading pull request #${number}…`);
  }

  /** Attach one once it is read. Send waits for it, as for a file. */
  function attachReference(read: () => Promise<AttachedFile>, note: string) {
    showDropMessage(note, false, 60_000);
    const fill = boxFill;
    reading++;
    lastRead = lastRead
      .then(read)
      .then(
        (added) => {
          if (boxFill !== fill) {
            showDropMessage(`${added.name} wasn't attached, as the message changed while it was read. Pick it again.`, false, 6000);
            return;
          }
          attachedFiles = withReference(attachedFiles, added);
          clearTimeout(dropMessageTimer);
          dropMessage = null;
        },
        (e: unknown) => showDropMessage(`Couldn't attach it: ${errorMessage(e)}`, true, 6000),
      )
      .finally(() => { reading--; });
  }

  function selectCommand(cmd: { name: string }) {
    value = `/${cmd.name}`;
    closeCommandPicker();
    handleSubmit();
  }

  let container: HTMLDivElement;

  function handleResizeMousedown(e: MouseEvent) {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = container.offsetHeight;

    function onMousemove(ev: MouseEvent) {
      const newHeight = Math.max(100, Math.min(startHeight - (ev.clientY - startY), window.innerHeight * 0.5));
      container.style.height = newHeight + 'px';
      userResized = true;
    }

    function onMouseup() {
      window.removeEventListener('mousemove', onMousemove);
      window.removeEventListener('mouseup', onMouseup);
    }

    window.addEventListener('mousemove', onMousemove);
    window.addEventListener('mouseup', onMouseup);
  }

  function handleStop() {
    interruptTurn(sessionId);
    // Stop goes with the turn.
    void keepFocus(() => textarea);
  }

  /** The send button: with the message gone it is off, and an off button
   *  drops the keyboard. */
  function sendFromButton(e: MouseEvent) {
    handleSubmit({ steer: steersWith(e.altKey) });
    if (!canSend) refocus();
  }

  // ─── Drag & Drop ───

  function handleDragOver(e: DragEvent) {
    e.preventDefault();
    const kind = dragKind(e.dataTransfer);
    if (kind && e.dataTransfer) {
      dragOver = kind;
      e.dataTransfer.dropEffect = 'copy';
    }
  }

  function handleDragLeave(e: DragEvent) {
    // Only reset if leaving the container (not entering a child)
    const related = e.relatedTarget as HTMLElement | null;
    if (!container?.contains(related)) {
      dragOver = null;
    }
  }

  function showDropMessage(text: string, isError: boolean, ms = 3000) {
    clearTimeout(dropMessageTimer);
    dropMessage = { text, isError };
    dropMessageTimer = setTimeout(() => { dropMessage = null; }, ms);
  }

  // Part of the message couldn't be saved for a restart.
  $effect(() => {
    if (!onScreen || !unsentStore.notices[sessionId]) return;
    untrack(() => {
      const unsaved = unsentStore.takeNotice(sessionId);
      if (unsaved) showDropMessage(unsaved.text, unsaved.isError, 12_000);
    });
  });

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    dragOver = null;
    const thread = droppedThread(e.dataTransfer);
    if (thread === sessionId) showDropMessage('That is this thread. Drop another one to attach it.', false);
    else if (thread) {
      attachReference(() => threadAttachment(thread), 'Reading the thread…');
      refocus();
    } else attachAll(Array.from(e.dataTransfer?.files ?? []));
  }

  /** Files still being read. Send waits for them, and each lot is read after
   *  the one before, so it is checked against those files too. */
  let reading = 0;
  let lastRead: Promise<void> = Promise.resolve();

  function attachAll(added: File[], pasted = false) {
    if (added.length === 0) return;
    const fill = boxFill;
    reading++;
    lastRead = lastRead
      .then(() => attach(added, pasted, fill))
      .catch((err) => console.warn('[prompt] could not attach the files:', err))
      .finally(() => { reading--; });
  }

  async function attach(added: File[], pasted: boolean, fill: number) {
    // Pasting the same thing twice attaches it twice.
    const { files, skipped } = await processFiles(added, boxFill === fill ? attachedFiles : [], { renameDuplicates: pasted, allowImages });
    if (boxFill !== fill && files.length > 0) {
      promptStash.add(sessionId, '', files);
      const names = files.map((f) => f.name).join(', ');
      showDropMessage(`Put aside: ${names}. The message changed while ${files.length === 1 ? 'it was' : 'they were'} read. Alt+S in the empty box brings ${files.length === 1 ? 'it' : 'them'} back.`, false, 6000);
      putAsideNote = dropMessage;
      return;
    }
    if (files.length > 0) attachedFiles = [...attachedFiles, ...files];
    if (skipped.length > 0) showDropMessage(`Skipped: ${skipped.join(', ')}`, true);
    else if (pasted && added[0].type === 'text/plain') showDropMessage(longPasteNote(files[0].name), false, 6000);
    refocus();
  }

  // ─── Clipboard paste ───

  /** The last key pressed was Ctrl+Shift+V: its paste stays text. */
  let plainPaste = false;

  function handlePaste(e: ClipboardEvent) {
    // A command takes no files, so what is pasted after it stays text too.
    const files = filesFromPaste(e.clipboardData, { keepText: plainPaste || isCommand(value) });
    plainPaste = false;
    if (files.length === 0) return;
    e.preventDefault();
    attachAll(files, true);
  }

  // ─── File picker ───

  let fileInput: HTMLInputElement;

  function openFilePicker() {
    fileInput?.click();
  }

  function handleFileInputChange() {
    attachAll(Array.from(fileInput?.files ?? []));
    // Reset so the same file can be re-selected
    fileInput.value = '';
  }

  function removeAttachedFile(index: number) {
    attachedFiles = attachedFiles.filter((_, i) => i !== index);
    refocus();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={container}
  class="bg-background border-t border-border relative flex flex-col shrink-0 max-h-[50vh] {column ? 'thread-column-inset' : ''}"
  class:ring-2={!!dragOver}
  class:ring-primary={!!dragOver}
  class:ring-inset={!!dragOver}
  ondragover={handleDragOver}
  ondragleave={handleDragLeave}
  ondrop={handleDrop}
>
  <!-- Resize handle -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="h-1 cursor-ns-resize hover:bg-primary/30 active:bg-primary/50 transition-colors"
    onmousedown={handleResizeMousedown}
  ></div>

  {#if pickerOpen}
    {#await loadFilePicker() then Picker}
      <Picker
        bind:this={pickerRef}
        {sessionId}
        query={pickerQuery}
        listId={pickerListId}
        bind:activeId={pickerActiveId}
        onselect={selectFile}
        threadsFrom={isCommand(value) ? null : repoPath}
        onthread={selectThread}
        onclose={closePicker}
      />
    {/await}
  {/if}

  {#if prQuery !== null}
    <ReferencePopup
      bind:this={prPopup}
      kind="pr"
      {repoPath}
      query={prQuery}
      listId={prListId}
      bind:listed={prListed}
      bind:activeId={prActiveId}
      onpr={selectPr}
      onclose={closePicker}
    />
  {/if}

  <!-- Slash command autocomplete -->
  {#if commandPickerOpen && filteredCommands.length > 0}
    <SlashMenu
      items={commandRows}
      heading="Commands"
      listId={commandListId}
      selected={commandSelection.index}
      onmove={(i: number) => commandSelection.select(i)}
      onpick={(i: number) => selectCommand(filteredCommands[i])}
      class="left-4 w-80"
    />
  {/if}

  <!-- Drop overlay -->
  {#if dragOver}
    <div class="absolute inset-0 bg-primary/10 z-40 flex items-center justify-center pointer-events-none">
      <span class="text-primary text-sm font-medium">{dragOver === 'thread' ? 'Drop to attach this thread' : 'Drop files to attach'}</span>
    </div>
  {/if}

  <!-- Drop feedback message -->
  {#if dropMessage}{@render dropNote(dropMessage, 'px-4 pt-2')}{/if}

  <!-- Attached file chips -->
  {#if attachedFiles.length > 0}
    <AttachmentChips files={attachedFiles} onremove={removeAttachedFile} class="px-4 pt-2" />
  {/if}

  <!-- Comments on the thread's passages, which go with the next message -->
  {#if comments.length > 0}
    <ThreadCommentsBar {sessionId} {comments} />
  {/if}

  {@render above?.()}

  {#if queuedEdit}
    <div class="flex items-center gap-2 px-4 pt-2 text-xs text-muted-foreground" data-testid="queued-edit">
      <span class="text-primary">Editing</span>
      <span class="min-w-0 truncate">queued message {queuedEdit.position}. Enter saves it in its place.</span>
      <span class="flex-1"></span>
      <Button variant="quiet" size="inline" onclick={() => messageStore.cancelQueuedEdit(sessionId)} title="Leave the queued message as it was (Esc)">Cancel</Button>
    </div>
  {/if}

  <!-- Hidden file input for picker -->
  <input
    bind:this={fileInput}
    type="file"
    multiple
    onchange={handleFileInputChange}
    class="hidden"
  />

  <!-- One box: what you type, and under it what it goes to and how. It
       grows when the resize handle is dragged. In a small window the
       comments above it shrink and scroll before it does. -->
  <div class="mx-4 mb-3 mt-2 min-h-20 grow flex flex-col bg-card border border-input focus-within:border-ring" data-message-box>
    <div class="relative grow min-h-0 flex flex-col">
    <textarea
      bind:this={textarea}
      bind:value
      spellcheck={settingsStore.current.spellcheck}
      oninputcapture={() => (typedValue = textarea.value)}
      oninput={handleInput}
      onselectionchange={handleSelectionChange}
      onkeydown={handleKeydown}
      onkeyup={handleKeyup}
      onblur={handleBlur}
      onpaste={handlePaste}
      placeholder={(showSuggestion ? suggestion : null) ?? (queuedEdit
        ? 'Queued message (Enter saves it, Esc cancels)'
        : steerable
          ? (enterSteers ? 'Message (Enter steers, Alt+Enter queues)' : 'Message (Enter queues, Alt+Enter steers)')
          : willQueue ? 'Message (Enter to queue, sent when free)' : 'Message (@ files and threads, # PRs, / commands, ! shell)')}
      aria-keyshortcuts={showSuggestion ? 'Tab' : undefined}
      aria-label={queuedEdit ? 'Queued message' : 'Message'}
      {...listAria}
      data-region-focus
      rows="1"
      class="w-full grow basis-auto min-h-9 bg-transparent px-3 py-2 text-sm text-foreground
        placeholder:text-muted-foreground resize-none focus:outline-none
        {showSuggestion ? '' : 'placeholder:whitespace-nowrap placeholder:overflow-hidden placeholder:text-ellipsis'}
        disabled:opacity-50 disabled:cursor-not-allowed font-mono {showSuggestion ? 'pe-12' : ''}"
    ></textarea>
      {#if showSuggestion}
        <!-- 8px + (20px line - 16px key) / 2 = 10px: centred on the line -->
        <Kbd variant="key" class="absolute end-2 top-2.5 pointer-events-none" aria-hidden="true">Tab</Kbd>
      {/if}
    </div>
    <div class="flex items-center gap-1 shrink-0 min-w-0 p-1.5 pt-0.5">
      <Button
        variant="quiet"
        size="icon-xs"
        onclick={openFilePicker}
        title="Attach files"
        aria-label="Attach files"
        class="disabled:cursor-not-allowed"
      >
        <PaperclipIcon />
      </Button>
      <Button
        variant="quiet"
        size="icon-xs"
        onclick={expand}
        title="Open in a larger editor"
        aria-label="Expand the message box"
      >
        <Maximize2Icon />
      </Button>
      <PutAside {sessionId} {canPutAside} onputaside={putAside} onpick={bringBack} />
      <div class="flex-1 min-w-0">{@render foot?.()}</div>
      <Button
        variant="default"
        size="icon-sm"
        onclick={sendFromButton}
        disabled={!canSend}
        title={queuedEdit
          ? 'Save it in its place in the queue'
          : steerNow
            ? 'Steer it into this turn: the agent reads it after its current tool call. You have 5 seconds to take it back.'
            : steerable
              ? `Add to the queue; sent once the agent is free. ${enterSteers ? 'Enter' : 'Alt+Enter'} steers it into this turn.`
              : willQueue ? 'Add to the queue; sent once the agent is free' : 'Send now'}
        aria-label={queuedEdit ? 'Save queued message' : steerNow ? 'Steer' : willQueue ? 'Queue' : 'Send'}
      >
        {#if queuedEdit}<CheckIcon />{:else if steerNow}<CornerDownRightIcon />{:else if willQueue}<ListPlusIcon />{:else}<ArrowUpIcon />{/if}
      </Button>
      {#if isRunning}
        <Button variant="outline-destructive" size="icon-sm" onclick={handleStop} title="Stop the agent" aria-label="Stop">
          <SquareIcon class="size-3" fill="currentColor" />
        </Button>
      {/if}
    </div>
  </div>
</div>

<!-- In the larger editor too, which covers the box. -->
{#snippet dropNote(note: { text: string; isError: boolean }, className = '')}
  <p class="text-xs {note.isError ? 'text-destructive' : 'text-muted-foreground'} {className}" role="status">{note.text}</p>
{/snippet}

{#if expandedEditorWanted}
  {#await loadTextEditor() then TextEditor}
    <TextEditor
      bind:this={expandedEditor}
      bind:open={expanded}
      bind:value
      title="Message"
      placeholder={willQueue ? 'Message (Ctrl+Enter to queue, sent when the agent is free)' : 'Message (Ctrl+Enter to send)'}
      spellcheck={settingsStore.current.spellcheck}
      aria-keyshortcuts="Control+Enter"
      onkeydown={handleExpandedKeydown}
      onpaste={handlePaste}
      ondragover={handleExpandedDragOver}
      ondragleave={handleDragLeave}
      ondrop={handleExpandedDrop}
      returnFocus={returnToBox}
    >
      {#snippet above()}
        {#if dropMessage}{@render dropNote(dropMessage)}{/if}
        {#if attachedFiles.length > 0}
          <AttachmentChips files={attachedFiles} onremove={removeAttachedFile} />
        {/if}
      {/snippet}
      {#snippet footer()}
        <span class="mr-auto flex items-center gap-3 text-xs text-muted-foreground">
          <span class="flex items-center gap-1"><Kbd variant="key">Enter</Kbd> new line</span>
          <span class="flex items-center gap-1"><Kbd variant="key">Ctrl+Enter</Kbd> {willQueue ? 'queue' : 'send'}</span>
        </span>
        <Button variant="subtle" size="sm" onclick={() => (expanded = false)}>Done</Button>
        <Button size="sm" onclick={sendExpanded} disabled={!canSend}>
          {#if willQueue}<ListPlusIcon />Queue{:else}<ArrowUpIcon />Send{/if}
        </Button>
      {/snippet}
    </TextEditor>
  {/await}
{/if}
