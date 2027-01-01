<script lang="ts">
  import ContextMenu from './ContextMenu.svelte';
  import { messageStore } from '../stores/messages.svelte.js';
  import { store } from '../stores/sessions.svelte.js';
  import { errorMessage } from '../../shared/error-message.js';
  import { markdownPreviewStore } from '../stores/markdownPreview.svelte.js';
  import { activityMenuEntries, readActivityTarget, wholeMessageTarget, type ActivityMenuAction, type ActivityMenuEntry } from '$lib/activity-menu.js';
  import { bookmarkSelection } from '$lib/bookmark-selection.js';
  import { writeRichText } from '$lib/clipboard.js';

  // Right-click menu for the Activity thread. It offers what's under the
  // pointer (selection, code block, table, link) and then the whole row, next
  // to the hover icons rather than instead of them.
  /** `oncomment`: start a comment on the selected passage (OutputPanel). */
  let {
    sessionId,
    container,
    oncomment,
  }: {
    sessionId: string;
    container: HTMLElement | null | undefined;
    oncomment?: (selection: Omit<Extract<ActivityMenuAction, { kind: 'comment' }>, 'kind'>) => void;
  } = $props();

  let menu = $state<{ x: number; y: number; entries: ActivityMenuEntry[] } | null>(null);

  /** Open a message's menu under its Message actions button. */
  export function openFor(msgId: string, button: HTMLElement) {
    if (!container) return;
    const entries = activityMenuEntries(wholeMessageTarget(msgId, container, messageStore.getMessages(sessionId)));
    if (entries.length === 0) return;
    const rect = button.getBoundingClientRect();
    menu = { x: rect.left, y: rect.bottom, entries };
  }

  $effect(() => {
    const el = container;
    if (!el) return;
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as Element;
      // Text boxes keep the spell check menu, and elements marked
      // data-own-menu (image thumbnails) their own. Theirs can't stop this
      // one: Svelte handles oncontextmenu at the app's root, after this.
      if (target.closest('input, textarea, select, [contenteditable], [data-own-menu]')) return;
      // The same menu as a press on it.
      const actions = target.closest<HTMLElement>('[data-message-actions]');
      if (actions?.dataset.messageActions) {
        e.preventDefault();
        openFor(actions.dataset.messageActions, actions);
        return;
      }
      const entries = activityMenuEntries(readActivityTarget(target, el, messageStore.getMessages(sessionId)));
      if (entries.length === 0) return;
      e.preventDefault();
      let { clientX: x, clientY: y } = e;
      // Opened from the keyboard (Menu key, Shift+F10) the event may carry no
      // position, so open under the focused element instead of the corner.
      if (x === 0 && y === 0) {
        const rect = target.getBoundingClientRect();
        x = rect.left;
        y = rect.bottom;
      }
      menu = { x, y, entries };
    };
    el.addEventListener('contextmenu', onContextMenu);
    return () => el.removeEventListener('contextmenu', onContextMenu);
  });

  function run(action: ActivityMenuAction) {
    switch (action.kind) {
      case 'copy':
        navigator.clipboard.writeText(action.text).catch(() => {});
        break;
      case 'copy-rich':
        writeRichText(action.text, action.html).catch(() => {});
        break;
      case 'bookmark':
        bookmarkSelection(sessionId, action.text, action.msgId, action.links, action.range)
          .catch((e: unknown) => store.setError(errorMessage(e)));
        window.getSelection()?.removeAllRanges();
        break;
      case 'comment': {
        const { kind: _kind, ...selection } = action;
        oncomment?.(selection);
        break;
      }
      case 'to-prompt':
        messageStore.requestPromptInsert(sessionId, action.text);
        window.getSelection()?.removeAllRanges();
        break;
      case 'rewind':
        messageStore.openRewindDialog(sessionId, action.uuid);
        break;
      case 'focus':
        markdownPreviewStore.show(action.content, 'Agent response', sessionId);
        break;
    }
  }
</script>

<!-- Keyed so a right-click while the menu is open remounts it at the new
     spot (ContextMenu measures its position once, on mount). -->
{#key menu}
  {#if menu}
    <ContextMenu
      x={menu.x}
      y={menu.y}
      label="Thread actions"
      items={menu.entries.map((entry) => ({ label: entry.label, separator: entry.separator, action: () => run(entry.action) }))}
      onclose={() => menu = null}
    />
  {/if}
{/key}
