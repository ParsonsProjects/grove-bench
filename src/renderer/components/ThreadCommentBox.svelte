<script lang="ts">
  import { tick } from 'svelte';
  import { Button } from '$lib/components/ui/button/index.js';

  // The box a comment on a passage of the thread is written in, under the
  // passage. OutputPanel draws it inside the thread's scroller, so it
  // scrolls with the passage. It is placed again when `layout` changes (the
  // thread's rows changed) and when the scroller or anything in it changes
  // size (a fold opened, an image loaded). Hidden while the passage isn't
  // drawn.
  let {
    container,
    range,
    layout,
    body = $bindable(''),
    isNew,
    onsave,
    oncancel,
    ondelete,
  }: {
    /** The thread's scroller, which the box is placed in. */
    container: HTMLElement;
    /** The passage, when it's drawn. */
    range: Range | undefined;
    layout: number;
    body?: string;
    isNew: boolean;
    onsave: () => void;
    oncancel: () => void;
    ondelete?: () => void;
  } = $props();

  let box = $state<HTMLDivElement>();
  let textarea = $state<HTMLTextAreaElement>();
  let place = $state<{ top: number; left: number } | null>(null);

  function placeBox() {
    if (!range || range.collapsed || !box) {
      place = null;
      return;
    }
    const rects = range.getClientRects();
    const last = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
    const first = rects.length > 0 ? rects[0] : last;
    // Not laid out: the passage is in a closed fold, or the pane is hidden.
    if (last.width === 0 && last.height === 0) {
      place = null;
      return;
    }
    const outer = container.getBoundingClientRect();
    const width = box.offsetWidth;
    const left = Math.max(8, Math.min(first.left - outer.left + container.scrollLeft, container.clientWidth - width - 8));
    place = { top: last.bottom - outer.top + container.scrollTop + 6, left };
  }

  $effect(() => {
    void layout;
    void range;
    placeBox();
  });

  $effect(() => {
    const el = container;
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => placeBox());
    observer.observe(el);
    // The scroller's children too: one above the passage growing or
    // shrinking moves it, and leaves the scroller's own size as it was.
    const watched = new Set<Element>();
    const watchChildren = () => {
      const now = new Set([...el.children].filter((child) => child !== box));
      for (const child of watched) {
        if (!now.has(child)) observer.unobserve(child);
      }
      for (const child of now) {
        if (!watched.has(child)) observer.observe(child);
      }
      watched.clear();
      for (const child of now) watched.add(child);
    };
    watchChildren();
    const children = typeof MutationObserver === 'undefined' ? null : new MutationObserver(watchChildren);
    children?.observe(el, { childList: true });
    return () => {
      children?.disconnect();
      observer.disconnect();
    };
  });

  // Focus once it's placed, not before (the thread would scroll to where
  // the box sat unplaced), and bring it into view.
  let focused = false;
  $effect(() => {
    if (!place || focused || !textarea) return;
    focused = true;
    void tick().then(() => {
      textarea?.focus({ preventScroll: true });
      box?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  });

  function handleKeydown(e: KeyboardEvent) {
    // Enter or Escape while an IME is composing belongs to the IME (Escape
    // drops its candidate, not the comment).
    if (e.isComposing) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (body.trim()) onsave();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      oncancel();
    }
  }
</script>

<!-- data-anchor-skip: not part of any passage. Pointer presses stay in
     the box (they would end a jump's ring in the thread). -->
<div
  bind:this={box}
  data-anchor-skip
  data-comment-box
  role="dialog"
  aria-label={isNew ? 'New comment' : 'Edit comment'}
  class="absolute z-20 w-[min(26rem,calc(100%-1rem))] border border-status-attention/60 bg-popover shadow-xl p-2 flex flex-col gap-1.5 text-xs"
  style:top="{place?.top ?? 0}px"
  style:left="{place?.left ?? 0}px"
  style:visibility={place ? 'visible' : 'hidden'}
>
  <textarea
    bind:this={textarea}
    bind:value={body}
    onkeydown={handleKeydown}
    rows="3"
    placeholder="Your reply to this part. It goes with your next message."
    class="w-full text-sm bg-background/60 border border-input px-2 py-1 placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring resize-y"
  ></textarea>
  <div class="flex items-center gap-1">
    <span class="text-micro text-muted-foreground mr-auto">Ctrl+Enter to save · Esc to cancel</span>
    {#if ondelete}
      <Button size="2xs" variant="quiet-destructive" onclick={ondelete}>Delete</Button>
    {/if}
    <Button size="2xs" variant="subtle" onclick={oncancel}>Cancel</Button>
    <Button size="2xs" onclick={onsave} disabled={!body.trim()}>{isNew ? 'Add comment' : 'Save'}</Button>
  </div>
</div>
