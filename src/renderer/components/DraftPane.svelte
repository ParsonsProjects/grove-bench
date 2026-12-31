<script lang="ts">
  /**
   * A new thread before its first message: a blank thread, with the same
   * header, chat and message box as any other. The box's foot has the agent's
   * settings and where it runs (DraftWhere), which can still change, as
   * nothing exists yet. The chat only holds what needs doing first (signing
   * the agent in, a missing git) and the project's follow-ups to start from.
   * Sending the first message starts the thread.
   */
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { store } from '../stores/sessions.svelte.js';
  import { draftStore, type Draft } from '../stores/draft.svelte.js';
  import { isNewThread, unsentStore } from '../stores/unsent.svelte.js';
  import { followUpsStore } from '../stores/followUps.svelte.js';
  import { byFollowUpPriority, isFollowUpOpen } from '../../shared/follow-ups.js';
  import { agentsStore } from '../stores/agents.svelte.js';
  import { prerequisitesStore } from '../stores/prerequisites.svelte.js';
  import { settingsStore } from '../stores/settings.svelte.js';
  import { commandShell } from '../stores/command-shell.svelte.js';
  import { commandFor } from '../../shared/shell-command.js';
  import { agentReady, gitReady } from '../../shared/prerequisites.js';
  import { filesFromPaste, isPlainPaste, longPasteNote, processFiles, type AttachedFile } from '$lib/file-attachments.js';
  import { lazyComponent } from '$lib/lazy-component.js';
  import AttachmentChips from './AttachmentChips.svelte';
  import ApiKeyField from './ApiKeyField.svelte';
  import CommandLine from './CommandLine.svelte';
  import GitIdentityNotice from './GitIdentityNotice.svelte';
  import GitNotice from './GitNotice.svelte';
  import DraftAgentControl from './DraftAgentControl.svelte';
  import DraftWhere from './DraftWhere.svelte';
  import SlashMenu from './SlashMenu.svelte';
  import ReferencePopup from './ReferencePopup.svelte';
  import { ListSelection } from '../lib/list-selection.svelte.js';
  import { moveSelection } from '../lib/file-picker.js';
  import { matchCommands } from '../lib/slash-list.js';
  import { atToken, dragKind, droppedThread, prAttachment, prToken, threadAttachment, threadMention, withReference } from '../lib/prompt-references.js';
  import ContextGrove from './ContextGrove.svelte';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import { Notice } from '$lib/components/ui/notice/index.js';
  import { Pulse } from '$lib/components/ui/pulse/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
  import PaperclipIcon from '@lucide/svelte/icons/paperclip';
  import XIcon from '@lucide/svelte/icons/x';
  import Maximize2Icon from '@lucide/svelte/icons/maximize-2';
  import { errorMessage } from '../../shared/error-message.js';
  import { isSlashCommand } from '../../shared/slash-command.js';
  import { comboboxAria, optionId } from '../lib/combobox.js';
  import { keepFocus } from '../lib/return-focus.js';

  let textEl = $state<HTMLTextAreaElement | null>(null);

  const draft = $derived(draftStore.draft);

  /** A message to put in the empty box, over it. */
  const LISTED_ROW = 'w-full truncate border border-b-0 border-border bg-card px-3 py-1.5 text-left text-xs text-foreground/80 transition-colors last:border-b hover:bg-accent hover:text-foreground';

  /** The project's follow-ups no thread has started on, most urgent first. */
  const SHOWN_FOLLOW_UPS = 3;
  const leftForLater = $derived(byFollowUpPriority(followUpsStore.list.filter((f) =>
    f.repoPath === draft?.repoPath && isFollowUpOpen(f) && !f.startedSessionIds?.length && !draftStore.followUpsTaken.includes(f.id))));
  const agentId = $derived(draft?.agentId ?? '');
  const agentName = $derived(agentsStore.get(agentId)?.displayName ?? agentId);
  const agentStatus = $derived(agentId ? store.prerequisites?.agents[agentId] : undefined);

  // Credentials are checked here, not at app startup. A cached "ready" is
  // trusted (a bad key still surfaces as an auth error in the conversation);
  // anything else gets a fresh check before the key form shows.
  // Whether loading the agent list has finished (or failed), so a draft with
  // no agent shows why instead of waiting forever.
  let agentsTried = $state(agentsStore.loaded);
  const credentials = $derived.by(() => {
    const status = store.prerequisites;
    if (status && agentId && agentReady(status, agentId)) return 'ready';
    if (!agentId) return agentsTried ? 'no-agent' : 'checking';
    if (prerequisitesStore.checking) return 'checking';
    return 'missing';
  });

  let signInError = $state('');
  /** Start the agent briefly to see whether signing in worked. */
  async function checkSignIn() {
    signInError = '';
    try {
      await prerequisitesStore.checkSignIn(agentId);
      if (store.prerequisites?.agents[agentId]?.authenticated === false) signInError = `${agentName} still isn't signed in.`;
    } catch (e) {
      signInError = errorMessage(e);
    }
    void keepFocus(checkButton, () => textEl);
  }
  async function recheck() {
    await prerequisitesStore.refresh();
    void keepFocus(checkButton, () => textEl);
  }
  /** The form's button. It goes while credentials are checked, so the
   *  keyboard is put back on it when they are still missing. */
  let credentialsEl = $state<HTMLElement | null>(null);
  const checkButton = () => credentialsEl?.querySelector('[data-check-sign-in]');

  function retryAgents() {
    agentsTried = false;
    void agentsStore.refresh().finally(() => {
      agentsTried = true;
      void draftStore.loadAgentInfo();
    });
  }

  // One fresh check per agent, as soon as we know which agent is meant.
  let checkedFor = '';
  $effect(() => {
    if (!agentId || checkedFor === agentId) return;
    checkedFor = agentId;
    if (credentials !== 'ready') void prerequisitesStore.refresh();
  });

  const start = $derived(draft?.start);

  /** Set when credentials go from missing to ready in this draft, so the
   *  user sees that the Re-check or the saved key worked. */
  let credentialsFound = $state(false);
  let wasMissing = false;
  $effect(() => {
    if (credentials === 'missing') wasMissing = true;
    else if (credentials === 'ready' && wasMissing) {
      wasMissing = false;
      credentialsFound = true;
    }
  });
  const credentialsNote = $derived.by(() => {
    if (!credentialsFound || !agentStatus) return '';
    if (agentStatus.apiKey?.saved) {
      return agentStatus.apiKey.unverified
        ? 'API key saved. The first message will show whether it works.'
        : 'API key saved. You\'re ready to start.';
    }
    return `Signed in${agentStatus.email ? ` as ${agentStatus.email}` : ''}. You're ready to start.`;
  });

  /** Git isn't installed, or is too old: warned about here. Without git a
   *  project is a plain folder; with an older git, rewinding fails. */
  const gitMissing = $derived(!!store.prerequisites && !gitReady(store.prerequisites));

  /** What Start does, in words, for its tooltip. */
  const startTitle = $derived(`Start the thread${draftStore.sendsMessage ? ' and send this message' : ''}. Alt+Enter starts it in the background`);

  /** Why Start is off, in words, for its tooltip and for Enter. */
  const startBlocker = $derived.by(() => {
    if (!draft) return null;
    if (credentials === 'missing') return 'Add credentials above to start.';
    if (credentials === 'checking') return 'Checking credentials…';
    if (credentials === 'no-agent') return 'No agent is available to start this thread.';
    if (start?.kind === 'existing' && !start.branch) return 'Pick a branch or pull request first.';
    if (draftStore.reading) return 'Reading the attached files…';
    return draftStore.attachmentProblem;
  });
  const canStart = $derived(!!draft && !startBlocker);
  /** Enter was pressed while Start was off: say why over the message box. */
  let nudged = $state(false);
  $effect(() => {
    if (!startBlocker) nudged = false;
  });

  /** The chat's reading column, as this thread will open (WorkspacePane). */
  const column = $derived(settingsStore.current.defaultActivityView !== 'detailed');
  /** The group the thread joins, or starts, when it starts. */
  const groupName = $derived(draftStore.groupName);
  const newGroup = $derived(!!draft?.newGroupName);

  const placeholder = $derived(`What should the agent work on?${draftStore.skills.length > 0 ? ' (/ skills)' : ''}`);

  /** Git has no name and email for this project, so the agent's commits
   *  would fail. Said before the first message rather than mid-task. */
  let identityMissing = $state(false);
  $effect(() => {
    const repo = draft?.repoPath;
    identityMissing = false;
    if (!repo || store.isFolderProject(repo)) return;
    let stale = false;
    window.groveBench.hasGitIdentity(repo)
      .then((ok) => { if (!stale) identityMissing = !ok; })
      .catch(() => {});
    return () => { stale = true; };
  });

  onMount(() => {
    void draftStore.checkRestored();
    void agentsStore.load().finally(() => { agentsTried = true; });
    textEl?.focus();
    if (draftStore.attachFailed) showDropMessage(draftStore.attachFailed, true, 12_000);
    draftStore.attachFailed = '';
  });

  // Focus the message box once credentials are sorted.
  $effect(() => {
    if (credentials === 'ready') textEl?.focus();
  });

  // Asked for again while it is open (New in the sidebar, Ctrl+N).
  let focusRequest = untrack(() => draftStore.focusRequest);
  $effect(() => {
    if (draftStore.focusRequest === focusRequest) return;
    focusRequest = draftStore.focusRequest;
    if (document.activeElement !== textEl) void focusEnd();
  });

  // ─── Drag & Drop ───

  /** Whether the draft's agent takes images; they are attached as files
   *  (sent by path) otherwise. */
  const allowImages = $derived(agentsStore.supports(agentId, 'imageAttachments'));
  let paneEl = $state<HTMLDivElement | null>(null);
  let dragOver = $state<'files' | 'thread' | null>(null);
  let dropMessage = $state<{ text: string; isError: boolean } | null>(null);
  /** Something was still being read when this pane opened: the note about it
   *  went with the pane before. */
  const wasReading = untrack(() => draftStore.reading);
  const note = $derived(dropMessage ?? (wasReading && draftStore.reading ? { text: 'Reading the attached files…', isError: false } : null));
  let gone = false;
  onDestroy(() => { gone = true; });
  let dropMessageTimer: ReturnType<typeof setTimeout> | undefined;

  // Only files and threads: dragged text still drops into the box as usual.
  function handleDragOver(e: DragEvent) {
    const kind = dragKind(e.dataTransfer);
    if (!kind || !e.dataTransfer) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    dragOver = kind;
  }

  function handleDragLeave(e: DragEvent) {
    // Only when leaving the pane, not when moving onto a child of it.
    if (!paneEl?.contains(e.relatedTarget as Node | null)) dragOver = null;
  }

  function handleDrop(e: DragEvent) {
    dragOver = null;
    // Taken in handleDragOver, so the browser mustn't drop it into the box,
    // even when it has no files after all (an image dragged from the page).
    if (!dragKind(e.dataTransfer)) return;
    e.preventDefault();
    const thread = droppedThread(e.dataTransfer);
    if (thread) {
      attachReference(() => threadAttachment(thread), 'Reading the thread…');
      refocus();
    } else attachAll(Array.from(e.dataTransfer?.files ?? []));
  }

  /** The last key pressed was Ctrl+Shift+V: its paste stays text. */
  let plainPaste = false;

  function handlePaste(e: ClipboardEvent) {
    // A command takes no files, so what is pasted after it stays text too.
    const files = filesFromPaste(e.clipboardData, { keepText: plainPaste || isSlashCommand(draft?.text ?? '') });
    plainPaste = false;
    if (files.length === 0) return;
    e.preventDefault();
    attachAll(files, true);
  }

  let fileInput = $state<HTMLInputElement | null>(null);
  function handlePicked() {
    attachAll(Array.from(fileInput?.files ?? []));
    // So the same file can be picked again.
    if (fileInput) fileInput.value = '';
  }

  function attachAll(added: File[], pasted = false) {
    if (added.length === 0) return;
    draftStore.attachRead((to) => attach(to, added, pasted));
  }

  /** To the draft they were picked for, which may have been discarded since. */
  async function attach(to: Draft, added: File[], pasted: boolean) {
    // Pasting the same thing twice attaches it twice.
    const { files, skipped } = await processFiles(added, to.attachments, { allowImages, renameDuplicates: pasted });
    draftStore.addAttachments(files, to);
    if (draftStore.draft !== to) return;
    if (skipped.length > 0) showDropMessage(`Skipped: ${skipped.join(', ')}`, true, 3000);
    else if (pasted && added[0].type === 'text/plain') showDropMessage(longPasteNote(files[0].name), false, 6000);
    refocus();
  }

  /** Attach a thread or pull request once it is read, to the draft it was
   *  picked for, which may have been discarded since. */
  function attachReference(read: () => Promise<AttachedFile>, note: string) {
    showDropMessage(note, false, 60_000);
    draftStore.attachRead(async (to) => {
      try {
        const added = await read();
        to.attachments = withReference(to.attachments, added);
        clearTimeout(dropMessageTimer);
        dropMessage = null;
      } catch (e) {
        const problem = errorMessage(e);
        if (!gone) showDropMessage(`Couldn't attach it: ${problem}`, true, 6000);
        else if (draftStore.draft === to) draftStore.attachFailed = `Couldn't attach the thread or pull request you picked: ${problem}`;
      }
    });
  }

  function showDropMessage(text: string, isError: boolean, ms: number) {
    clearTimeout(dropMessageTimer);
    dropMessage = { text, isError };
    dropMessageTimer = setTimeout(() => { dropMessage = null; }, ms);
  }

  // Part of the message couldn't be saved for a restart.
  $effect(() => {
    const id = Object.keys(unsentStore.notices).find(isNewThread);
    if (!id) return;
    untrack(() => {
      const unsaved = unsentStore.takeNotice(id);
      if (unsaved) showDropMessage(unsaved.text, unsaved.isError, 12_000);
    });
  });

  function removeAttachment(index: number) {
    draftStore.removeAttachment(index);
    refocus();
  }

  /** Give the cursor back to the box in use: the larger editor when open. */
  function refocus() {
    if (expanded) expandedEditor?.focus();
    else textEl?.focus();
  }

  // ─── The larger editor ───

  // The same message in a dialog, for a long one. Loads the first time it
  // opens, then stays mounted so it closes with its animation. Enter adds a
  // line there; Ctrl+Enter starts.
  const loadTextEditor = lazyComponent(() => import('./TextEditorDialog.svelte'));
  let expanded = $state(false);
  let expandedEditorWanted = $state(false);
  let expandedEditor: { focus(): void } | undefined = $state();
  function expand() {
    closeLists();
    expandedEditorWanted = true;
    expanded = true;
  }
  /** Start from the larger editor. Closed first: starting takes the draft,
   *  and this pane with it, away. When Start is off, why shows in the
   *  editor, which covers the note over the box. */
  function startExpanded(background = false) {
    if (!canStart) {
      if (startBlocker) nudged = true;
      return;
    }
    expanded = false;
    void draftStore.start({ background });
  }
  /** Alt+Enter, in either box. */
  function startsInBackground(e: KeyboardEvent): boolean {
    return e.key === 'Enter' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing;
  }
  function handleExpandedKeydown(e: KeyboardEvent) {
    plainPaste = isPlainPaste(e);
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !e.isComposing) {
      e.preventDefault();
      startExpanded();
    } else if (startsInBackground(e)) {
      e.preventDefault();
      if (!e.repeat) startExpanded(true);
    }
  }
  /** Why Start is off, said in the editor. What to do about credentials or
   *  the branch is in the pane behind it, so it says to go back first. */
  const expandedBlocker = $derived.by(() => {
    if (credentials === 'missing') return 'Add credentials to start. Click Done to see the form.';
    if (credentials === 'ready' && start?.kind === 'existing' && !start.branch) {
      return 'Pick a branch or pull request first. Click Done to see the options.';
    }
    return startBlocker;
  });
  /** Back in the message box: the / menu shows again for a /word message
   *  (expanding closed it), and the cursor goes to the end. */
  function backToBox() {
    caret = draft?.text.length ?? 0;
    typedText = draft?.text ?? '';
    slashClosed = false;
    if (slashOpen) void draftStore.loadSkills();
    void focusEnd();
  }

  // ─── Skills: / at the start of the message ───

  // The agent's skills in the project, for this menu.
  $effect(() => {
    void agentId;
    void draft?.repoPath;
    untrack(() => void draftStore.loadSkills());
  });

  /** Where the cursor was after the last thing typed. */
  let caret = $state(0);
  /** What follows a `/` that starts the message, up to the cursor, while it
   *  is one word: the skill menu is open for it, unless Escape closed it. So
   *  a / typed before a message already written adds a skill to it. */
  const slashQuery = $derived.by(() => {
    const typed = draft?.text.slice(0, caret) ?? '';
    return /^\/\S*$/.test(typed) ? typed.slice(1) : null;
  });
  let slashClosed = $state(false);
  const slashOpen = $derived(slashQuery !== null && !slashClosed);
  const slashSkills = $derived(slashQuery === null ? [] : matchCommands(draftStore.skills, slashQuery));
  const slashRows = $derived(slashSkills.map((s) => ({ name: s.name, label: `/${s.name}`, description: s.description })));
  const slashSelection = new ListSelection(() => (slashOpen ? slashSkills.map((s) => s.name) : []), () => (slashOpen ? slashQuery : null));
  const uid = $props.id();
  const slashListId = `${uid}-skills`;
  const referenceListId = `${uid}-references`;
  /** What is typed after the @ or # before the cursor, and where it starts.
   *  Only threads for @: the new thread has no files to pick yet. */
  let reference = $state<{ kind: 'pr' | 'thread'; start: number; query: string } | null>(null);
  let referencePopup: { handleKeydown(e: KeyboardEvent): boolean } | undefined = $state();
  let referencesListed = $state(false);
  let referenceActiveId = $state<string>();
  /** The open list, for a screen reader. */
  const listAria = $derived(reference
    ? comboboxAria(referencesListed, referenceListId, referenceActiveId)
    : comboboxAria(slashOpen && slashSkills.length > 0, slashListId, slashSelection.index < 0 ? undefined : optionId(slashListId, slashSelection.index)));

  /** The text as it was last typed. The lists are for that: text put in the
   *  box by anything else closes them. */
  let typedText = '';
  $effect.pre(() => {
    if ((draft?.text ?? '') === typedText) return;
    untrack(closeLists);
  });
  function closeLists() {
    slashClosed = true;
    reference = null;
  }

  // ─── Threads (@) and pull requests (#) ───

  /** The @ or # list to show for the text up to the cursor. A command can't
   *  take what they attach. */
  function referenceAt(typed: string): typeof reference {
    if (isSlashCommand(typed)) return null;
    const pr = prToken(typed);
    if (pr) return { kind: 'pr', ...pr };
    const at = atToken(typed);
    return at ? { kind: 'thread', ...at } : null;
  }

  /** Put `text` where what was typed for the list is, and attach what it names. */
  function pickReference(text: string, read: () => Promise<AttachedFile>, note: string) {
    if (!reference || !draft) return;
    const before = `${draft.text.slice(0, reference.start)}${text} `;
    const after = draft.text.slice(caret).replace(/^ /, '');
    draftStore.setText(before + after);
    caret = before.length;
    reference = null;
    attachReference(read, note);
    void tick().then(() => {
      textEl?.focus();
      textEl?.setSelectionRange(before.length, before.length);
    });
  }

  function pickThread(id: string) {
    pickReference(threadMention(id), () => threadAttachment(id), 'Reading the thread…');
  }

  function pickPr(number: number) {
    const repo = draft?.repoPath;
    if (repo) pickReference(`#${number}`, () => prAttachment(repo, number), `Reading pull request #${number}…`);
  }

  function handleInput(box: HTMLTextAreaElement) {
    const wasOpen = slashOpen;
    typedText = box.value;
    draftStore.setText(box.value);
    caret = box.selectionStart;
    slashClosed = false;
    reference = referenceAt(box.value.slice(0, caret));
    if (!wasOpen && slashOpen) void draftStore.loadSkills();
  }

  /** The message box takes the cursor back, at the end, to write the task. */
  async function focusEnd() {
    await tick();
    if (!textEl) return;
    textEl.focus();
    textEl.setSelectionRange(textEl.value.length, textEl.value.length);
  }

  function pickSlashSkill(name: string) {
    draftStore.setText((draft?.text ?? '').slice(caret).trimStart());
    draftStore.useSkill(name);
    caret = draft?.text.length ?? 0;
    void focusEnd();
  }

  /** Arrows, Enter and Tab pick from the menu while it lists skills; with
   *  none matching, Enter starts the thread as usual. Escape closes it. */
  function handleSlashKey(e: KeyboardEvent): boolean {
    if (!slashOpen) return false;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      slashClosed = true;
      return true;
    }
    if (slashSkills.length === 0) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      slashSelection.select(moveSelection(e.key, slashSelection.index, slashSkills.length)!);
      return true;
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
      e.preventDefault();
      if (slashSelection.settle()) pickSlashSkill(slashSkills[slashSelection.index].name);
      return true;
    }
    return false;
  }

  function handleKeydown(e: KeyboardEvent) {
    plainPaste = isPlainPaste(e);
    // Keys that belong to an input method: Enter there takes its suggestion.
    if (e.isComposing) return;
    if (handleSlashKey(e)) return;
    if (reference && referencePopup?.handleKeydown(e)) return;
    // Tab goes on out of the box: the list would lie over the chat.
    if (e.key === 'Tab') closeLists();
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      // Not while it is held: it may have picked from a list just now, and
      // Alt+Enter leaves an empty box behind.
      if (e.repeat) return;
      if (canStart) void draftStore.start({ background: startsInBackground(e) });
      else if (startBlocker) nudged = true;
    }
  }
</script>

{#if draft}
<!-- Files dropped anywhere on the pane attach to the first message. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={paneEl}
  class="flex flex-col h-full bg-background relative"
  ondragover={handleDragOver}
  ondragleave={handleDragLeave}
  ondrop={handleDrop}
>
  {#if dragOver}
    <div class="absolute inset-0 z-40 border-2 border-primary bg-primary/10 flex items-center justify-center pointer-events-none">
      <span class="text-primary text-sm font-medium">{dragOver === 'thread' ? 'Drop to attach this thread' : 'Drop files to attach'}</span>
    </div>
  {/if}

  <!-- As ThreadHeader's, less what needs a thread to exist. -->
  <header class="flex items-center gap-3 h-11 pl-4 pr-2 border-b border-border shrink-0 min-w-0">
    <h1 class="text-sm font-medium text-foreground truncate">New thread</h1>
    <span class="text-xs text-muted-foreground truncate min-w-0" title={draft.repoPath}>{store.repoDisplayName(draft.repoPath)}</span>
    {#if groupName}
      <span class="flex items-center gap-1 min-w-0 text-xs text-muted-foreground" title={newGroup ? `Starts the group ${groupName}` : `Joins the group ${groupName} when it starts`}>
        <span class="shrink-0">{newGroup ? 'New group' : 'Group'}</span>
        <span class="text-foreground truncate">{groupName}</span>
        <Button
          variant="quiet"
          size="icon-2xs"
          onclick={() => { draftStore.leaveGroup(); void keepFocus(() => textEl); }}
          title="Start it outside the group"
          aria-label="Don't add to {groupName}"
        >
          <XIcon />
        </Button>
      </span>
    {/if}
    <span class="flex-1"></span>
    <!-- A draft with a message or files can come back (DraftUndoToast). -->
    <Button variant="quiet" size="sm" class="px-2" onclick={() => draftStore.discardWithUndo()} title="Discard this draft">
      Discard
    </Button>
  </header>

  <div class="pixel-bg flex-1 min-h-0 overflow-y-auto py-3 text-muted-foreground {column ? 'thread-column' : 'px-4'}">
    <div class="min-h-full flex flex-col justify-end gap-4">
      {#if credentials === 'checking'}
        <div class="flex items-center m-auto justify-center gap-2 text-sm">
          <Pulse motion="spin" tone="muted" size="sm" />
          Checking credentials…
        </div>
      {:else if credentials === 'no-agent'}
        <div class="m-auto w-full max-w-sm flex flex-col gap-3 bg-background border border-border p-4">
          <p class="text-sm text-foreground">No agent is available to start this thread.</p>
          <p class="text-xs text-muted-foreground">Grove Bench couldn't load its list of agents. Try again, or restart the app if it keeps happening.</p>
          <div class="flex justify-end">
            <Button variant="subtle-primary" size="sm" onclick={retryAgents}>Try again</Button>
          </div>
        </div>
      {:else if credentials === 'missing'}
        {@const cli = agentStatus?.cliSignIn}
        {@const installed = agentStatus?.available !== false}
        {@const needsInstall = !installed && !!agentStatus?.installRequired}
        {@const signedOut = installed && agentStatus?.authenticated === false && !agentStatus?.apiKey?.saved}
        <div bind:this={credentialsEl} class="m-auto w-full max-w-md flex flex-col gap-4 bg-background border border-border p-4">
          <p class="text-sm text-foreground">
            {#if needsInstall}
              {agentName} isn't installed on this computer.
            {:else if agentStatus?.apiKey?.saved && agentStatus.apiKey.rejected}
              {agentName} couldn't sign in with the saved API key.
            {:else if signedOut}
              {agentName} isn't signed in.
            {:else}
              Add credentials for {agentName} to start.
            {/if}
          </p>
          {#if signedOut && agentStatus?.authMessage && !/^authentication required\.?$/i.test(agentStatus.authMessage.trim())}
            <p class="text-xs text-muted-foreground -mt-2" data-testid="auth-message">{agentName} said: {agentStatus.authMessage}</p>
          {/if}
          {#if cli && cli.cliName !== agentName}
            <p class="text-xs text-muted-foreground -mt-2">{agentName} runs on {cli.cliName}, so it signs in the same way.</p>
          {/if}
          {#if !installed && agentStatus?.installCommand}
            <section class="flex flex-col gap-1.5" aria-label="Install {cli?.cliName ?? agentName}">
              <p class="text-xs font-medium text-foreground">Install {cli?.cliName ?? agentName}</p>
              <p class="text-xs text-muted-foreground">Copy this into a terminal and run it, then click <span class="text-foreground">Re-check</span>.</p>
              <CommandLine command={agentStatus.installCommand} label="Install command" />
            </section>
          {/if}
          {#if cli}
            <!-- Two ways in, subscription first: most people have a plan, not
                 an API key, and a key is billed separately. -->
            <section class="flex flex-col gap-1.5" aria-label="Sign in with {cli.cliName}">
              <p class="text-xs font-medium text-foreground">
                Use your {cli.accountLabel}{#if cli.accountDetail}{' '}<span class="font-normal text-muted-foreground">({cli.accountDetail})</span>{/if}
              </p>
              {#if installed}
                <p class="text-xs text-muted-foreground">
                  Run this in a terminal and sign in when it asks. Then click <span class="text-foreground">{agentStatus?.signInCheckable ? 'Check sign-in' : 'Re-check'}</span>.
                </p>
                <CommandLine command={cli.command} label="Sign-in command" />
              {:else}
                <p class="text-xs text-muted-foreground">
                  Install {cli.cliName}, run <code class="text-foreground">{commandFor(cli.command, commandShell.current)}</code> in a terminal and sign in when it asks. Then click <span class="text-foreground">Re-check</span>.
                </p>
                <Button
                  variant="external"
                  size="inline"
                  class="self-start text-xs"
                  onclick={() => window.groveBench.openExternal(cli.setupUrl)}
                >
                  How to install {cli.cliName}
                </Button>
              {/if}
            </section>
          {/if}
          {#if agentStatus?.apiKey}
            <section class="flex flex-col gap-1.5" aria-label="Use an API key">
              {#if cli}<p class="text-xs font-medium text-foreground">Or use an API key</p>{/if}
              {#key agentId}
                <ApiKeyField adapterId={agentId} autofocus />
              {/key}
            </section>
          {/if}
          {#if !cli && !agentStatus?.apiKey && !agentStatus?.installCommand}
            <p class="text-sm text-muted-foreground">
              {agentStatus?.authErrorMessage ?? agentStatus?.errorMessage ?? 'Could not check the agent\'s credentials.'}
            </p>
          {/if}
          {#if signInError}
            <p class="text-xs text-destructive" role="alert">{signInError}</p>
          {/if}
          <div class="flex justify-end gap-2">
            {#if installed && agentStatus?.signInCheckable}
              <Button variant="subtle-primary" size="sm" onclick={checkSignIn} data-check-sign-in>Check sign-in</Button>
            {:else}
              <Button variant="subtle-primary" size="sm" onclick={recheck} data-check-sign-in>Re-check</Button>
            {/if}
          </div>
        </div>
      {/if}

      <!-- Messages whose thread main refused while the next was being
           written. One goes back in the empty box, with why. -->
      {#if draftStore.refusedDrafts.length > 0 && !draftStore.hasMessage}
        <section class="flex flex-col mb-3" aria-label="Couldn't start">
          <SectionLabel class="pb-1">Couldn't start</SectionLabel>
          {#each draftStore.refusedDrafts as r (r)}
            <button type="button" class={LISTED_ROW} onclick={() => { draftStore.takeBack(r); void focusEnd(); }} title={r.error}>
              {r.draft.text.trim() || r.draft.attachments.map((a) => a.name).join(', ')}
            </button>
          {/each}
        </section>
      {/if}

      <!-- Down by the message box: what still needs doing first, then the
           project's follow-ups while the message is empty. One becomes the
           first message, to look over and send. -->
      {#if credentials === 'ready'}
        {#if credentialsNote}
          <p class="text-xs text-green-400" role="status">✓ {credentialsNote}</p>
        {/if}
        {#if gitMissing}<GitNotice boxed />{/if}
        {#if identityMissing}<GitIdentityNotice beforeStart />{/if}
        {#if leftForLater.length > 0 && !draftStore.hasMessage}
          <section class="flex flex-col mb-3" aria-label="Left for later" data-left-for-later>
            <div class="flex items-center gap-2 pb-1">
              <SectionLabel>Left for later</SectionLabel>
              {#if leftForLater.length > SHOWN_FOLLOW_UPS}
                <Button variant="link" size="inline" class="ml-auto text-caption" onclick={() => followUpsStore.toggleDrawer(true)}>All {leftForLater.length}</Button>
              {/if}
            </div>
            {#each leftForLater.slice(0, SHOWN_FOLLOW_UPS) as f (f.id)}
              <button
                type="button"
                class={LISTED_ROW}
                onclick={() => { draftStore.openFollowUp(f); void focusEnd(); }}
                title={f.title}
              >{f.title}</button>
            {/each}
          </section>
        {/if}
      {/if}
    </div>
  </div>

  <!-- The message box, as PromptEditor draws it. -->
  <div class="bg-background border-t border-border relative flex flex-col shrink-0 max-h-[60vh] {column ? 'thread-column-inset' : ''}">
    {#if settingsStore.current.groveCharacters}
      <ContextGrove seed={draft.repoPath} percent={0} animate={false} class="absolute inset-x-0 top-0" />
    {/if}
    {#if note}{@render dropNote(note, 'px-4 pt-2')}{/if}
    {#if (nudged && startBlocker) || draftStore.error}
      <div class="flex flex-col gap-2 px-4 pt-2">
        {#if nudged && startBlocker}<p class="text-xs text-amber-500" role="status">{startBlocker}</p>{/if}
        {#if draftStore.error}<Notice tone="danger"><p>{draftStore.error}</p></Notice>{/if}
      </div>
    {/if}
    {#if draftStore.followUpGone}
      <div class="px-4 pt-2">
        <Notice tone="warning">
          <p>{draftStore.followUpGone === 'deleted'
            ? 'This follow-up was deleted since you opened it here.'
            : `This follow-up was ${draftStore.followUpGone === 'done' ? 'marked done' : 'closed'} since you opened it here. See why in Follow-ups before you start.`}</p>
        </Notice>
      </div>
    {/if}
    {#if draft.attachments.length > 0}
      <AttachmentChips files={draft.attachments} onremove={removeAttachment} class="px-4 pt-2" />
    {/if}
    <input bind:this={fileInput} type="file" multiple onchange={handlePicked} class="hidden" />

    <div class="mx-4 mb-3 mt-3 min-h-0 relative flex flex-col bg-card border border-input focus-within:border-ring" data-message-box>
      {#if slashOpen}
        <SlashMenu
          items={slashRows}
          heading="Start with a skill"
          listId={slashListId}
          selected={slashSelection.index}
          onmove={(i: number) => slashSelection.select(i)}
          onpick={(i: number) => pickSlashSkill(slashSkills[i].name)}
          listClass="max-h-64"
          class="left-0 w-96 max-w-full"
        >
          {#snippet empty()}
            {#if draftStore.lookingForSkills}
              <p class="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground" role="status">
                <Pulse size="xs" /> Looking for skills…
              </p>
            {:else if draftStore.skillsFailed}
              <div class="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground" role="status">
                <span class="flex-1">Couldn't read {agentName || 'this agent'}'s skills in this project.</span>
                <Button variant="subtle" size="2xs" onclick={() => draftStore.loadSkills()}>Try again</Button>
              </div>
            {:else}
              <p class="px-3 py-2 text-xs text-muted-foreground">
                {draftStore.skills.length > 0 ? 'No skill matches.' : `${agentName || 'This agent'} has no skills in this project.`}
              </p>
            {/if}
          {/snippet}
        </SlashMenu>
      {/if}
      {#if reference}
        <ReferencePopup
          bind:this={referencePopup}
          kind={reference.kind}
          repoPath={draft.repoPath}
          query={reference.query}
          listId={referenceListId}
          bind:listed={referencesListed}
          bind:activeId={referenceActiveId}
          onthread={pickThread}
          onpr={pickPr}
          onclose={() => (reference = null)}
        />
      {/if}
      <textarea
        bind:this={textEl}
        value={draft.text}
        oninput={(e) => handleInput(e.currentTarget)}
        onselectionchange={(e) => {
          // The cursor moved off what was typed: the list was for that.
          const box = e.currentTarget;
          if (box.selectionStart !== caret || box.selectionEnd !== caret) reference = null;
        }}
        onkeydown={handleKeydown}
        onblur={(e) => { if (document.activeElement !== e.currentTarget) closeLists(); }}
        onpaste={handlePaste}
        spellcheck={settingsStore.current.spellcheck}
        rows="1"
        aria-label="First message"
        {...listAria}
        data-region-focus
        {placeholder}
        class="block w-full min-h-9 max-h-[45vh] bg-transparent px-3 py-2 text-sm text-foreground field-sizing-content
          placeholder:text-muted-foreground resize-none focus:outline-none font-mono"
      ></textarea>
      <div class="flex items-center gap-1 shrink-0 min-w-0 p-1.5 pt-0.5">
        <Button variant="quiet" size="icon-xs" onclick={() => fileInput?.click()} title="Attach files" aria-label="Attach files">
          <PaperclipIcon />
        </Button>
        <Button variant="quiet" size="icon-xs" onclick={expand} title="Open in a larger editor" aria-label="Expand the message box">
          <Maximize2Icon />
        </Button>
        <div data-status-bar class="@container flex-1 flex items-center gap-1.5 min-w-0 text-xs text-muted-foreground">
          <DraftAgentControl />
          <DraftWhere />
        </div>
        <Button
          variant="default"
          size="icon-sm"
          onclick={() => draftStore.start()}
          disabled={!canStart}
          title={startBlocker ?? startTitle}
          aria-label="Start"
        >
          <ArrowUpIcon />
        </Button>
      </div>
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
      bind:value={() => draft.text, (v: string) => draftStore.setText(v)}
      title="First message"
      placeholder="What should the agent work on?"
      spellcheck={settingsStore.current.spellcheck}
      aria-keyshortcuts="Control+Enter"
      onkeydown={handleExpandedKeydown}
      onpaste={handlePaste}
      ondragover={handleDragOver}
      ondragleave={handleDragLeave}
      ondrop={handleDrop}
      returnFocus={backToBox}
    >
      {#snippet above()}
        {#if note}{@render dropNote(note)}{/if}
        {#if draft.attachments.length > 0}
          <AttachmentChips files={draft.attachments} onremove={removeAttachment} />
        {/if}
      {/snippet}
      {#snippet footer()}
        <span class="mr-auto flex min-w-0 items-center gap-3 text-xs text-muted-foreground">
          {#if nudged && expandedBlocker}
            <span class="text-amber-500" role="status">{expandedBlocker}</span>
          {:else}
            <span class="flex items-center gap-1"><Kbd variant="key">Enter</Kbd> new line</span>
            <span class="flex items-center gap-1"><Kbd variant="key">Ctrl+Enter</Kbd> start</span>
          {/if}
        </span>
        <Button variant="subtle" size="sm" onclick={() => (expanded = false)}>Done</Button>
        <Button
          size="sm"
          onclick={() => startExpanded()}
          disabled={!canStart}
          title={expandedBlocker ?? startTitle}
        >
          Start
        </Button>
      {/snippet}
    </TextEditor>
  {/await}
{/if}
{/if}
