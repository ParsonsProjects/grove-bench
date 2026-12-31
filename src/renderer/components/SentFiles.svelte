<script lang="ts">
  /** Files the user attached that aren't images or text (PDFs, audio, ...), as
   *  chips that open the saved copy. */
  import AttachmentIcon from './AttachmentIcon.svelte';
  import { formatFileSize } from '$lib/file-attachments.js';
  import type { ThreadFile } from '../stores/messages.svelte.js';

  let { sessionId, files }: { sessionId: string; files: ThreadFile[] } = $props();

  /** Saved files that turned out to be gone (the folder was cleared). */
  let missing = $state<Record<string, true>>({});

  async function openAttachment(file: string) {
    try {
      if (!(await window.groveBench.openAttachedFile(sessionId, file))) missing[file] = true;
    } catch (err) {
      console.warn(`Could not open attached file ${file}:`, err);
    }
  }
</script>

<div class="flex flex-wrap gap-1.5">
  {#each files as att, i (i)}
    {@const gone = !att.file || missing[att.file]}
    <button
      type="button"
      onclick={() => att.file && openAttachment(att.file)}
      disabled={gone}
      class="inline-flex items-center gap-1 max-w-full bg-primary/15 text-primary text-xs px-2 py-1 font-mono border
        border-primary/25 enabled:hover:border-primary/50 disabled:opacity-60 transition-colors"
      title={att.file && missing[att.file] ? `${att.name} is no longer available` : `${att.name} (${formatFileSize(att.size)})`}
    >
      <AttachmentIcon mediaType={att.mediaType} />
      <span class="truncate">{att.name}</span>
    </button>
  {/each}
</div>
