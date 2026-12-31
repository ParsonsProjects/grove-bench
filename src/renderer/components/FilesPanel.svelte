<script lang="ts">
  /**
   * The Files tab beside the thread: every file that came into it
   * (shared/thread-items.ts), newest first, in three groups: the ones you
   * attached, the ones the agent made, and images tools returned. A click
   * opens the file as its chip in the thread does (an image full size, a text
   * file in the Focus panel, a web page in the Preview tab, the rest in their
   * default app). The buttons beside it show it in its folder and show the
   * message it came with. The lightbox steps through every image listed, and
   * an image's menu saves it to Downloads.
   */
  import FolderOpenIcon from '@lucide/svelte/icons/folder-open';
  import LocateFixedIcon from '@lucide/svelte/icons/locate-fixed';
  import { Button } from '$lib/components/ui/button/index.js';
  import { SectionLabel } from '$lib/components/ui/section-label/index.js';
  import AttachmentIcon from './AttachmentIcon.svelte';
  import { formatFileSize } from '$lib/file-attachments.js';
  import { openWorktreeFile } from '$lib/worktree-files.js';
  import {
    attachedTextContent, showAttachedText, showInThread, threadFileImage, threadFileName, threadFileSize, threadImageSrc,
  } from '$lib/thread-files.js';
  import { imageSource, shownImage, ThreadImages, type ShownImage } from '$lib/thread-images.svelte.js';
  import { threadItemsStore } from '../stores/threadItems.svelte.js';
  import LazyImageLightbox from './LazyImageLightbox.svelte';
  import { threadFileKey, type ThreadFile } from '../../shared/thread-items.js';

  let { sessionId }: { sessionId: string } = $props();

  $effect(() => { threadItemsStore.ensure(sessionId); });
  /** Undefined until they're read. */
  let files = $derived(threadItemsStore.get(sessionId)?.files);
  const lightbox = new ThreadImages();

  /** Files that turned out to be gone (a cleared folder, a deleted worktree
   *  file, a message a rewind took), by goneKey. */
  let missing = $state<Record<string, true>>({});
  /** A file and when it came in: one the agent makes again is there again. */
  const goneKey = (f: ThreadFile) => `${threadFileKey(f)}@${f.eventIndex}`;

  const GROUPS: { title: string; has: (f: ThreadFile) => boolean }[] = [
    { title: 'You attached', has: (f) => f.kind === 'text' || f.kind === 'file' || (f.kind === 'image' && f.from === 'user') },
    { title: 'Made by the agent', has: (f) => f.kind === 'made' },
    { title: 'From tools', has: (f) => f.kind === 'image' && f.from === 'tool' },
  ];
  let groups = $derived(GROUPS.map((g) => ({ title: g.title, files: (files ?? []).filter(g.has) })).filter((g) => g.files.length > 0));

  /** What F6 and Alt+7 land on: the first file still there. */
  let firstKey = $derived.by(() => {
    const first = groups.flatMap((g) => g.files).find((f) => !missing[goneKey(f)]);
    return first && threadFileKey(first);
  });

  /** An image in the list as the lightbox and its menu show it. */
  function shown(f: ThreadFile): ShownImage | null {
    const image = threadFileImage(f);
    return image && { ...shownImage(sessionId, image), label: threadFileName(f) };
  }

  /** The type AttachmentIcon draws: a PDF, audio, or a plain file. */
  function iconType(f: ThreadFile): string | undefined {
    if (f.kind === 'file') return f.file.mediaType;
    if (f.kind === 'made') return f.made.kind === 'pdf' ? 'application/pdf' : f.made.kind === 'audio' ? 'audio/mpeg' : undefined;
    return undefined;
  }

  function openTitle(f: ThreadFile, name: string): string {
    if (missing[goneKey(f)]) return `${name} is no longer available`;
    const size = threadFileSize(f);
    const where = f.kind === 'text' ? ' in the Focus panel' : f.kind === 'made' && f.made.kind === 'html' ? ' in the Preview tab' : '';
    return `Open ${name}${size !== undefined ? ` (${formatFileSize(size)})` : ''}${where}`;
  }

  async function openFile(f: ThreadFile) {
    const key = threadFileKey(f);
    const name = threadFileName(f);
    if (threadFileImage(f)) {
      // Every image in the list that still loads, in the order it shows them.
      const images = groups.flatMap((g) => g.files).filter((i) => threadFileImage(i) && !missing[goneKey(i)]);
      lightbox.show(images.map((i) => shown(i)!), images.findIndex((i) => threadFileKey(i) === key));
      return;
    }
    try {
      if (f.kind === 'text') {
        const content = await attachedTextContent(sessionId, f.eventIndex, f.place);
        if (content === null) {
          missing[goneKey(f)] = true;
          return;
        }
        showAttachedText(f.name, content, sessionId);
      } else if (f.kind === 'file') {
        if (!(await window.groveBench.openAttachedFile(sessionId, f.file.file))) missing[goneKey(f)] = true;
      } else if (f.kind === 'made') {
        if (!(await openWorktreeFile(sessionId, f.made.path))) missing[goneKey(f)] = true;
      }
    } catch (err) {
      console.warn(`Could not open ${name}:`, err);
    }
  }

  /** Show a file in its folder: Grove's saved copy of one you attached or a
   *  tool returned, the agent's own file for one it made. An attached text
   *  file went inside its message, so it has no file to show. */
  async function openLocation(f: ThreadFile) {
    const image = threadFileImage(f);
    const source = image && imageSource(image);
    try {
      const shown = source ? await window.groveBench.showImageInFolder(sessionId, source)
        : f.kind === 'file' ? await window.groveBench.showAttachedFileInFolder(sessionId, f.file.file)
        : f.kind === 'made' ? await window.groveBench.showWorktreeFileInFolder(sessionId, f.made.path)
        : true;
      if (!shown) missing[goneKey(f)] = true;
    } catch (err) {
      console.warn(`Could not open the location of ${threadFileName(f)}:`, err);
    }
  }

  function openMenu(e: MouseEvent, f: ThreadFile) {
    const image = shown(f);
    if (image) lightbox.openMenu(e, image);
  }
</script>

<div class="flex-1 min-h-0 overflow-y-auto text-xs" role="region" aria-label="Files">
  {#if files && files.length === 0}
    <div class="flex h-full items-center justify-center p-6 text-center">
      <div class="max-w-sm">
        <p class="text-sm text-foreground">No files yet</p>
        <p class="mt-1 text-muted-foreground">Files you attach, files the agent makes (such as reports, charts and screenshots) and images its tools return are listed here. Code it edits is in Changes.</p>
      </div>
    </div>
  {/if}
  <!-- At full width the rows would run too long to follow across. -->
  <div class="mx-auto max-w-3xl">
  {#each groups as group (group.title)}
    <section class="border-b border-border px-4 py-3 last:border-b-0">
      <SectionLabel class="mb-2">{group.title}</SectionLabel>
      <ul class="space-y-1">
        {#each group.files as f (threadFileKey(f))}
          {@const key = threadFileKey(f)}
          {@const name = threadFileName(f)}
          {@const size = threadFileSize(f)}
          {@const src = threadImageSrc(sessionId, f)}
          {@const gone = !!missing[goneKey(f)]}
          <li class="flex items-center gap-2">
            <button
              type="button"
              onclick={() => openFile(f)}
              oncontextmenu={src && !gone ? (e) => openMenu(e, f) : undefined}
              data-own-menu={src && !gone ? '' : undefined}
              data-region-focus={key === firstKey ? '' : undefined}
              disabled={gone}
              class="group/open flex items-center gap-2 min-w-0 flex-1 text-left disabled:opacity-60"
              title={openTitle(f, name)}
            >
              {#if src && !gone}
                <img
                  {src}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  onerror={() => (missing[goneKey(f)] = true)}
                  class="size-10 shrink-0 object-cover border border-border/60
                    bg-[repeating-conic-gradient(var(--checker-a)_0_25%,var(--checker-b)_0_50%)] bg-[length:8px_8px]"
                />
              {:else}
                <span class="size-10 shrink-0 flex items-center justify-center border border-border/60 text-muted-foreground">
                  <AttachmentIcon mediaType={iconType(f)} />
                </span>
              {/if}
              <span class="min-w-0">
                <span class="block font-mono truncate text-foreground {gone ? '' : 'group-hover/open:underline'}">{name}</span>
                {#if gone}
                  <span class="block text-caption text-muted-foreground">No longer available</span>
                {:else if size !== undefined}
                  <span class="block text-caption text-muted-foreground">{formatFileSize(size)}</span>
                {/if}
              </span>
            </button>
            <span class="flex shrink-0 items-center">
              {#if f.kind !== 'text' && !gone}
                <Button
                  variant="quiet"
                  size="icon-xs"
                  onclick={() => openLocation(f)}
                  title="Open file location"
                  aria-label="Open the location of {name}"
                >
                  <FolderOpenIcon />
                </Button>
              {/if}
              <Button
                variant="quiet"
                size="icon-xs"
                onclick={() => showInThread(sessionId, f.eventIndex)}
                title="Show the message it came with"
                aria-label="Show {name} in the thread"
              >
                <LocateFixedIcon />
              </Button>
            </span>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
  </div>
</div>

<LazyImageLightbox images={lightbox} />
